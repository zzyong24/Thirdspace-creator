import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { executionTimeoutMs } from "@creatoros/contract/timeout-policy";

import {
  createBrowserPool,
  resolvePoolSize,
  wipeProfileStorage,
  type PoolCapableContext,
  type PoolSessionPorts,
} from "./browser-pool";

// [T-370b] browser-pool 单测(注入 launch/wipe/session 端口，不起真浏览器，
// 仅目录擦除测试使用独立临时目录)。覆盖:域亲和 sticky / 征用触发擦除 / 擦除失败拒用 / 池满 FIFO 排队 /
// return 回写+清 cookie+唤醒 / 并发 checkout 不超上限 / 注入回灌。

interface FakeCtx extends PoolCapableContext {
  addedCookies: unknown[][];
  initScripts: string[];
  clearedCookies: boolean;
  closed: boolean;
}

function makeFakeCtx(stateOnReturn: unknown = null): FakeCtx {
  const ctx: FakeCtx = {
    addedCookies: [],
    initScripts: [],
    clearedCookies: false,
    closed: false,
    addCookies: async (cookies) => {
      ctx.addedCookies.push(cookies);
    },
    addInitScript: async (script) => {
      ctx.initScripts.push(script);
    },
    clearCookies: async () => {
      ctx.clearedCookies = true;
    },
    storageState: async () => stateOnReturn,
    close: async () => {
      ctx.closed = true;
    },
  };
  return ctx;
}

const emptySession: PoolSessionPorts = {
  getState: async () => null,
  saveState: async () => {},
};

function makePool(opts: {
  size: number;
  wipe?: (dir: string) => Promise<void>;
  stateOnReturn?: unknown;
}) {
  const launched: string[] = [];
  const contexts: FakeCtx[] = [];
  const pool = createBrowserPool<FakeCtx>({
    poolDir: "/tmp/pool",
    size: opts.size,
    launch: async (dir) => {
      launched.push(dir);
      const ctx = makeFakeCtx(opts.stateOnReturn ?? null);
      contexts.push(ctx);
      return ctx;
    },
    wipeMemberStorage: opts.wipe ?? (async () => {}),
  });
  return { pool, launched, contexts };
}

describe("resolvePoolSize", () => {
  it("env 缺失/非法 → 默认 5;合法 → 取整;下限 1", () => {
    expect(resolvePoolSize(undefined)).toBe(5);
    expect(resolvePoolSize("abc")).toBe(5);
    expect(resolvePoolSize("0")).toBe(5);
    expect(resolvePoolSize("3")).toBe(3);
  });
});

describe("T-1506 网站登录版本和持久档案隔离", () => {
  const domain = "a.example";
  const state = (value: string) => ({
    cookies: [{name:"marker",value,domain,path:"/"}],
    origins: [{origin:"https://a.example",localStorage:[{name:"actor",value}]}],
  });
  function port(userId = "first") {
    const current: {stateJson:string|null;revision:string|null} = {stateJson:JSON.stringify(state("A")),revision:"1"};
    const saveStateVersioned = vi.fn(async (_domain:string,json:string,expected:string|null) => {
      if(expected!==current.revision)return {saved:false,revision:current.revision};
      current.stateJson=json;
      current.revision=String(Number(current.revision)+1);
      return {saved:true,revision:current.revision};
    });
    return {
      current,userId,saveStateVersioned,getStateVersioned:vi.fn(async()=>({...current})),
      getState:async()=>current.stateJson,saveState:vi.fn(async()=>{}),
    };
  }

  it("首次在启动守卫内清理旧档案，同用户同版本不再清理，换用户即使版本相同也要隔离",async()=>{
    const trace:string[] = [];
    const pool=createBrowserPool<FakeCtx>({
      poolDir:"memory",size:1,
      async guardLaunch(_dir,start){trace.push("已独占");return start();},
      async wipeMemberStorage(){trace.push("擦除");},
      async launch(){trace.push("启动");return makeFakeCtx(state("A"));},
    });
    const a=port();
    await (await pool.checkout(domain,a)).release();
    await (await pool.checkout(domain,{...a})).release();
    const b=port("second");
    b.current.revision=a.current.revision;
    b.current.stateJson=JSON.stringify(state("B"));
    const other=await pool.checkout(domain,b);
    expect(other.context.addedCookies).toEqual([state("B").cookies]);
    await other.release();
    expect(trace).toEqual(["已独占","擦除","启动","已独占","启动","已独占","擦除","启动"]);
    expect(a.saveStateVersioned).toHaveBeenCalledTimes(2);
    expect(a.saveState).not.toHaveBeenCalled();
  });

  it.each(["remove","relogin","read-error","decrypt-error","invalid","malformed"] as const)("同域 %s 时不恢复旧档案，读不到可信版本时不写回",async kind=>{
    const owner=port(),wipe=vi.fn(async()=>{});
    const {pool}=makePool({size:1,wipe,stateOnReturn:state("A")});
    await (await pool.checkout(domain,owner)).release();
    owner.saveStateVersioned.mockClear();
    if(kind==="remove")Object.assign(owner.current,{stateJson:null,revision:null});
    if(kind==="relogin")Object.assign(owner.current,{stateJson:JSON.stringify(state("B")),revision:"next"});
    if(kind==="read-error")owner.getStateVersioned.mockRejectedValue(new Error("read failed"));
    if(kind==="decrypt-error")owner.current.stateJson=null;
    if(kind==="invalid")owner.current.stateJson="{";
    if(kind==="malformed")owner.current.stateJson=JSON.stringify({cookies:[{name:"token",value:null}]});
    const h=await pool.checkout(domain,owner);
    expect(wipe).toHaveBeenCalledTimes(2);
    expect(h.context.addedCookies).toEqual(kind==="relogin"?[state("B").cookies]:[]);
    await h.release();
    expect(owner.saveState).not.toHaveBeenCalled();
    if(!["remove","relogin"].includes(kind))expect(owner.saveStateVersioned).not.toHaveBeenCalled();
  });

  it("用户在读取期间重登，旧请求归还不能覆盖新登录或将冲突版本关联到旧档案",async()=>{
    const owner=port(),wipe=vi.fn(async()=>{});
    const {pool}=makePool({size:1,wipe,stateOnReturn:state("A")});
    const first=await pool.checkout(domain,owner);
    Object.assign(owner.current,{stateJson:JSON.stringify(state("B")),revision:"next"});
    await first.release();
    expect(owner.saveStateVersioned).toHaveBeenCalledExactlyOnceWith(domain,JSON.stringify(state("A")),"1");
    expect(owner.current.stateJson).toBe(JSON.stringify(state("B")));
    const next=await pool.checkout(domain,owner);
    expect(wipe).toHaveBeenCalledTimes(2);
    expect(next.context.addedCookies).toEqual([state("B").cookies]);
    await next.release();
  });

  it("沿用档案启动时登录版本变化，应先关闭旧上下文，隔离后只注入当前版本",async()=>{
    const owner=port(),initial=makeFakeCtx(state("A")),stale=makeFakeCtx(),fresh=makeFakeCtx();
    const trace:string[]=[];
    stale.close=async()=>{trace.push("关闭旧");};
    const pool=createBrowserPool({
      poolDir:"memory",size:1,
      wipeMemberStorage:async()=>{trace.push("隔离");},
      launch:vi.fn(async()=>fresh).mockResolvedValueOnce(initial).mockImplementationOnce(async()=>{
        Object.assign(owner.current,{stateJson:JSON.stringify(state("B")),revision:"new"});
        return stale;
      }),
    });
    await (await pool.checkout(domain,owner)).release();
    const next=await pool.checkout(domain,owner);
    expect(next.context).toBe(fresh);
    expect(stale.addedCookies).toEqual([]);
    expect(fresh.addedCookies).toEqual([state("B").cookies]);
    expect(trace).toEqual(["隔离","关闭旧","隔离"]);
    await next.release();
    expect(pool.stats()).toEqual({size:1,busy:0,queued:0});
  });

  it("冷启动前读库失败也要禁用注入和回写，不能靠第二次读库恢复旧登录",async()=>{
    const owner=port(),trace:string[]=[];
    owner.getStateVersioned.mockImplementationOnce(async()=>{trace.push("读取");throw new Error("读库异常");});
    const pool=createBrowserPool<FakeCtx>({
      poolDir:"memory",size:1,
      async wipeMemberStorage(){trace.push("擦除");},
      async launch(){trace.push("启动");return makeFakeCtx(state("anon"));},
    });
    const handle=await pool.checkout(domain,owner);
    await handle.release();
    expect(trace).toEqual(["读取","擦除","启动"]);
    expect(handle.context.addedCookies).toEqual([]);
    expect(owner.saveStateVersioned).not.toHaveBeenCalled();
  });

  it("池根别名指向新的实际目录，登录版本相同也必须在守卫内重新隔离",async()=>{
    const owner=port(),trace:string[]=[];
    let canonical="pool-one/p1";
    const pool=createBrowserPool<FakeCtx>({
      poolDir:"alias",size:1,
      async guardLaunch(_dir,start){return start(canonical);},
      async wipeMemberStorage(dir){trace.push("擦除 "+dir);},
      async launch(dir){trace.push("启动 "+dir);return makeFakeCtx(state("A"));},
    });
    await (await pool.checkout(domain,owner)).release();
    canonical="pool-two/p1";
    await (await pool.checkout(domain,owner)).release();
    expect(trace).toEqual(["擦除 pool-one/p1","启动 pool-one/p1","擦除 pool-two/p1","启动 pool-two/p1"]);
  });

  it("浏览器归还的状态损坏时跳过保存并清 Cookie，不阻塞下一位",async()=>{
    const owner=port(),wipe=vi.fn(async()=>{});
    const {pool}=makePool({size:1,wipe,stateOnReturn:{origins:[null]}});
    const first=await pool.checkout(domain,owner);
    await first.release();
    expect(first.context.clearedCookies).toBe(true);
    expect(owner.saveStateVersioned).not.toHaveBeenCalled();
    await (await pool.checkout(domain,owner)).release();
    expect(wipe).toHaveBeenCalledTimes(2);
  });
});

describe("域亲和 sticky(SPEC §2.4 主保险)", () => {
  it("同域复用同一成员(released 后再 checkout 同域 → 同 memberDir,不擦除)", async () => {
    const wipe = vi.fn(async () => {});
    const { pool } = makePool({ size: 3, wipe });
    const h1 = await pool.checkout("chatgpt.com", emptySession);
    const dir1 = h1.memberDir;
    await h1.release();
    const h2 = await pool.checkout("chatgpt.com", emptySession);
    expect(h2.memberDir).toBe(dir1); // sticky:严格优先 lastDomain 同域成员
    expect(wipe).not.toHaveBeenCalled(); // 同域复用绝不擦
    await h2.release();
  });

  it("新域优先取从未用过的成员(域数 ≤ 池上限时永不跨域复用)", async () => {
    const wipe = vi.fn(async () => {});
    const { pool } = makePool({ size: 3, wipe });
    const h1 = await pool.checkout("a.com", emptySession);
    await h1.release();
    const h2 = await pool.checkout("b.com", emptySession);
    expect(h2.memberDir).not.toBe(h1.memberDir); // 不征用 a.com 的成员
    expect(wipe).not.toHaveBeenCalled();
    await h2.release();
  });
});

describe("征用擦除(SPEC §2.4 双保险之二)", () => {
  it("只跳过缺失的布局，不能将无法读取的 Default 目录当成空目录", async () => {
    const root = await mkdtemp(join(tmpdir(), "creatoros-pool-"));
    try {
      await wipeProfileStorage(root);
      await writeFile(join(root, "Default"), "invalid");
      await expect(wipeProfileStorage(root)).rejects.toThrow();
    } finally {
      await rm(root, {recursive:true, force:true});
    }
  });

  it("域数超上限须征用他域成员 → 先目录级擦除再注入", async () => {
    const wipe = vi.fn(async () => {});
    const { pool } = makePool({ size: 2, wipe });
    // 占满两个成员的 lastDomain。
    const ha = await pool.checkout("a.com", emptySession);
    await ha.release();
    const hb = await pool.checkout("b.com", emptySession);
    await hb.release();
    // 第三个域 → 必须征用(a.com 成员是 FIFO 首个 idle)→ 擦除被调。
    const hc = await pool.checkout("c.com", emptySession);
    expect(wipe).toHaveBeenCalledTimes(1);
    expect([ha.memberDir, hb.memberDir]).toContain(hc.memberDir);
    await hc.release();
    // 擦除后成员归 c.com;再 checkout c.com → sticky 不再擦。
    const hc2 = await pool.checkout("c.com", emptySession);
    expect(hc2.memberDir).toBe(hc.memberDir);
    expect(wipe).toHaveBeenCalledTimes(1);
    await hc2.release();
  });

  it("擦除失败 → 拒用该成员换下一个(第二个擦除成功者被用)", async () => {
    const wiped: string[] = [];
    let first = true;
    const wipe = vi.fn(async (dir: string) => {
      wiped.push(dir);
      if (first) {
        first = false;
        throw new Error("EBUSY");
      }
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { pool } = makePool({ size: 2, wipe });
      const ha = await pool.checkout("a.com", emptySession);
      await ha.release();
      const hb = await pool.checkout("b.com", emptySession);
      await hb.release();
      const hc = await pool.checkout("c.com", emptySession);
      expect(wipe).toHaveBeenCalledTimes(2); // 第一个失败被拒 → 换下一个
      expect(hc.memberDir).toBe(wiped[1]); // 用的是第二个(擦除成功)成员
      await hc.release();
    } finally {
      warn.mockRestore();
    }
  });

  it("全部 idle 成员擦除都失败 → 诚实报错(绝不带脏注入)", async () => {
    const wipe = vi.fn(async () => {
      throw new Error("EPERM");
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { pool } = makePool({ size: 2, wipe });
      const ha = await pool.checkout("a.com", emptySession);
      await ha.release();
      const hb = await pool.checkout("b.com", emptySession);
      await hb.release();
      await expect(pool.checkout("c.com", emptySession)).rejects.toThrow(
        /擦除失败/,
      );
    } finally {
      warn.mockRestore();
    }
  });
});

describe("池满 FIFO 排队 + 并发上限", () => {
  it("征用擦除失败后，等待同域的调用方仍按顺序收到空出的成员", async () => {
    let fail!: () => void;
    const wipe = vi.fn(() => new Promise<void>((_, reject) => {
      fail = () => reject(new Error("locked"));
    }));
    const { pool, launched } = makePool({ size: 1, wipe });
    const first = await pool.checkout("a.com", emptySession);
    await first.release();
    const denied = expect(pool.checkout("b.com", emptySession)).rejects.toThrow(/擦除失败/);
    const controller = new AbortController();
    const next = [1, 2].map(() => pool.checkout("a.com", emptySession, {signal: controller.signal}));
    void Promise.allSettled(next);
    try {
      expect(pool.stats().queued).toBe(2);
      fail();
      await denied;
      expect(pool.stats()).toMatchObject({busy:1, queued:1});
      await (await next[0]!).release();
      await (await next[1]!).release();
      expect(wipe).toHaveBeenCalledOnce();
      expect(launched).toHaveLength(3);
      expect(pool.stats()).toEqual({size:1, busy:0, queued:0});
    } finally {
      controller.abort();
    }
  });

  it("并发归还等到同一次关闭完成，只回写一次", async () => {
    const { pool } = makePool({ size:1, stateOnReturn:{ cookies:[{name:"test"}], origins:[] } });
    const saveState = vi.fn(emptySession.saveState);
    const h = await pool.checkout("a.com", {...emptySession,saveState});
    let finish!: () => void;
    const closing = new Promise<void>(resolve => { finish = resolve; });
    h.context.close = vi.fn(() => closing);
    const first = h.release(), second = h.release();
    finish();
    await Promise.all([first,second]);
    expect(first).toBe(second);
    expect(saveState).toHaveBeenCalledOnce();
    expect(h.context.close).toHaveBeenCalledOnce();
  });

  it("关闭失败的成员在确认退出前不擦除、不重启，下次重试成功后才恢复使用", async () => {
    const wipe = vi.fn(async () => {});
    const { pool, launched } = makePool({ size:1, wipe });
    const h = await pool.checkout("a.com", emptySession);
    const close = vi.fn().mockRejectedValueOnce(Error("still live"))
      .mockRejectedValueOnce(Error("still live")).mockResolvedValue(undefined);
    h.context.close = close;
    await h.release();
    await expect(pool.checkout("b.com", emptySession)).rejects.toMatchObject({code:"BROWSER_PROFILE_BUSY"});
    expect(launched).toHaveLength(1);
    expect(wipe).not.toHaveBeenCalled();
    const second = await pool.checkout("b.com", emptySession);
    expect(close).toHaveBeenCalledTimes(3);
    expect(wipe).toHaveBeenCalledOnce();
    await second.release();
    expect(pool.stats()).toMatchObject({busy:0, queued:0});
  });

  it("取消注入且物理关闭失败时，也不能把原目录当作新目录", async () => {
    const controller = new AbortController();
    const ctx = makeFakeCtx();
    const close = vi.fn().mockRejectedValueOnce(Error("still live")).mockResolvedValue(undefined);
    ctx.close = close;
    const launch = vi.fn(async () => makeFakeCtx()).mockResolvedValueOnce(ctx);
    const wipe = vi.fn(async () => {});
    const pool = createBrowserPool({poolDir:"/tmp/pool", size:1, launch, wipeMemberStorage:wipe});
    const session = {...emptySession, getState:async () => {controller.abort();return null;}};
    await expect(pool.checkout("a.com", session, {signal:controller.signal})).rejects.toMatchObject({name:"AbortError"});
    const other = await pool.checkout("b.com", emptySession);
    expect(close).toHaveBeenCalledTimes(2);
    expect(wipe).toHaveBeenCalledOnce();
    expect(wipe.mock.invocationCallOrder[0]).toBeGreaterThan(close.mock.invocationCallOrder[1]!);
    await other.release();
  });

  it("全 busy → 排队;release 后按 FIFO 唤醒", async () => {
    const { pool } = makePool({ size: 1 });
    const h1 = await pool.checkout("a.com", emptySession);
    const order: string[] = [];
    const p2 = pool.checkout("b.com", emptySession).then((h) => {
      order.push("b");
      return h;
    });
    const p3 = pool.checkout("c.com", emptySession).then((h) => {
      order.push("c");
      return h;
    });
    expect(pool.stats().queued).toBe(2);
    await h1.release();
    const h2 = await p2;
    expect(order).toEqual(["b"]); // 严格 FIFO:b 先醒,c 还等着
    await h2.release();
    const h3 = await p3;
    expect(order).toEqual(["b", "c"]);
    await h3.release();
  });

  it("并发 checkout 不超池上限(launch 数 ≤ size)", async () => {
    const { pool, launched } = makePool({ size: 2 });
    const hs = [
      pool.checkout("a.com", emptySession),
      pool.checkout("b.com", emptySession),
      pool.checkout("c.com", emptySession),
      pool.checkout("d.com", emptySession),
    ];
    // 前两个立即拿到,后两个排队。
    const h1 = await hs[0];
    const h2 = await hs[1];
    expect(launched).toHaveLength(2);
    expect(pool.stats()).toMatchObject({ busy: 2, queued: 2 });
    await h1.release();
    await h2.release();
    const h3 = await hs[2];
    const h4 = await hs[3];
    await h3.release();
    await h4.release();
    expect(launched.length).toBeLessThanOrEqual(4); // 每次 checkout 一个 launch,但从未并存 >2
  });

  it("launch 失败 → 释放预留成员并上抛(不卡死池)", async () => {
    let fail = true;
    const pool = createBrowserPool<FakeCtx>({
      poolDir: "/tmp/pool",
      size: 1,
      launch: async () => {
        if (fail) throw new Error("launch boom");
        return makeFakeCtx();
      },
      wipeMemberStorage: async () => {},
    });
    await expect(pool.checkout("a.com", emptySession)).rejects.toThrow("launch boom");
    fail = false;
    const h = await pool.checkout("a.com", emptySession); // 成员未被卡成永久 busy
    await h.release();
  });
});

describe("checkout 注入 + return 回写(§2.5)", () => {
  const STATE = {
    cookies: [{ name: "sessionid", value: "v", domain: ".a.com", path: "/" }],
    origins: [
      { origin: "https://a.com", localStorage: [{ name: "jwt", value: "tok" }] },
    ],
  };

  it.each(["取消", "写入失败"])("[T-1506] 写入部分登录态后%s，同域下次启动也先隔离残留", async reason => {
    const controller = new AbortController();
    const saveState = vi.fn(emptySession.saveState);
    const first = makeFakeCtx();
    let partial = false;
    const trace: string[] = [];
    first.addCookies = async () => {
      partial = true;
      if (reason === "取消") controller.abort();
      else throw Error("注入失败");
    };
    first.close = async () => { trace.push("关闭"); };
    const pool = createBrowserPool({
      poolDir: "/tmp/pool", size: 1,
      launch: vi.fn(async () => { trace.push("再次启动"); return makeFakeCtx(); }).mockResolvedValueOnce(first),
      wipeMemberStorage: async () => { trace.push("隔离"); partial = false; },
    });
    const checkout = pool.checkout("a.com", {getState: async () => JSON.stringify(STATE), saveState}, {signal: controller.signal});
    if (reason === "取消") await expect(checkout).rejects.toMatchObject({name: "AbortError"});
    else await expect(checkout).rejects.toThrow("注入失败");
    const next = await pool.checkout("a.com", emptySession);
    expect(trace).toEqual(["关闭", "隔离", "再次启动"]);
    expect(partial).toBe(false);
    expect(first.initScripts).toEqual([]);
    expect(saveState).not.toHaveBeenCalled();
    await next.release();
    expect(pool.stats()).toMatchObject({busy: 0, queued: 0});
  });

  it("[T-1506] 清 Cookie 失败后同域排队者等物理关闭确认再隔离，保留已回写会话", async () => {
    const saveState = vi.fn(emptySession.saveState);
    const wipe = vi.fn(async () => {});
    const {pool} = makePool({ size: 1, wipe, stateOnReturn: STATE });
    const first = await pool.checkout("a.com", {...emptySession, saveState});
    first.context.clearCookies = async () => { throw Error("清理失败"); };
    const close = vi.fn(async () => {}).mockRejectedValueOnce(Error("仍在退出"));
    first.context.close = close;
    const waiting = pool.checkout("a.com", emptySession);
    await first.release();
    const next = await waiting;
    expect(close).toHaveBeenCalledTimes(2);
    expect(wipe).toHaveBeenCalledOnce();
    expect(wipe.mock.invocationCallOrder[0]).toBeGreaterThan(close.mock.invocationCallOrder[1]!);
    expect(saveState).toHaveBeenCalledExactlyOnceWith("a.com", JSON.stringify(STATE));
    await next.release();
    await (await pool.checkout("a.com", emptySession)).release();
    expect(wipe).toHaveBeenCalledOnce();
  });

  it("[T-1506] 同域存在未经清理的成员时优先用干净空位，不额外等待擦除", async () => {
    const wipe = vi.fn(async () => {});
    const {pool, launched} = makePool({ size: 2, wipe });
    const first = await pool.checkout("a.com", emptySession);
    first.context.clearCookies = async () => { throw Error("清理失败"); };
    await first.release();
    const next = await pool.checkout("a.com", emptySession);
    expect(next.memberDir).not.toBe(first.memberDir);
    expect(launched).toEqual([first.memberDir, next.memberDir]);
    expect(wipe).not.toHaveBeenCalled();
    await next.release();
    expect(pool.stats()).toEqual({size: 2, busy: 0, queued: 0});
  });

  it("[T-1506] 残留擦除失败不启动，排队后继仍须独立确认擦除后才能复用", async () => {
    const wipe = vi.fn(async () => {}).mockRejectedValueOnce(Error("擦除失败"));
    const {pool, launched} = makePool({ size: 1, wipe });
    const first = await pool.checkout("a.com", emptySession);
    first.context.clearCookies = async () => { throw Error("清理失败"); };
    const denied = expect(pool.checkout("a.com", emptySession)).rejects.toThrow("擦除失败");
    const waiting = pool.checkout("a.com", emptySession);
    await first.release();
    await denied;
    const next = await waiting;
    expect(wipe).toHaveBeenCalledTimes(2);
    expect(launched).toHaveLength(2);
    await next.release();
    expect(pool.stats()).toEqual({size: 1, busy: 0, queued: 0});
  });

  it("[T-1506] 残留成员无法擦除时换健康成员，不能带残留启动或卡住队列", async () => {
    const wipe = vi.fn(async () => {}).mockRejectedValueOnce(Error("擦除失败"));
    const {pool, launched} = makePool({ size: 2, wipe });
    const first = await pool.checkout("a.com", emptySession);
    const other = await pool.checkout("b.com", emptySession);
    first.context.clearCookies = async () => { throw Error("清理失败"); };
    await first.release();
    await other.release();
    const next = await pool.checkout("a.com", emptySession);
    expect(next.memberDir).toBe(other.memberDir);
    expect(wipe.mock.calls).toEqual([[first.memberDir], [other.memberDir]]);
    expect(launched).toEqual([first.memberDir, other.memberDir, other.memberDir]);
    await next.release();
    expect(pool.stats()).toEqual({size: 2, busy: 0, queued: 0});
  });

  it("DB 有该域 state → addCookies + addInitScript 回灌", async () => {
    const { pool, contexts } = makePool({ size: 1 });
    const session: PoolSessionPorts = {
      getState: async () => JSON.stringify(STATE),
      saveState: async () => {},
    };
    const h = await pool.checkout("a.com", session);
    const ctx = contexts[0];
    expect(ctx.addedCookies).toEqual([STATE.cookies]);
    expect(ctx.initScripts).toHaveLength(1);
    expect(ctx.initScripts[0]).toContain("https://a.com");
    expect(ctx.initScripts[0]).toContain("jwt");
    await h.release();
  });

  it("release → storageState 回写 saveState → clearCookies → close → 唤醒排队者", async () => {
    const saved: Array<{ domain: string; json: string }> = [];
    const { pool, contexts } = makePool({ size: 1, stateOnReturn: STATE });
    const session: PoolSessionPorts = {
      getState: async () => null,
      saveState: async (domain, json) => {
        saved.push({ domain, json });
      },
    };
    const h = await pool.checkout("a.com", session);
    const waiting = pool.checkout("b.com", emptySession);
    await h.release();
    expect(saved).toEqual([{ domain: "a.com", json: JSON.stringify(STATE) }]);
    const ctx = contexts[0];
    expect(ctx.clearedCookies).toBe(true);
    expect(ctx.closed).toBe(true);
    const h2 = await waiting; // 归还唤醒了排队者
    await h2.release();
  });

  it("回写失败(master-key 不可用拒存)→ warn 不阻断归还;release 幂等", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { pool, contexts } = makePool({ size: 1, stateOnReturn: STATE });
      const session: PoolSessionPorts = {
        getState: async () => null,
        saveState: async () => {
          throw new Error("master key 不可用");
        },
      };
      const h = await pool.checkout("a.com", session);
      await h.release();
      await h.release(); // 幂等
      expect(contexts[0].closed).toBe(true);
      expect(pool.stats().busy).toBe(0);
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});

describe("T-1506 清理等待与真实占用", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  function heldClose() {
    let resolve!: () => void, reject!: (error: Error) => void;
    const work = new Promise<void>((done, fail) => { resolve = done; reject = fail; });
    return {close: vi.fn(() => work), resolve, reject};
  }

  function observe(work: Promise<unknown>) {
    let result: unknown = "等待中";
    void work.then(() => { result = "完成"; }, error => { result = error; });
    return () => result;
  }

  it.each(["首次读取","启动后复读","旧端口","Cookie","脚本"])("%s不返回时，取消只释放当前借用，迟到值不再注入", async stage => {
    const controller = new AbortController(), held = heldClose();
    const json = JSON.stringify({
      cookies:[{name:"k", value:"value"}],
      origins:[{origin:"https://a.com", localStorage:[{name:"k",value:"value"}]}],
    });
    let reads = 0;
    const save = vi.fn(async () => ({saved:false, revision:null}));
    const session = stage==="旧端口" ? {...emptySession, getState:async () => {
      await held.close(); return json;
    }} : {userId:"owner", getStateVersioned:async () => {
      reads++;
      if ((stage==="首次读取" && reads===1) || (stage==="启动后复读" && reads===2)) await held.close();
      return {stateJson:json,revision:"v"};
    }, saveStateVersioned:save};
    const close = vi.fn(async () => {});
    const addCookies = vi.fn(async () => { if (stage==="Cookie") await held.close(); });
    const addInitScript = vi.fn(async () => { if (stage==="脚本") await held.close(); });
    const launch = vi.fn(async () => ({close,addCookies,addInitScript}));
    const pool = createBrowserPool({size:1,poolDir:"/memory",launch,wipeMemberStorage:async()=>{}});
    const failed = observe(pool.checkout("a.com",session,{signal:controller.signal}));
    await vi.advanceTimersByTimeAsync(0);
    expect(held.close).toHaveBeenCalledOnce();
    const next = pool.checkout("b.com", emptySession);
    controller.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(failed()).toBe(controller.signal.reason);
    expect(close).toHaveBeenCalledTimes(stage==="首次读取"?0:1);
    const other = await next;
    held.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(addCookies).toHaveBeenCalledTimes(["Cookie","脚本"].includes(stage)?1:0);
    expect(addInitScript).toHaveBeenCalledTimes(stage==="脚本"?1:0);
    expect(save).not.toHaveBeenCalled();
    expect(pool.stats()).toEqual({size:1, busy:1, queued:0});
    await other.release();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["原截止时间","无截止时间"])("读取池注入超过%s的等待预算，不再安装后续脚本", async mode => {
    const held = heldClose(), addInitScript = vi.fn(async () => {});
    const ctx = {...makeFakeCtx(),addCookies:held.close,addInitScript};
    const close = vi.fn(ctx.close);
    const pool = createBrowserPool({size:1,poolDir:"/memory",launch:async()=>({...ctx,close})});
    const session = {...emptySession,getState:async()=>JSON.stringify({
      cookies:[{name:"k",value:"v"}], origins:[{origin:"https://a.com",localStorage:[{name:"k",value:"v"}]}],
    })};
    const delay = mode==="原截止时间"?77:executionTimeoutMs();
    const outcome = observe(pool.checkout("a.com",session,mode==="原截止时间"?{deadlineAt:Date.now()+delay}:{}));
    await vi.advanceTimersByTimeAsync(delay-1);
    expect(outcome()).toBe("等待中");
    await vi.advanceTimersByTimeAsync(1);
    expect(outcome()).toMatchObject({message:"浏览器等待已超时"});
    expect(close).toHaveBeenCalledOnce();
    held.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(addInitScript).not.toHaveBeenCalled();
    expect(pool.stats()).toEqual({size:1,busy:0,queued:0});
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["成功", "仍拒绝"])("有空位时，首次关窗失败只在下次借用时补关一次，结果%s都不能堵住空位", async outcome => {
    const {pool} = makePool({size:2});
    const first = await pool.checkout("a.com",emptySession), hold = heldClose();
    const close = vi.fn(async()=>{}).mockRejectedValueOnce(Error("busy")).mockImplementationOnce(hold.close);
    first.context.close = close;
    await first.release();
    expect(close).toHaveBeenCalledOnce();
    const second = await pool.checkout("b.com",emptySession);
    expect(second.memberDir).not.toBe(first.memberDir);
    expect(close).toHaveBeenCalledTimes(2);
    await second.release();
    if (outcome === "成功") hold.resolve();
    else hold.reject(Error("busy"));
    await vi.advanceTimersByTimeAsync(0);
    expect(pool.stats().busy).toBe(outcome === "成功" ? 0 : 1);
    for (let i=0; i<5; i++) await (await pool.checkout("b.com",emptySession)).release();
    expect(close).toHaveBeenCalledTimes(2);
    const b = await pool.checkout("b.com",emptySession);
    const a = await pool.checkout("a.com",emptySession);
    expect(a.memberDir).toBe(first.memberDir);
    expect(close).toHaveBeenCalledTimes(outcome === "成功" ? 2 : 3);
    await a.release();
    await b.release();
    expect(pool.stats().busy).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["读状态", "清 Cookie", "保存登录"])("%s卡住也尝试关窗，迟到结果不得改动后续借用", async stage => {
    const hold = heldClose(), wipe = vi.fn(async () => {});
    const {pool} = makePool({size:1, wipe, stateOnReturn:{cookies:[{name:"k", value:"old"}]}});
    const save = vi.fn(async () => { if (stage === "保存登录") await hold.close(); });
    const first = await pool.checkout("a.com", {...emptySession, saveState:save});
    const close = vi.fn(async () => {});
    first.context.close = close;
    if (stage === "读状态") first.context.storageState = async () => {
      await hold.close();
      return {cookies:[{name:"k", value:"old"}]};
    };
    const clear = vi.fn(async () => { if (stage === "清 Cookie") await hold.close(); });
    first.context.clearCookies = clear;
    const result = observe(first.release());
    await vi.advanceTimersByTimeAsync(executionTimeoutMs() - 1);
    expect(close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(result()).toMatchObject({message:"浏览器等待已超时"});
    expect(close).toHaveBeenCalledOnce();
    if (stage === "保存登录") {
      // 已送出的写入没有回执时，先关窗但保持占用，不能让后来的保存越过它。
      await expect(pool.checkout("b.com", emptySession)).rejects.toMatchObject({code:"BROWSER_PROFILE_BUSY"});
      hold.resolve();
      await vi.advanceTimersByTimeAsync(0);
    }
    const next = await pool.checkout("a.com", emptySession);
    expect(wipe).toHaveBeenCalledOnce();
    hold.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(save).toHaveBeenCalledTimes(stage === "读状态" ? 0 : 1);
    expect(clear).toHaveBeenCalledTimes(stage === "清 Cookie" ? 1 : 0);
    expect(close).toHaveBeenCalledOnce();
    expect(pool.stats().busy).toBe(1);
    await next.release();
    expect(pool.stats()).toEqual({size:1,busy:0,queued:0});
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["取消", "原截止时间"])("%s结束归还等待，迟到的物理关闭只放行一次", async cause => {
    const wipe = vi.fn(async () => {});
    const {pool, launched} = makePool({size:1, wipe});
    const controller = new AbortController(), held = heldClose();
    const options = cause === "取消" ? {signal:controller.signal} : {deadlineAt:Date.now()+90};
    const handle = await pool.checkout("a.com", emptySession, options);
    handle.context.close = held.close;
    await vi.advanceTimersByTimeAsync(70);
    const release = handle.release(), outcome = observe(release);
    expect(handle.release()).toBe(release);
    const queued = pool.checkout("b.com", emptySession);
    await vi.advanceTimersByTimeAsync(19);
    expect(outcome()).toBe("等待中");
    controller.abort();
    await vi.advanceTimersByTimeAsync(1);
    if (cause === "取消") expect(outcome()).toBe(controller.signal.reason);
    else expect(outcome()).toMatchObject({message:"浏览器等待已超时"});
    expect(pool.stats()).toMatchObject({busy:1, queued:1});
    expect(wipe).not.toHaveBeenCalled();
    expect(launched).toHaveLength(1);
    held.resolve();
    const next = await queued;
    expect(held.close).toHaveBeenCalledOnce();
    expect(wipe).toHaveBeenCalledOnce();
    await next.release();
    expect(pool.stats()).toMatchObject({busy:0, queued:0});
  });

  it.each(["取消", "原截止时间"])("%s结束补关等待，依据迟到的实际结果决定是否仍需补关", async cause => {
    const wipe = vi.fn(async () => {});
    const {pool, launched} = makePool({size:1, wipe});
    const h = await pool.checkout("a.com", emptySession), held = heldClose();
    const close = vi.fn(async () => {}).mockRejectedValueOnce(Error("still live")).mockImplementationOnce(held.close);
    h.context.close = close;
    await h.release();
    const controller = new AbortController();
    const options = cause === "取消" ? {signal:controller.signal} : {deadlineAt:Date.now()+60};
    const outcome = observe(pool.checkout("b.com", emptySession, options));
    await vi.advanceTimersByTimeAsync(0);
    expect(close).toHaveBeenCalledTimes(2);
    controller.abort();
    await vi.advanceTimersByTimeAsync(60);
    if (cause === "取消") expect(outcome()).toBe(controller.signal.reason);
    else expect(outcome()).toMatchObject({message:"浏览器等待已超时"});
    expect(launched).toHaveLength(1);
    expect(wipe).not.toHaveBeenCalled();
    expect(pool.stats().busy).toBe(1);
    if (cause === "取消") held.resolve();
    else held.reject(Error("still live"));
    await vi.advanceTimersByTimeAsync(0);
    const next = await pool.checkout("c.com", emptySession);
    expect(close).toHaveBeenCalledTimes(cause === "取消" ? 2 : 3);
    expect(wipe).toHaveBeenCalledOnce();
    await next.release();
    expect(pool.stats().busy).toBe(0);
  });

  it("注入失败后收尾挂起，取消等待时保留原错误，档案仍被隔离", async () => {
    const controller = new AbortController(), held = heldClose();
    const failure = Error("注入失败"), wipe = vi.fn(async () => {});
    const broken = makeFakeCtx();
    broken.close = held.close;
    broken.addCookies = async () => { throw failure; };
    const launch = vi.fn(async () => makeFakeCtx()).mockResolvedValueOnce(broken);
    const pool = createBrowserPool({poolDir:"memory", size:1, wipeMemberStorage:wipe, launch});
    const outcome = observe(pool.checkout("a.com", {
      ...emptySession, getState: async () => JSON.stringify({cookies:[{name:"fixture", value:"a"}]}),
    }, {signal:controller.signal}));
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(outcome()).toBe(failure);
    expect(held.close).toHaveBeenCalledOnce();
    expect(pool.stats().busy).toBe(1);
    expect(wipe).not.toHaveBeenCalled();
    held.resolve();
    await (await pool.checkout("a.com", emptySession)).release();
    expect(held.close).toHaveBeenCalledOnce();
    expect(wipe).toHaveBeenCalledOnce();
  });

  it("重登导致旧上下文失效，关窗期间取消不会二次关闭或重启", async () => {
    const held = heldClose(), controller = new AbortController(), stale = makeFakeCtx();
    const state = {cookies:[{name:"fixture", value:"a"}]};
    const current = {stateJson:JSON.stringify(state), revision:"1"};
    const owner = {
      userId:"fixture", getStateVersioned:async () => ({...current}),
      saveStateVersioned:async () => ({saved:true, revision:current.revision}),
    };
    stale.close = held.close;
    const launch = vi.fn(async () => makeFakeCtx(state)).mockResolvedValueOnce(makeFakeCtx(state))
      .mockImplementationOnce(async () => { current.revision = "2"; return stale; });
    const wipe = vi.fn(async () => {});
    const pool = createBrowserPool({poolDir:"memory", size:1, wipeMemberStorage:wipe, launch});
    await (await pool.checkout("a.com", owner)).release();
    const outcome = observe(pool.checkout("a.com", owner, {signal:controller.signal}));
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(outcome()).toBe(controller.signal.reason);
    expect(held.close).toHaveBeenCalledOnce();
    expect(pool.stats().busy).toBe(1);
    expect(launch).toHaveBeenCalledTimes(2);
    expect(wipe).toHaveBeenCalledOnce();
    held.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(pool.stats().busy).toBe(0);
    expect(held.close).toHaveBeenCalledOnce();
    expect(launch).toHaveBeenCalledTimes(2);
  });

  it.each(["默认", "仅传取消信号"])("%s没有截止时间时仅给清理计时，所有成员都收尾超时后通知已排队和新来的请求", async mode => {
    const {pool, launched} = makePool({size:1});
    const handle = await pool.checkout("a.com", emptySession), held = heldClose();
    handle.context.close = held.close;
    const options = mode === "默认" ? {} : {signal:new AbortController().signal};
    const waiting = observe(pool.checkout("b.com", emptySession, options));
    await vi.advanceTimersByTimeAsync(executionTimeoutMs() + 1);
    expect(waiting()).toBe("等待中");
    const released = observe(handle.release());
    await vi.advanceTimersByTimeAsync(executionTimeoutMs() - 1);
    expect(waiting()).toBe("等待中");
    await vi.advanceTimersByTimeAsync(1);
    expect(released()).toMatchObject({message:"浏览器等待已超时"});
    expect(waiting()).toMatchObject({code:"BROWSER_PROFILE_BUSY"});
    await expect(pool.checkout("c.com", emptySession, options)).rejects.toMatchObject({code:"BROWSER_PROFILE_BUSY"});
    expect(pool.stats()).toMatchObject({busy:1, queued:0});
    expect(launched).toHaveLength(1);
    held.resolve();
    await vi.advanceTimersByTimeAsync(0);
    await (await pool.checkout("d.com", emptySession)).release();
    expect(pool.stats()).toMatchObject({busy:0, queued:0});
  });

  it("调用者先取消，迟到清理超时只影响全被占用的队列，不阻断仍在正常使用的成员", async () => {
    const {pool} = makePool({size:2});
    const controller = new AbortController(), held = heldClose();
    const first = await pool.checkout("a.com", emptySession, {signal:controller.signal});
    const active = await pool.checkout("b.com", emptySession);
    first.context.close = held.close;
    const released = observe(first.release());
    controller.abort();
    const next = pool.checkout("c.com", emptySession);
    const result = observe(next);
    await vi.advanceTimersByTimeAsync(executionTimeoutMs());
    expect(released()).toBe(controller.signal.reason);
    expect(result()).toBe("等待中");
    await active.release();
    const last = await next;
    expect(last.memberDir).toBe(active.memberDir);
    const alsoHeld = heldClose();
    last.context.close = alsoHeld.close;
    const waiting = observe(pool.checkout("d.com", emptySession));
    observe(last.release());
    await vi.advanceTimersByTimeAsync(executionTimeoutMs());
    expect(waiting()).toMatchObject({code:"BROWSER_PROFILE_BUSY"});
    held.resolve(); alsoHeld.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(pool.stats()).toMatchObject({busy:0, queued:0});
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("T-915 排队取消与启动清理", () => {
  it("池满排队时取消，立即移出队列且归还后不启动", async () => {
    const {pool, launched} = makePool({size: 1});
    const first = await pool.checkout("a.com", emptySession);
    const controller = new AbortController();
    const pending = pool.checkout("b.com", emptySession, {signal: controller.signal});
    const rejection = expect(pending).rejects.toThrow();
    controller.abort();
    await rejection;
    expect(pool.stats().queued).toBe(0);
    await first.release();
    expect(launched).toHaveLength(1);
  });

  it("启动途中取消，关闭迟到 context 并释放成员", async () => {
    const controller = new AbortController();
    const ctx = makeFakeCtx();
    const pool = createBrowserPool({poolDir: "/tmp/pool", size: 1, launch: async () => {controller.abort(); return ctx;}});
    await expect(pool.checkout("a.com", emptySession, {signal: controller.signal})).rejects.toThrow();
    expect(ctx.closed).toBe(true);
    expect(pool.stats().busy).toBe(0);
  });
});

it("T-915 到期队首被归还操作先唤醒，不能阻塞后续有效等待者", async () => {
  vi.useFakeTimers();
  try {
    const {pool} = makePool({size: 1});
    const first = await pool.checkout("a.com", emptySession);
    const expired = pool.checkout("b.com", emptySession, {deadlineAt: Date.now() + 100});
    const rejected = expect(expired).rejects.toThrow();
    const next = pool.checkout("a.com", emptySession);
    vi.setSystemTime(Date.now() + 101);
    await first.release();
    await rejected;
    const handle = await next;
    await handle.release();
    expect(pool.stats()).toMatchObject({busy: 0, queued: 0});
  } finally {vi.useRealTimers();}
});
