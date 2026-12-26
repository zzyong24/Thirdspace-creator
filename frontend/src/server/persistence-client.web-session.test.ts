/**
 * [B-01] Web Session Vault 路径穿越纵深防御 —— **真实代码路径**集成测(非复制逻辑):
 * 走 getWebSessionRuntime()(完整 persistence bundle)+ 真实文件系统(临时目录),证明:
 *   · 防御①②(解析处 webAuthDirFor:白名单 + containment)——攻击 domain 在 sessionStatus/
 *     removeSession 处被拒,**不触碰文件系统**(基目录外的哨兵完好)。
 *   · 防御③(删除处 removeSession:realpath 复查)——`.auth/web/<domain>` 是指向基目录外的
 *     symlink 时拒删(防 symlink 逃逸),受害目录完好。
 *   · 合法 hostname 正常删除(不误伤正向路径)。
 *   · listSessions 跳过磁盘上的不合规目录名(读操作宽容,不炸列表)。
 *
 * 注意:CREATOROS_WEB_AUTH_DIR 必须在**首次** getWebSessionRuntime()(触发 buildPersistence)
 * 之前设好 —— bundle 是进程级单例,故本文件在 import 后、任何 runtime 调用前设置 env。
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { mkdtemp, mkdir, writeFile, symlink, rm, stat, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { EventEmitter } from "node:events";
import { setImmediate as nextTurn } from "node:timers/promises";
import nodePath from "node:path";
import {
  getWebSessionRuntime, getIdentityService,
  __resetPersistenceForTests,
} from "@/server/persistence-client";
import type { RequestContext } from "@creatoros/contract";
import { executionTimeoutMs } from "@creatoros/contract/timeout-policy";
import { openWebLoginWindow, type WebSessionDeps } from "@/server/ingestion/web-session";
import { DEFAULT_LAUNCH_TIMEOUT_MS, guardedLaunch } from "@/server/ingestion/chromium-guard";

const ports = vi.hoisted(() => ({
  open: vi.fn<NonNullable<WebSessionDeps["openContext"]>>(),
  listDomains: vi.fn(async (_ctx: RequestContext): Promise<Array<{domain:string; updatedAt:string}>> => []),
  getState: vi.fn(async (_ctx: RequestContext, _domain: string): Promise<string | null> => null),
  removeState: vi.fn(async (_ctx: RequestContext, _domain: string) => false),
  saveState: vi.fn(async (_ctx: RequestContext, _domain: string, _json: string) => {}),
  saveStateVersioned: vi.fn(async (_ctx: RequestContext, _domain: string, _json: string, _revision: string | null) =>
    ({saved: true, revision: "fixture"})),
  blockedPath: "",
}));
vi.mock("node:fs/promises", async load => {
  const fs = await load<typeof import("node:fs/promises")>();
  return {...fs, rm: async (...args: Parameters<typeof fs.rm>) => {
    if (ports.blockedPath && args[0] === ports.blockedPath) {
      throw Object.assign(new Error("EBUSY " + ports.blockedPath), {code: "EBUSY"});
    }
    return fs.rm(...args);
  }};
});
vi.mock("@creatoros/backend/modules/browser-sessions", async load => ({
  ...await load<typeof import("@creatoros/backend/modules/browser-sessions")>(),
  createBrowserSessionsService: () => ({
    listDomains: ports.listDomains, getState: ports.getState,
    removeState: ports.removeState, saveState: ports.saveState,
    saveStateVersioned: ports.saveStateVersioned,
  }),
}));
vi.mock("@/server/ingestion/web-session", async load => {
  const web = await load<typeof import("@/server/ingestion/web-session")>();
  return {
    ...web,
    openWebLoginWindow: (opts: Parameters<typeof web.openWebLoginWindow>[0], deps: WebSessionDeps) =>
      web.openWebLoginWindow(opts, {...deps, openContext: ports.open}),
    checkWebSessionStatus: (opts: Parameters<typeof web.checkWebSessionStatus>[0], deps: WebSessionDeps) =>
      web.checkWebSessionStatus(opts, {...deps, openContext: ports.open}),
    importLegacyProfileState: (opts: Parameters<typeof web.importLegacyProfileState>[0], deps: WebSessionDeps) =>
      web.importLegacyProfileState(opts, {...deps, openContext: ports.open}),
  };
});

function fakeContext(close = vi.fn(async () => {})) {
  const page = {goto: async () => {}, waitForTimeout: async () => {}};
  const cookies = [{name:"sessionid", value:"fixture"}];
  return {pages: () => [page], newPage: async () => page, close,
    cookies: async () => cookies, storageState: async () => ({cookies, origins:[]})};
}
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return {resolve, promise};
}

// [T-370a] runtime 各操作带 ctx(登录态真值迁 browser_sessions 加密表,user 级 stamp)。
let ctx: RequestContext;

let root: string; // 临时根:root/web = 保管库基目录;root/victim = 库外受害哨兵
let base: string;
let victim: string;
let runtime: Awaited<ReturnType<typeof getWebSessionRuntime>>;

async function exists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

beforeAll(async () => {
  root = await mkdtemp(nodePath.join(tmpdir(), "creatoros-websession-b01-"));
  base = nodePath.join(root, "web");
  victim = nodePath.join(root, "victim");
  await mkdir(base, { recursive: true });
  await mkdir(victim, { recursive: true });
  await writeFile(nodePath.join(victim, "master-key.txt"), "sentinel");
  // 基目录外的哨兵文件(模拟 <appData> 同级的 master key / db):任何攻击都不得动它。
  await writeFile(nodePath.join(root, "app-data-sentinel.txt"), "sentinel");

  process.env.CREATOROS_WEB_AUTH_DIR = base;
  __resetPersistenceForTests(); // 丢掉其它测试文件可能建过的单例,确保本 env 生效
  runtime = await getWebSessionRuntime();
  ctx = await (await getIdentityService()).resolveLocalContext();
});

beforeEach(() => {
  ports.blockedPath = "";
  ports.open.mockReset().mockImplementation(async () => fakeContext());
  ports.listDomains.mockReset();
  ports.getState.mockReset();
  ports.saveState.mockReset();
  ports.saveStateVersioned.mockReset();
  ports.removeState.mockReset();
});

afterAll(async () => {
  delete process.env.CREATOROS_WEB_AUTH_DIR;
  __resetPersistenceForTests();
  await rm(root, { recursive: true, force: true });
});

describe("[T-1506] 登录确认、状态和移除共享用户归属", () => {
  function guardedLoginWindow() {
    const events = new EventEmitter();
    let closed = false;
    // Playwright 的 _onClose 先设置 isClosed 再发 close。通过真正的启动守卫转交同一对象。
    const externalClose = () => { closed = true; events.emit("close"); };
    const close = vi.fn(async () => externalClose());
    const original = fakeContext(close);
    const state = vi.fn(async () => {
      if (closed) throw new Error("Target closed");
      return original.storageState();
    });
    const context = {...original, storageState:state, isClosed:() => closed,
      on:events.on.bind(events), off:events.off.bind(events)};
    ports.open.mockImplementationOnce(authDir => guardedLaunch(authDir,async () => context,{},{
      listProfileProcesses:async()=>[], removeFile:async()=>{},
    }));
    return {externalClose, close, state, listeners:() => events.listenerCount("close")};
  }

  it.each(["confirmSession","cancelSession"] as const)("T-1506 外部关窗后 %s 拒绝已结束的标记，不读取或保存旧登录", async action => {
    const domain = action.toLowerCase() + "-closed.example.org";
    const win = guardedLoginWindow();
    const opened = await runtime.loginSession(ctx,"https://" + domain);
    win.externalClose();
    await expect(runtime[action](domain,ctx,opened.windowId)).rejects.toMatchObject({code:"WEB_LOGIN_WINDOW_STALE"});
    expect(win.state).not.toHaveBeenCalled();
    expect(ports.saveState).not.toHaveBeenCalled();
    expect(win.close).not.toHaveBeenCalled();
    await expect(runtime.confirmSession(domain,ctx)).resolves.toEqual({domain,loggedIn:false});
  });

  it.each(["成功","失败"])("T-1506 外部关窗中断确认，读取迟到%s也不保存且不阻塞后续登录", async result => {
    const domain = "closing-read.example.org", started = deferred(), held = deferred();
    const win = guardedLoginWindow();
    win.state.mockImplementationOnce(async () => {
      started.resolve();
      await held.promise;
      if (result === "失败") throw new Error("Target closed");
      return fakeContext().storageState();
    });
    const opened = await runtime.loginSession(ctx,"https://" + domain);
    const listeners = win.listeners();
    let outcome: unknown;
    const pending = runtime.confirmSession(domain,ctx,opened.windowId)
      .then(value => {outcome=value;}, error => {outcome=error;});
    try {
      await started.promise;
      win.externalClose();
      await nextTurn();
      expect(outcome).toMatchObject({code:"WEB_LOGIN_WINDOW_STALE"});
      expect(win.listeners()).toBe(listeners);
      const replacement = await runtime.loginSession(ctx,"https://" + domain);
      await runtime.cancelSession(domain,ctx,replacement.windowId);
    } finally {
      held.resolve();
      await pending;
    }
    await nextTurn();
    expect(ports.saveState).not.toHaveBeenCalled();
    expect(win.close).not.toHaveBeenCalled();
  });

  it.each(["确认","取消","旧版确认","持久目录"])("T-1506 外部关窗保护不拦截正常%s，主动关闭前撤销临时监听", async action => {
    const domain = "active-confirm.example.org";
    const win = guardedLoginWindow();
    if (action === "持久目录") win.state.mockRejectedValueOnce(new Error("读取失败"));
    const opened = await runtime.loginSession(ctx,"https://" + domain);
    const listeners = win.listeners();
    const beforeClose: number[] = [];
    win.close.mockImplementationOnce(async () => {beforeClose.push(win.listeners()); win.externalClose();});
    if (action === "取消") {
      await expect(runtime.cancelSession(domain,ctx,opened.windowId)).resolves.toEqual({domain,cancelled:true});
    } else {
      await expect(runtime.confirmSession(domain,ctx,action==="旧版确认"?undefined:opened.windowId))
        .resolves.toEqual({domain,loggedIn:true});
    }
    expect(beforeClose).toEqual([listeners]);
    expect(ports.saveState).toHaveBeenCalledTimes(action==="确认" || action==="旧版确认" ? 1 : 0);
  });

  it.each(["confirmSession","cancelSession"] as const)("T-1506 窗口 A 的 %s 排在重开之后，不得取走或保存 B", async action => {
    const domain = action.toLowerCase() + ".example.org";
    const a = fakeContext(), b = fakeContext();
    ports.open.mockResolvedValueOnce(a).mockResolvedValueOnce(b);
    const first = await runtime.loginSession(ctx, "https://" + domain);
    try {
      // B 已进入维护队列，但仍在等待磁盘检查。此时取到的旧 handle 不能决定 A 的请求有效。
      const reopening = runtime.loginSession(ctx, "https://" + domain);
      const stale = runtime[action](domain, ctx, first.windowId).catch(error => error);
      const second = await reopening;
      const result = await stale;
      expect(a.close).toHaveBeenCalledOnce();
      expect(b.close).not.toHaveBeenCalled();
      expect(ports.saveState).not.toHaveBeenCalled();
      expect(result).toMatchObject({code:"WEB_LOGIN_WINDOW_STALE"});
      expect(first.windowId).toBeTruthy();
      expect(second.windowId).not.toBe(first.windowId);
      await expect(runtime[action](domain,ctx,"")).rejects.toMatchObject({code:"WEB_LOGIN_WINDOW_STALE"});
      await expect(runtime.confirmSession(domain,ctx,second.windowId)).resolves.toEqual({domain,loggedIn:true});
      await expect(runtime[action](domain,ctx,second.windowId)).rejects.toMatchObject({code:"WEB_LOGIN_WINDOW_STALE"});
      expect(b.close).toHaveBeenCalledOnce();
      expect(ports.saveState).toHaveBeenCalledOnce();
    } finally {
      await runtime.cancelSession(domain,ctx);
    }
  });

  it("T-1506 窗口明确移除后不允许迟到确认，无头旧客户端仍可取消", async () => {
    const domain = "remove-window.example.org", opened = fakeContext();
    ports.open.mockResolvedValueOnce(opened);
    ports.removeState.mockResolvedValueOnce(true);
    const stale = await runtime.loginSession(ctx, "https://" + domain);
    expect(await runtime.removeSession(ctx,domain)).toEqual({removed:true});
    expect(opened.close).toHaveBeenCalledOnce();
    await expect(runtime.confirmSession(domain,ctx,stale.windowId)).rejects.toMatchObject({code:"WEB_LOGIN_WINDOW_STALE"});
    await runtime.loginSession(ctx,"https://" + domain);
    expect(await runtime.cancelSession(domain,ctx)).toEqual({domain,cancelled:true});
    expect(ports.saveState).not.toHaveBeenCalled();
  });

  it("数据库暂不可读时不把网站列表伪装成空，也不向界面泄漏读取详情", async () => {
    ports.listDomains.mockRejectedValueOnce(new Error("private database location"));
    await expect(runtime.listSessions(ctx)).rejects.toThrow(/^暂时无法读取网站列表，请重新加载。$/);
    expect(ports.open).not.toHaveBeenCalled();
    const updatedAt="2026-12-26T00:00:00.000Z";
    ports.listDomains.mockResolvedValueOnce([{domain:"retry.example.org",updatedAt}]);
    expect(await runtime.listSessions(ctx)).toContainEqual({domain:"retry.example.org",lastLoginAt:updatedAt});
  });

  it("批量刷新停在 A 时移除 B，迟到的 B 状态检查不启动、不重建、不重新列出档案", async () => {
    const a = "refresh-a.example.org", b = "refresh-b.example.org";
    const started = deferred(), resume = deferred();
    for (const domain of [a, b]) await mkdir(nodePath.join(base, domain));
    ports.open.mockImplementation(async authDir => {
      // 模拟真实 Chromium 启动时创建持久目录，测试只操作本文件的临时保管库。
      await mkdir(authDir, {recursive:true});
      if (nodePath.basename(authDir) === a) { started.resolve(); await resume.promise; }
      return {...fakeContext(), cookies: async () => []};
    });
    const refresh = runtime.sessionStatus(ctx, a).then(() => runtime.sessionStatus(ctx, b));
    await started.promise;
    try {
      expect(await runtime.removeSession(ctx, b)).toEqual({removed:true});
    } finally { resume.resolve(); }
    expect(await refresh).toEqual({domain:b, loggedIn:false});
    expect({
      opened: ports.open.mock.calls.map(([dir]) => nodePath.basename(dir)),
      recreated: await exists(nodePath.join(base, b)),
      listed: (await runtime.listSessions(ctx)).some(site => site.domain === b),
    }).toEqual({opened:[a], recreated:false, listed:false});
    expect(ports.saveStateVersioned).not.toHaveBeenCalled();
  });

  it("已排在移除之后的同域状态检查只读移除后的记录", async () => {
    const domain = "queued-remove.example.org";
    let state: string | null = JSON.stringify(await fakeContext().storageState());
    const removing = deferred(), resume = deferred();
    ports.getState.mockImplementation(async () => state);
    ports.removeState.mockImplementationOnce(async () => {
      removing.resolve();
      await resume.promise;
      state = null;
      return true;
    });
    const remove = runtime.removeSession(ctx, domain);
    await removing.promise;
    const status = runtime.sessionStatus(ctx, domain);
    resume.resolve();
    expect(await remove).toEqual({removed:true});
    expect(await status).toEqual({domain, loggedIn:false});
    expect(ports.getState).toHaveBeenCalledExactlyOnceWith(ctx, domain);
    expect(ports.open).not.toHaveBeenCalled();
  });

  it.each([true, false])("只有数据库记录时仍回灌并按浏览器读回的 cookie 判断登录态 %s", async loggedIn => {
    const domain = "db-only.example.org";
    const cookies = await fakeContext().cookies();
    const addCookies = vi.fn(async (_cookies: unknown[]) => {});
    ports.getState.mockResolvedValueOnce(JSON.stringify({cookies, origins:[]}));
    ports.open.mockResolvedValueOnce({...fakeContext(), addCookies, cookies: async () => loggedIn ? cookies : []});
    expect(await runtime.sessionStatus(ctx, domain)).toEqual({domain, loggedIn});
    expect(ports.getState).toHaveBeenCalledExactlyOnceWith(ctx, domain);
    expect(addCookies).toHaveBeenCalledExactlyOnceWith(cookies);
    expect(ports.open).toHaveBeenCalledOnce();
    expect(ports.saveStateVersioned).not.toHaveBeenCalled();
  });

  it.each([true, false])("读取失败时明确返回错误，不能启动探针或导入旧档案，目录存在 %s", async legacy => {
    const domain = legacy ? "unreadable-legacy.example.org" : "unreadable.example.org";
    const dir = nodePath.join(base, domain);
    if (legacy) {
      await mkdir(dir);
      await writeFile(nodePath.join(dir, "marker"), "fixture");
    }
    ports.getState.mockRejectedValueOnce(new Error("数据库不可用 " + base));
    await expect(runtime.sessionStatus(ctx, domain)).rejects.toThrow(/^读取网站登录状态失败，请稍后重试。$/);
    expect(ports.open).not.toHaveBeenCalled();
    expect(ports.saveStateVersioned).not.toHaveBeenCalled();
    expect(await exists(dir)).toBe(legacy);
  });

  it("确认正在关窗时移除必须等保存结束，旧确认不能再写回", async () => {
    const domain = "confirm-order.example.org";
    const started = deferred(), pending = deferred(), trace: string[] = [];
    ports.open.mockResolvedValueOnce(fakeContext(vi.fn(async () => { started.resolve(); await pending.promise; })));
    ports.saveState.mockImplementationOnce(async () => { trace.push("保存"); });
    ports.removeState.mockImplementationOnce(async () => { trace.push("移除"); return true; });
    await runtime.loginSession(ctx, "https://" + domain);
    const confirm = runtime.confirmSession(domain, ctx);
    await started.promise;
    const remove = runtime.removeSession(ctx, domain);
    await Promise.resolve();
    pending.resolve();
    await expect(confirm).resolves.toEqual({domain, loggedIn:true});
    await expect(remove).resolves.toEqual({removed:true});
    expect(trace).toEqual(["保存", "移除"]);
  });

  it("移除先于确认时先关本人的窗口，不能再确认或写回", async () => {
    const domain = "remove-pending.example.org", opened = fakeContext();
    ports.open.mockResolvedValueOnce(opened);
    await runtime.loginSession(ctx, "https://" + domain);
    await runtime.removeSession(ctx, domain);
    expect(await runtime.confirmSession(domain, ctx)).toEqual({domain, loggedIn:false});
    expect(opened.close).toHaveBeenCalledOnce();
    expect(ports.saveState).not.toHaveBeenCalled();
  });

  it("数据库失败时拒绝返回成功，错误中没有原始路径", async () => {
    const domain = "failed-db.example.org";
    await mkdir(nodePath.join(base, domain));
    ports.removeState.mockRejectedValueOnce(new Error("数据库故障 " + base));
    await expect(runtime.removeSession(ctx, domain)).rejects.toThrow(/^移除网站登录失败，请稍后重试。$/);
  });

  it("原目录仍被占用时拒绝返回成功，保留登录记录供重试", async () => {
    const domain = "failed-dir.example.org";
    const dir = nodePath.join(base, domain);
    await mkdir(dir);
    ports.blockedPath = await (await import("node:fs/promises")).realpath(dir);
    ports.removeState.mockResolvedValue(true);
    await expect(runtime.removeSession(ctx, domain)).rejects.toThrow(/^移除网站登录失败，请稍后重试。$/);
    expect(ports.removeState).not.toHaveBeenCalled();
    ports.blockedPath = "";
    expect(await runtime.removeSession(ctx, domain)).toEqual({removed:true});
  });

  it("同级档案链接不得被跟随，也不能对对应域执行部分删除", async () => {
    const sibling = nodePath.join(base, "sibling.example.org"), domain = "alias.example.org";
    await mkdir(sibling);
    await symlink(sibling, nodePath.join(base, domain), process.platform === "win32" ? "junction" : "dir");
    expect(await runtime.removeSession(ctx, domain)).toEqual({removed:false});
    expect(await exists(sibling)).toBe(true);
    expect(ports.removeState).not.toHaveBeenCalled();
  });

  it("别人的本机旧档案既不能列出和探测，也不能作为自己的会话移除", async () => {
    const domain = "local-only.example.org", dir = nodePath.join(base, domain);
    const other = {...ctx, userId: "another-local-user"};
    await mkdir(dir);
    await writeFile(nodePath.join(dir, "state"), "fixture");
    expect((await runtime.listSessions(other)).map(s => s.domain)).not.toContain(domain);
    await runtime.sessionStatus(other, domain);
    expect(ports.open.mock.calls.some(([path]) => path === dir)).toBe(false);
    await runtime.removeSession(other, domain);
    expect(await exists(dir)).toBe(true);
  });

  it("相同域的两个用户各自开窗，状态探针和确认取消不得跨用户", async () => {
    const domain = "owned.example.org", other = {...ctx, userId: "other-user"};
    const a = fakeContext(), b = fakeContext();
    ports.open.mockResolvedValueOnce(a).mockResolvedValueOnce(b);
    await runtime.loginSession(ctx, "https://" + domain);
    try {
      await runtime.cancelSession(domain, other);
      expect(await runtime.confirmSession(domain, other)).toEqual({domain, loggedIn:false});
      await runtime.loginSession(other, "https://" + domain);
      expect(a.close).not.toHaveBeenCalled();
      expect(ports.open.mock.calls[0]![0]).not.toBe(ports.open.mock.calls[1]![0]);
      await runtime.sessionStatus(ctx, domain);
      expect(ports.open).toHaveBeenCalledTimes(2);
      expect(await runtime.confirmSession(domain, ctx)).toEqual({domain, loggedIn:true});
      expect(ports.saveState).toHaveBeenCalledExactlyOnceWith(ctx, domain, expect.any(String));
      expect(b.close).not.toHaveBeenCalled();
    } finally {
      await runtime.cancelSession(domain, other);
      await runtime.cancelSession(domain, ctx);
    }
    expect(b.close).toHaveBeenCalledOnce();
  });

  it("非本机身份只复用自己的登录目录，列出和移除均不影响主用户对同域的登录", async () => {
    const domain = "separate.example.org", other = {...ctx, userId: "../用户/有空格"};
    await mkdir(nodePath.join(base, domain));
    await runtime.loginSession(other, "https://" + domain);
    await runtime.confirmSession(domain, other);
    const ownDir = ports.open.mock.calls[0]![0];
    const rootReal = await (await import("node:fs/promises")).realpath(base);
    expect(nodePath.relative(rootReal, ownDir).split(nodePath.sep)).toEqual([
      expect.stringMatching(/^\.user-[a-f0-9]{64}$/), domain,
    ]);
    await mkdir(ownDir, {recursive:true});
    await runtime.sessionStatus(other, domain);
    expect(ports.open.mock.calls[1]![0]).toBe(ownDir);
    expect((await runtime.listSessions(other)).map(row => row.domain)).toEqual([domain]);
    expect(await runtime.removeSession(other, domain)).toEqual({removed:true});
    expect(ports.removeState).toHaveBeenCalledExactlyOnceWith(other, domain);
    expect(await exists(ownDir)).toBe(false);
    expect(await exists(nodePath.join(base, domain))).toBe(true);
  });

  it("替换为链接的用户子目录不能导入、探测或移除另一人的档案", async () => {
    const domain = "linked-owner.example.org", other = {...ctx, userId:"linked-owner"};
    const actual = nodePath.join(base, domain);
    await mkdir(actual);
    await runtime.loginSession(other, "https://" + domain);
    await runtime.cancelSession(domain, other);
    const privateDir = nodePath.dirname(ports.open.mock.calls[0]![0]);
    await symlink(base, privateDir, process.platform === "win32" ? "junction" : "dir");
    await expect(runtime.sessionStatus(other, domain)).rejects.toMatchObject({code:"BROWSER_PROFILE_PATH_INVALID"});
    expect(ports.open).toHaveBeenCalledOnce();
    expect(await runtime.removeSession(other, domain)).toEqual({removed:false});
    expect(ports.removeState).not.toHaveBeenCalled();
    expect(await exists(actual)).toBe(true);
  });

  it("原本机目录内的历史短链域名合并展示并随主域移除", async () => {
    for (const domain of ["v.douyin.com", "iesdouyin.com", "www.iesdouyin.com"]) {
      await mkdir(nodePath.join(base, domain));
    }
    const domains = (await runtime.listSessions(ctx)).map(site => site.domain);
    expect(domains.filter(domain => domain.includes("douyin.com"))).toEqual(["douyin.com"]);
    await runtime.sessionStatus(ctx, "douyin.com");
    expect(nodePath.basename(ports.open.mock.calls[0]![0])).toBe("v.douyin.com");
    expect(await runtime.removeSession(ctx, "v.douyin.com")).toEqual({removed:true});
    for (const domain of ["v.douyin.com", "iesdouyin.com", "www.iesdouyin.com"]) {
      expect(await exists(nodePath.join(base, domain))).toBe(false);
    }
  });

  it("没有回查和移除能力的子域目录不冒充主域，目录原样保留", async () => {
    const unknown = nodePath.join(base, "m.douyin.com");
    await mkdir(unknown);
    await writeFile(nodePath.join(unknown, "marker"), "fixture");
    expect((await runtime.listSessions(ctx)).map(site => site.domain)).not.toContain("douyin.com");
    expect(await runtime.removeSession(ctx, "douyin.com")).toEqual({removed:false});
    expect(await exists(nodePath.join(unknown, "marker"))).toBe(true);
    expect(ports.open).not.toHaveBeenCalled();
    expect(ports.saveStateVersioned).not.toHaveBeenCalled();
  });

  it("仅有 www.iesdouyin.com 旧目录时仍能导入，保存到主域一次后归档", async () => {
    const alias = "www.iesdouyin.com", domain = "douyin.com";
    const dir = nodePath.join(base, alias);
    await mkdir(dir);
    await writeFile(nodePath.join(dir, "marker"), "fixture");
    expect(await runtime.sessionStatus(ctx, domain)).toEqual({domain, loggedIn:true});
    expect(ports.saveStateVersioned).toHaveBeenCalledExactlyOnceWith(
      ctx, domain, JSON.stringify(await fakeContext().storageState()), null,
    );
    expect(await exists(dir)).toBe(false);
    expect(ports.open).toHaveBeenCalledTimes(2);
  });

  it("数据库只合并可回查的历史键，未知子域不能覆盖 www.iesdouyin.com 的登录时间", async () => {
    const updatedAt = "2026-01-01T00:00:00.000Z";
    ports.listDomains.mockResolvedValueOnce([
      {domain:"www.iesdouyin.com", updatedAt},
      {domain:"m.douyin.com", updatedAt:"2026-02-01T00:00:00.000Z"},
    ]);
    const rows = await runtime.listSessions(ctx);
    expect(rows.filter(site => site.domain.endsWith("douyin.com"))).toEqual([
      {domain:"douyin.com", lastLoginAt:updatedAt},
    ]);
    expect(ports.getState).not.toHaveBeenCalled();
  });

  it("大小写不同的旧目录仅在本机按规范键确实能管理时展示", async () => {
    const domain = "mixed-case.example.org";
    await mkdir(nodePath.join(base, domain.toUpperCase()));
    const listed = (await runtime.listSessions(ctx)).some(site => site.domain === domain);
    expect(listed).toBe((await runtime.removeSession(ctx, domain)).removed);
  });

  it("待确认窗口保持原 15 分钟自动回收期限，过期后不保存", async () => {
    const domain = "expired.example.org", opened = fakeContext();
    ports.open.mockResolvedValueOnce(opened);
    vi.useFakeTimers({toFake:["setTimeout","clearTimeout"]});
    try {
      const openedWindow = await runtime.loginSession(ctx, "https://" + domain);
      await vi.advanceTimersByTimeAsync(15 * 60_000 - 1);
      expect(opened.close).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await expect(runtime.confirmSession(domain,ctx,openedWindow.windowId)).rejects.toMatchObject({code:"WEB_LOGIN_WINDOW_STALE"});
      expect(await runtime.confirmSession(domain, ctx)).toEqual({domain, loggedIn:false});
      expect(opened.close).toHaveBeenCalledOnce();
      expect(ports.saveState).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });
});

describe("[T-1506] 关窗未确认", () => {
  const failed = () => new Error("browser close failed " + base);
  const closeFailure = /^网站登录窗口尚未关闭，请稍后重试。$/;
  const failOnce = () => vi.fn(async () => {}).mockRejectedValueOnce(failed());

  it("T-1506 窗口 B 关窗失败，旧窗口的到期回调和取消都不能替 B 补关", async () => {
    const domain = "retry-window.example.org", close = failOnce();
    ports.open.mockResolvedValueOnce(fakeContext()).mockResolvedValueOnce(fakeContext(close));
    const timers = vi.spyOn(globalThis,"setTimeout");
    try {
      const first = await runtime.loginSession(ctx,"https://" + domain);
      const expire = timers.mock.calls.find(([,delay]) => delay === 15 * 60_000)![0] as () => void;
      const second = await runtime.loginSession(ctx,"https://" + domain);
      await expect(runtime.confirmSession(domain,ctx,second.windowId)).rejects.toThrow(closeFailure);
      // 模拟 A 的过期回调已经进入事件队列，清除定时器不能阻止这一次调用。
      expire();
      const stale = await runtime.cancelSession(domain,ctx,first.windowId).catch(error=>error);
      expect(close).toHaveBeenCalledOnce();
      expect(stale).toMatchObject({code:"WEB_LOGIN_WINDOW_STALE"});
      // B 的重试只能收尾，不能回写、重演确认或把身份状态涂成未登录。
      await expect(runtime.confirmSession(domain,ctx,second.windowId)).rejects.toMatchObject({code:"WEB_LOGIN_WINDOW_STALE"});
      expect(close).toHaveBeenCalledTimes(2);
      expect(ports.saveState).not.toHaveBeenCalled();
    } finally {
      timers.mockRestore();
      await runtime.cancelSession(domain,ctx);
    }
  });

  it.each(["首次关窗","补关","读取登录态"])("%s未返回时，等待到期停止确认，迟到结果不写入或删除", async stage => {
    const domain = "stalled-" + ["首次关窗","补关","读取登录态"].indexOf(stage) + ".example.org";
    const dir = nodePath.join(base, domain);
    await mkdir(dir);
    const started = deferred(), held = deferred();
    const hang = async () => { started.resolve(); await held.promise; };
    const close = stage==="补关" ? failOnce().mockImplementationOnce(hang) :
      vi.fn(stage==="首次关窗" ? hang : async()=>{});
    const opened = fakeContext(close);
    if (stage==="读取登录态") opened.storageState = async () => {
      await hang();
      return fakeContext().storageState();
    };
    ports.open.mockResolvedValueOnce(opened);
    vi.useFakeTimers();
    try {
      await runtime.loginSession(ctx, "https://" + domain);
      if (stage==="补关") await expect(runtime.cancelSession(domain,ctx)).rejects.toThrow(closeFailure);
      let result:unknown = "等待中";
      const pending = runtime.confirmSession(domain,ctx).then(value=>{result=value},error=>{result=error});
      await started.promise;
      await vi.advanceTimersByTimeAsync(executionTimeoutMs()-1);
      expect(result).toBe("等待中");
      await vi.advanceTimersByTimeAsync(1);
      expect(result).toBeInstanceOf(Error);
      await pending;
      if (stage!=="读取登录态") {
        for (let i=0;i<3;i++) await expect(runtime.removeSession(ctx,domain)).rejects.toThrow(closeFailure);
      }
      expect(close).toHaveBeenCalledTimes(stage==="补关"?2:1);
      expect(ports.removeState).not.toHaveBeenCalled();
      expect(await exists(dir)).toBe(true);
      held.resolve();
      await vi.advanceTimersByTimeAsync(0);
      expect(ports.saveState).not.toHaveBeenCalled();
      expect(await runtime.confirmSession(domain,ctx)).toEqual({domain,loggedIn:false});
      expect((await runtime.removeSession(ctx,domain)).removed).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      held.resolve();
      vi.useRealTimers();
    }
  });

  it("同一窗口并发确认和取消共用关闭结果，只保存一次", async () => {
    const domain = "confirm-once.example.org";
    const opened = fakeContext();
    const saveState = vi.fn(async () => {});
    ports.open.mockResolvedValueOnce(opened);
    const handle = await openWebLoginWindow(
      {authDir:nodePath.join(base, domain), url:"https://" + domain, domain},
      {saveState},
    );
    const [first, second] = await Promise.all([handle.confirm(), handle.confirm(), handle.cancel()]);
    expect(first.loggedIn && second.loggedIn).toBe(true);
    expect(opened.close).toHaveBeenCalledOnce();
    expect(saveState).toHaveBeenCalledOnce();
  });

  it("并发移除和取消等待同一次补关，补关完成前不碰目录和数据库", async () => {
    const domain = "retry-once.example.org";
    const dir = nodePath.join(base, domain);
    await mkdir(dir);
    const started = deferred(), pending = deferred();
    const close = failOnce().mockImplementationOnce(async () => { started.resolve(); await pending.promise; });
    ports.open.mockResolvedValueOnce(fakeContext(close));
    await runtime.loginSession(ctx, "https://" + domain);
    await expect(runtime.cancelSession(domain, ctx)).rejects.toThrow(closeFailure);
    const remove = runtime.removeSession(ctx, domain);
    const cancel = runtime.cancelSession(domain, ctx);
    await started.promise;
    try {
      expect(ports.removeState).not.toHaveBeenCalled();
      expect(await exists(dir)).toBe(true);
    } finally { pending.resolve(); }
    expect(await remove).toEqual({removed:true});
    expect((await cancel).cancelled).toBe(true);
    expect(close).toHaveBeenCalledTimes(2);
    expect(ports.removeState).toHaveBeenCalledOnce();
    expect(await exists(dir)).toBe(false);
  });

  it("移除失败不动档案，同一用户同一站点下一次操作只补关一次", async () => {
    const domain = "close-pending.example.org";
    const dir = nodePath.join(base, domain);
    await mkdir(dir);
    const close = failOnce().mockRejectedValueOnce(failed());
    ports.open.mockResolvedValueOnce(fakeContext(close));
    await runtime.loginSession(ctx, "https://" + domain);
    await expect(runtime.removeSession(ctx, domain)).rejects.toThrow(/^移除网站登录失败，请稍后重试。$/);
    expect(await exists(dir)).toBe(true);
    expect(ports.removeState).not.toHaveBeenCalled();
    // 两个独立的探针都明确有数据库记录，仍应各自启动，不受待补关窗口影响。
    ports.getState.mockResolvedValue(JSON.stringify(await fakeContext().storageState()));
    await runtime.sessionStatus({...ctx, userId:"another-owner"}, domain);
    await runtime.sessionStatus(ctx, "different.example.org");
    expect(close).toHaveBeenCalledOnce();
    await expect(runtime.sessionStatus(ctx, domain)).rejects.toThrow(closeFailure);
    expect(close).toHaveBeenCalledTimes(2);
    expect(ports.open).toHaveBeenCalledTimes(3);
    await expect(runtime.removeSession(ctx, domain)).resolves.toEqual({removed:true});
    expect(await exists(dir)).toBe(false);
    expect(ports.removeState).toHaveBeenCalledOnce();
    expect((await runtime.confirmSession(domain, ctx)).loggedIn).toBe(false);
    expect(close).toHaveBeenCalledTimes(3);
  });

  it.each(["确认", "取消", "重登"])("%s失败不得保存或另开窗口，重试不重放旧操作", async action => {
    const domain = "reopen.example.org";
    const close = failOnce();
    ports.open.mockResolvedValueOnce(fakeContext(close));
    await runtime.loginSession(ctx, "https://" + domain);
    const attempt = action === "确认" ? runtime.confirmSession(domain, ctx)
      : action === "取消" ? runtime.cancelSession(domain, ctx) : runtime.loginSession(ctx, "https://" + domain);
    await expect(attempt).rejects.toThrow(closeFailure);
    expect(ports.saveState).not.toHaveBeenCalled();
    expect(ports.open).toHaveBeenCalledOnce();
    await runtime.loginSession(ctx, "https://" + domain);
    expect(ports.open).toHaveBeenCalledTimes(2);
    expect(close).toHaveBeenCalledTimes(2);
    await expect(runtime.confirmSession(domain, ctx)).resolves.toEqual({domain, loggedIn:true});
    expect(ports.saveState).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledTimes(2);
  });

  it.each(["状态检查", "旧档案迁移"])("%s失败后不归档，主域移除先确认历史别名已关闭", async action => {
    const dir = nodePath.join(base, action === "旧档案迁移" ? "iesdouyin.com" : "v.douyin.com");
    await mkdir(dir);
    if (action === "旧档案迁移") await writeFile(nodePath.join(dir, "marker"), "fixture");
    const close = failOnce();
    ports.open.mockResolvedValueOnce(fakeContext(close));
    try {
      await expect(runtime.sessionStatus(ctx, "v.douyin.com")).rejects.toThrow(closeFailure);
      expect(await exists(dir)).toBe(true);
      expect(ports.saveStateVersioned).not.toHaveBeenCalled();
      expect(ports.open).toHaveBeenCalledOnce();
    } finally {
      await runtime.removeSession(ctx, "douyin.com");
    }
    expect(close).toHaveBeenCalledTimes(2);
    expect(await exists(dir)).toBe(false);
  });

  it("超时只收尾一次，过期的登录不会因补关成功恢复为已确认", async () => {
    const domain = "timeout-close.example.org";
    const close = failOnce();
    ports.open.mockResolvedValueOnce(fakeContext(close));
    vi.useFakeTimers({toFake:["setTimeout","clearTimeout"]});
    try {
      await runtime.loginSession(ctx, "https://" + domain);
      await vi.advanceTimersByTimeAsync(30 * 60_000);
      expect(close).toHaveBeenCalledOnce();
      expect(await runtime.confirmSession(domain, ctx)).toEqual({domain, loggedIn:false});
      expect(close).toHaveBeenCalledTimes(2);
      expect(ports.saveState).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it("开页出错仍收尾，首次关窗失败保留原业务错误与后续清理能力", async () => {
    const domain = "page-failed.example.org";
    const close = failOnce();
    ports.open.mockResolvedValueOnce({...fakeContext(close), pages: () => [],
      newPage: async () => { throw new Error("登录页打开失败"); }});
    await expect(runtime.loginSession(ctx, "https://" + domain)).rejects.toThrow(/^登录页打开失败$/);
    expect(close).toHaveBeenCalledOnce();
    await runtime.removeSession(ctx, domain);
    expect(close).toHaveBeenCalledTimes(2);
  });
});

describe("removeSession —— 路径穿越攻击一律拒删(防御①②,解析+删除两处)", () => {
  const attacks = [
    "../..", //          经典上跳(PoC:从 .auth/web 回到 <appData>)
    "../../..",
    "..", //             单级上跳
    "..\\..\\", //       Windows 风格
    "....//", //         过滤器绕过尝试
    "%2e%2e%2f", //      编码 ../
    "/", //              根
    "/etc", //           绝对路径
    "c:", //             盘符
    "a/../../b", //      夹带上跳
  ];

  for (const a of attacks) {
    it(`拒删并不触碰文件系统: ${JSON.stringify(a)}`, async () => {
      const res = await runtime.removeSession(ctx, a);
      expect(res).toEqual({ removed: false });
      // 库外哨兵完好 = 未发生任何越界删除。
      expect(await exists(nodePath.join(victim, "master-key.txt"))).toBe(true);
      expect(await exists(nodePath.join(root, "app-data-sentinel.txt"))).toBe(true);
      expect(await exists(base)).toBe(true);
    });
  }
});

describe("removeSession —— symlink 逃逸拒删(防御③,realpath 复查)", () => {
  it(".auth/web/<domain> 是指向库外目录的软链 → 拒删,受害目录完好", async () => {
    // evil.com 通过白名单(合法 hostname)、containment 也过(base/evil.com 在库内),
    // 但真实路径指向库外 victim —— 只有 realpath 复查能挡住。
    // Windows 用目录联接走真实 reparse point，普通用户不需要创建符号链接的特权。
    await symlink(victim, nodePath.join(base, "evil.com"), process.platform === "win32" ? "junction" : "dir");
    const res = await runtime.removeSession(ctx, "evil.com");
    expect(res).toEqual({ removed: false });
    expect(await exists(nodePath.join(victim, "master-key.txt"))).toBe(true);
    // 软链本体也未被动(保守:整个操作拒绝,不做部分清理)。
    expect(await exists(nodePath.join(base, "evil.com"))).toBe(true);
  });
});

describe("[T-1506] 迟到的启动仍然占用登录目录", () => {
  const fakeGuard = {listProfileProcesses: async () => [], removeFile: async () => {}};

  it("登录超时后拒绝移除，迟到窗口关窗失败只在下次显式操作时补关", async () => {
    const domain = "late-window.example.org";
    const dir = nodePath.join(base, domain);
    await mkdir(dir);
    const launched = deferred(), ready = deferred(), closing = deferred();
    const close = vi.fn(async () => {}).mockImplementationOnce(async () => {
      closing.resolve();
      throw new Error("close refused");
    });
    ports.open.mockImplementationOnce(authDir => guardedLaunch(authDir, async () => {
      launched.resolve();
      await ready.promise;
      return fakeContext(close);
    }, {}, fakeGuard));
    vi.useFakeTimers();
    try {
      const login = runtime.loginSession(ctx, "https://" + domain);
      const failure = expect(login).rejects.toThrow("启动超时");
      await launched.promise;
      await vi.advanceTimersByTimeAsync(DEFAULT_LAUNCH_TIMEOUT_MS + 1);
      await failure;
      await expect(runtime.removeSession(ctx, domain)).rejects.toThrow("移除网站登录失败");
      expect(ports.removeState).not.toHaveBeenCalled();
      expect(await exists(dir)).toBe(true);
      ready.resolve();
      await closing.promise;
      await vi.advanceTimersByTimeAsync(0);
      expect(close).toHaveBeenCalledOnce();
      await expect(runtime.removeSession(ctx, domain)).resolves.toEqual({removed:true});
      expect(close).toHaveBeenCalledTimes(2);
      expect(ports.removeState).toHaveBeenCalledOnce();
      expect(await exists(dir)).toBe(false);
    } finally {
      ready.resolve();
      vi.useRealTimers();
    }
  });

  it("旧域仍被正常页面使用时不替它关窗，也不部分删除主域", async () => {
    const main = nodePath.join(base, "douyin.com"), alias = nodePath.join(base, "v.douyin.com");
    for (const dir of [main,alias]) await mkdir(dir, {recursive:true});
    const close = vi.fn(async () => {});
    // 与生产 profiles() 使用同一个实际目录键，兼容 macOS 临时目录的 /var 别名。
    const borrowed = await guardedLaunch(await realpath(alias), async () => ({close}), {}, fakeGuard);
    try {
      await expect(runtime.removeSession(ctx,"douyin.com")).rejects.toThrow("移除网站登录失败");
      expect(ports.removeState).not.toHaveBeenCalled();
      expect(close).not.toHaveBeenCalled();
      expect(await Promise.all([exists(main),exists(alias)])).toEqual([true,true]);
    } finally {
      await borrowed.close();
    }
    await expect(runtime.removeSession(ctx,"douyin.com")).resolves.toEqual({removed:true});
  });
});

describe("removeSession —— 正向路径不误伤", () => {
  it("合法 hostname + 目录存在 → 真删除,removed:true", async () => {
    const dir = nodePath.join(base, "chatgpt.com");
    await mkdir(dir, { recursive: true });
    await writeFile(nodePath.join(dir, "state.json"), "{}");
    const res = await runtime.removeSession(ctx, "chatgpt.com");
    expect(res).toEqual({ removed: true });
    expect(await exists(dir)).toBe(false);
    // 只删该域,库外哨兵完好。
    expect(await exists(nodePath.join(root, "app-data-sentinel.txt"))).toBe(true);
  });

  it("合法 hostname 但从未登录过(目录不存在)→ 诚实 removed:false", async () => {
    const res = await runtime.removeSession(ctx, "never-logged-in.example.org");
    expect(res).toEqual({ removed: false });
  });

  it("www. 前缀归一后删除(www.zhihu.com → zhihu.com)", async () => {
    const dir = nodePath.join(base, "zhihu.com");
    await mkdir(dir, { recursive: true });
    const res = await runtime.removeSession(ctx, "www.zhihu.com");
    expect(res).toEqual({ removed: true });
    expect(await exists(dir)).toBe(false);
  });
});

describe("sessionStatus —— 解析处同样设防(webAuthDirFor 白名单硬拒,不起浏览器不碰 FS)", () => {
  for (const a of ["../..", "%2e%2e%2f", "/etc/passwd", "..\\..\\"]) {
    it(`拒绝: ${JSON.stringify(a)}(抛 WebDomainError)`, async () => {
      await expect(runtime.sessionStatus(ctx, a)).rejects.toMatchObject({
        code: "WebDomainError",
      });
    });
  }
});

describe("listSessions —— 磁盘遗留的不合规目录名跳过(读操作宽容)", () => {
  it("只列合法 hostname 目录,不合规名不炸列表", async () => {
    await mkdir(nodePath.join(base, "example.org"), { recursive: true });
    await mkdir(nodePath.join(base, "bad..name"), { recursive: true }); // 不合规(含 ..)
    await mkdir(nodePath.join(base, "legacy.123")); // 通过字符检查，但无法作为 URL 主机名解析。
    const out = await runtime.listSessions(ctx);
    const domains = out.map((s) => s.domain);
    expect(domains).toContain("example.org");
    expect(domains).not.toContain("bad..name");
    expect(domains).not.toContain("legacy.123");
  });
});

// [T-378] 惰性迁移归档目录(`.migrated-` 后缀)曾被当域名列出 → 设置页探针又触发
// 「迁移→归档」→ `x.migrated-a.migrated-b` 增殖 + DB 脏行。列表必须过滤,探针必须短路。
describe("[T-378] 归档目录不当域名(增殖回归)", () => {
  it("listSessions 不列 .migrated-* 归档目录(一层/嵌套都不列)", async () => {
    await mkdir(nodePath.join(base, "bing.com"), { recursive: true });
    await mkdir(nodePath.join(base, "bing.com.migrated-1784300846731"), {
      recursive: true,
    });
    const out = await runtime.listSessions(ctx);
    const domains = out.map((s) => s.domain);
    expect(domains).toContain("bing.com");
    expect(domains.some((d) => d.includes(".migrated-"))).toBe(false);
  });

  it("listSessions best-effort 清理**嵌套**归档目录(归档的归档无价值);一层归档保留", async () => {
    const one = nodePath.join(base, "sogou.com.migrated-1784300846731");
    const nested = nodePath.join(
      base,
      "sogou.com.migrated-1784300846731.migrated-1784300961712",
    );
    await mkdir(one, { recursive: true });
    await mkdir(nested, { recursive: true });
    await writeFile(nodePath.join(nested, "junk.txt"), "x");
    await runtime.listSessions(ctx);
    // rm 是 fire-and-forget(void …catch),给一拍事件循环落地。
    await new Promise((r) => setTimeout(r, 100));
    expect(await exists(nested)).toBe(false); // 嵌套归档已删
    expect(await exists(one)).toBe(true); // 一层归档保留(可能还有未迁移登录态)
  });

  it("sessionStatus 对归档名直接返未登录(不起浏览器、不触发迁移、不产新归档)", async () => {
    const archivedDir = nodePath.join(base, "qq.com.migrated-1784300846731");
    await mkdir(archivedDir, { recursive: true });
    await writeFile(nodePath.join(archivedDir, "Cookies"), "x"); // 有「登录痕迹」也不迁
    const res = await runtime.sessionStatus(ctx, "qq.com.migrated-1784300846731");
    expect(res).toEqual({
      domain: "qq.com.migrated-1784300846731",
      loggedIn: false,
    });
    // 目录原样:没有被再归档成 x.migrated-a.migrated-b。
    expect(await exists(archivedDir)).toBe(true);
  });
});
