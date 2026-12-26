
// [T-370b] 持久 profile 池(SPEC 2026-07-17 browser-session-pool §2.3/§2.4/§3.2)——
// web 域读取用的 Chromium persistent profile 池(`.auth/pool/p1..pN`,N 默认 5,env
// CREATOROS_BROWSER_POOL_SIZE 可配)。成员无域绑定,checkout(domain) 时从 DB(browser_sessions
// 加密单一真值,T-370a)解密注入该域 storageState,return 时回写 DB → clearCookies → 归还。
//
// 跨域隔离双保险(gate F-1 HIGH):
//   · **域亲和 sticky(主)**:可用成员优先同用户同域 → 其次从未用过的成员 → 最后征用他域成员。
//     关闭未确认或有其他租约时优先使用其余空位，原目录仍受守卫保护。
//   · **目录级存储擦除(征用时)**:征用他域成员前删其 profile 内站点存储子目录
//     (Local Storage / IndexedDB / Session Storage / Service Worker / Cache* —— persistent
//     profile 的 localStorage/JWT 会泄给下一个域;另删 Cookies*/Network,防「上次进程死没
//     return、clearCookies 没跑」的残留 cookie 脏注入)。playwright persistent profile 实际
//     布局可能有/无 `Default/` 层 → 运行时两种布局都探测都删。**擦除失败 → 拒用该成员换
//     下一个**(诚实,绝不带脏注入)。
//
// 并发:成员选中即标 busy(同步预留,单线程事件循环下无 TOCTOU),全 busy → FIFO 排队;
// release 归还后唤醒队首。启动一律走调用方注入的 launch(persistence-client 绑 T-369
// chromium-guard 的 guardedLaunch，启动前可跳过被占用的成员)。
//
// 红线(SPEC §2.1):抖音不进池 —— 本池只服务 web 域(web-reader 等);douyin-cdp 的
// `.auth/douyin/<accountId>` per-account persistent profile 零改动。
//
// deps 全注入(fake launch/fs/session 端口)可单测,不起真浏览器、不碰真文件系统。

import { completionWaitMs, executionTimeoutMs, remainingDeadlineMs } from "@creatoros/contract/timeout-policy";
import { DEFAULT_LAUNCH_TIMEOUT_MS, type GuardedLaunchOptions } from "./chromium-guard";
import { waitForBrowserStep } from "./browser-wait";
import { injectStorageState, storageStateHasData, type StorageStateLike } from "./web-session";

/** 池成员 context 的最小能力(真 BrowserContext 结构上满足;fake 只实现用到的)。 */
export interface PoolCapableContext {
  close(): Promise<void>;
  clearCookies?(): Promise<void>;
  storageState?(): Promise<unknown>;
  addCookies?(cookies: unknown[]): Promise<void>;
  addInitScript?(script: string): Promise<void>;
}

/** 登录态 DB 端口(per-checkout 绑 ctx:persistence-client 传 browserSessionsService 闭包)。 */
export interface PoolSessionPorts {
  getState: (domain: string) => Promise<string | null>;
  saveState: (domain: string, stateJson: string) => Promise<void>;
}

type SessionSnapshot = {stateJson: string | null; revision: string | null};
/** 登录库按本机用户和网站域名归属，不能用创作账号或账号组替代。 */
export interface VersionedPoolSessionPorts {
  userId: string;
  getStateVersioned(domain: string): Promise<SessionSnapshot>;
  saveStateVersioned(domain: string, json: string, expected: string | null): Promise<{saved:boolean; revision:string|null}>;
}
type PoolSession = PoolSessionPorts | VersionedPoolSessionPorts;

/** 只检查实际注入的字段，保留不同浏览器版本附带的其他字段。 */
function validStorageState(state: unknown): boolean {
  if (!state || typeof state !== "object") return false;
  const { cookies, origins } = state as StorageStateLike;
  const pairs = (items: unknown) => items === undefined || (Array.isArray(items) &&
    items.every(item => typeof item?.name === "string" && typeof item?.value === "string"));
  return pairs(cookies) && (origins === undefined || (Array.isArray(origins) &&
    origins.every(origin => typeof origin?.origin === "string" && pairs(origin.localStorage)))) &&
    storageStateHasData(state);
}

/** null 表示未能核实登录状态。与库中确实没有该域记录不同，此时严禁回写。 */
async function readVerified(session: VersionedPoolSessionPorts, domain: string): Promise<SessionSnapshot | null> {
  try {
    const value = await session.getStateVersioned(domain);
    if (value.revision === null) return value.stateJson === null ? value : null;
    if (!value.revision || !value.stateJson || !validStorageState(JSON.parse(value.stateJson))) return null;
    return value;
  } catch {
    return null;
  }
}

export interface PoolHandle<C extends PoolCapableContext = PoolCapableContext> {
  readonly context: C;
  readonly domain: string;
  readonly memberDir: string;
  /** 归还:storageState 回写 DB → clearCookies → close → 标 idle + 唤醒队首。幂等。 */
  release(): Promise<void>;
}

export interface BrowserPoolDeps<C extends PoolCapableContext = PoolCapableContext> {
  /** 池根目录(成员 = `<poolDir>/p1..pN`)。 */
  poolDir: string;
  /** 池上限(缺省读 env CREATOROS_BROWSER_POOL_SIZE,再缺省 5)。 */
  size?: number;
  /** 启动一个成员 persistent context(调用方绑 guardedLaunch + launchPersistentContext)。 */
  launch: (memberDir: string) => Promise<C>;
  /** 持久目录必须在启动守卫取得独占权后，才可擦除并启动。 */
  guardLaunch?: (memberDir: string, start: (canonicalDir?: string) => Promise<C>,
    options: PoolAcquireOptions & Pick<GuardedLaunchOptions, "skipOccupied">) => Promise<C>;
  /** 征用擦除(缺省真 fs wipeProfileStorage;单测注 fake)。失败抛错 = 拒用该成员。 */
  wipeMemberStorage?: (memberDir: string) => Promise<void>;
}

export interface PoolAcquireOptions {
  signal?: AbortSignal;
  deadlineAt?: number;
}

/** 把原截止时间传入守卫等待和启动，不能按一次新任务重置时间。 */
async function withAcquireDeadline<T>(options: PoolAcquireOptions, run: (signal?: AbortSignal) => Promise<T>): Promise<T> {
  const remaining = remainingDeadlineMs(options.deadlineAt ?? null);
  if (remaining === undefined || remaining > 2_147_483_647) return run(options.signal);
  if (!remaining) throw new Error("浏览器等待已超时");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("浏览器等待已超时")), remaining);
  try {
    return await run(options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

export interface BrowserPool<C extends PoolCapableContext = PoolCapableContext> {
  /** 取一个注入好该域登录态的成员 context。全 busy → FIFO 排队等归还。 */
  checkout(domain: string, session: PoolSession, options?: PoolAcquireOptions): Promise<PoolHandle<C>>;
  /** 可观测:池大小/忙碌数/排队数(诊断用)。 */
  stats(): { size: number; busy: number; queued: number };
}

export const DEFAULT_POOL_SIZE = 5;

// 可能先排队维护并补关旧窗口，再排队启动、迁移读取和关窗。原截止时间优先。
const initialReadBudget = completionWaitMs([
  DEFAULT_LAUNCH_TIMEOUT_MS, executionTimeoutMs(),
  DEFAULT_LAUNCH_TIMEOUT_MS, DEFAULT_LAUNCH_TIMEOUT_MS, executionTimeoutMs(), executionTimeoutMs(),
]);

/** 解析池上限(env 非法/缺失 → 默认 5;下限 1)。导出供单测。 */
export function resolvePoolSize(raw: string | undefined, fallback = DEFAULT_POOL_SIZE): number {
  const n = Number.parseInt((raw ?? "").trim(), 10);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return n;
}

// ── 征用擦除(真 fs 实现;导出供单测直验两种布局)────────────────────────────────
// 站点存储子目录(泄漏面):localStorage/JWT 类登录态住这里,clearCookies 清不掉。
const STORAGE_DIR_NAMES = new Set([
  "Local Storage",
  "IndexedDB",
  "Session Storage",
  "Service Worker",
]);
// 附加防线:残留 cookie(进程死没 return、clearCookies 没跑)+ 新 Chrome 的 Network/Cookies。
const COOKIE_ENTRY_PREFIXES = ["Cookies", "Network"];

function isWipeTarget(name: string): boolean {
  if (STORAGE_DIR_NAMES.has(name)) return true;
  if (/cache/i.test(name)) return true; // Cache / Code Cache / GPUCache / ShaderCache…
  return COOKIE_ENTRY_PREFIXES.some((p) => name === p || name.startsWith(`${p}`));
}

/**
 * 目录级存储擦除:对 profile 根 + `Default/` 两种布局都探测,删站点存储/缓存/cookie 条目。
 * 任一删除失败 → 抛错(调用方拒用该成员)。profile 目录不存在(从未用过)→ no-op。
 */
export async function wipeProfileStorage(memberDir: string): Promise<void> {
  const { lstat, readdir, rm } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const roots = [memberDir, join(memberDir, "Default")];
  for (const root of roots) {
    let entries: string[];
    try {
      // 拒绝跟随被替换的成员目录或 Default 链接到其他档案。
      if (!(await lstat(root)).isDirectory()) throw new Error("浏览器池目录不是独立目录");
      entries = await readdir(root);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error; // 目录不可读时无法确认已隔离，交给池换用其他成员。
    }
    for (const name of entries) {
      if (!isWipeTarget(name)) continue;
      // 不 force-吞错:删不掉(权限/占用)必须抛 —— 拒用该成员,绝不带脏注入。
      await rm(join(root, name), { recursive: true, force: true });
    }
  }
}

interface Member {
  id: string;
  dir: string;
  busy: boolean;
  lastDomain: string | null;
  lastDir?: string;
  binding?: {userId: string; revision: string};
  retryClose?: {run: () => Promise<void>; attempted: boolean};
  isOccupied?: () => boolean;
  cleanupTimedOut?: boolean;
  needsWipe?: boolean;
}

interface Waiter {
  excluded: Set<string>;
  forceClean: boolean;
  options: PoolAcquireOptions;
  cleanup: () => void;
  domain: string;
  session: PoolSession;
  resolve: (h: PoolHandle) => void;
  reject: (err: unknown) => void;
}

export function createBrowserPool<C extends PoolCapableContext>(
  deps: BrowserPoolDeps<C>,
): BrowserPool<C> {
  const size = deps.size ?? resolvePoolSize(process.env.CREATOROS_BROWSER_POOL_SIZE);
  const wipe = deps.wipeMemberStorage ?? wipeProfileStorage;
  const members: Member[] = Array.from({ length: size }, (_, i) => ({
    id: `p${i + 1}`,
    dir: `${deps.poolDir}/p${i + 1}`,
    busy: false,
    lastDomain: null,
  }));
  const waiters: Waiter[] = [];

  // 保留正常同域亲和。待清理的成员不能让可用的新空位跟着等待。
  const ready = (m: Member) => !m.retryClose && !m.isOccupied?.();
  const pickIdle = (domain: string, userId: string | undefined, excluded: Set<string>): Member | null => {
    const candidates = members.filter((m) => !m.busy && !excluded.has(m.id));
    const available = candidates.filter(ready);
    const idle = available.length ? available : candidates;
    return (
      idle.find((m) => m.lastDomain === domain && m.binding?.userId === userId && !m.needsWipe && !m.retryClose) ??
      idle.find((m) => m.lastDomain === null) ??
      idle.find((m) => m.lastDomain === domain) ??
      idle[0] ??
      null
    );
  };

  const wakeNext = (): void => {
    // 每次申请只尝试每个成员一次。排队者可能已经拒用刚刚归还的成员。
    const index = waiters.findIndex(w => members.some(m => !m.busy && !w.excluded.has(m.id)));
    if (index < 0) return;
    const w = waiters.splice(index, 1)[0]!;
    w.cleanup();
    acquire(w.domain, w.session, w.options, w.excluded, w.forceClean).then(w.resolve, (error) => {
      w.reject(error);
      // 队首可能在 timer 执行前已过期，尚未取得成员便失败；不能让后续队列失去唤醒。
      wakeNext();
    });
  };

  const profileBusy = () => Object.assign(new Error("浏览器档案尚未完成关闭，请稍后重试"), {code:"BROWSER_PROFILE_BUSY"});
  const stalled = (options: PoolAcquireOptions, excluded: Set<string>) =>
    options.deadlineAt === undefined &&
    members.every(m => excluded.has(m.id) || m.cleanupTimedOut);

  // 停止等待不能释放物理占用。全部候选确实清理超时时，结束没有截止时间的排队请求。
  const observeCleanup = <T>(member: Member, work: Promise<T>, options: PoolAcquireOptions, onStalled?: () => void): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const {signal, deadlineAt} = options;
      const budget = executionTimeoutMs();
      const remaining = remainingDeadlineMs(deadlineAt ?? null) ?? budget;
      const onAbort = () => reject(signal?.reason);
      const markStalled = () => {
        member.cleanupTimedOut = true;
        onStalled?.();
        for (let i = waiters.length - 1; i >= 0; i--) {
          const waiter = waiters[i]!;
          if (!stalled(waiter.options, waiter.excluded)) continue;
          waiters.splice(i, 1);
          waiter.cleanup();
          waiter.reject(profileBusy());
        }
      };
      let timer: ReturnType<typeof setTimeout>;
      const timeout = () => {
        signal?.removeEventListener("abort", onAbort);
        reject(new Error("浏览器等待已超时"));
        // 调用方原截止时间可能只剩几毫秒，不能据此提前拒绝其他请求。
        if (remaining < budget) timer = setTimeout(markStalled, budget - remaining);
        else markStalled();
      };
      const clear = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      };
      // 取消仅结束观察。真实清理继续，若一直不返回仍须通知无截止时间的排队者。
      work.then(value => { clear(); resolve(value); }, error => { clear(); reject(error); });
      if (signal?.aborted) onAbort();
      else signal?.addEventListener("abort", onAbort, {once:true});
      if (remaining === 0) timeout();
      else timer = setTimeout(timeout, remaining);
    });

  const releaseMember = async (member: Member, ctx?: C, saving?: Promise<unknown>): Promise<void> => {
    if (ctx) {
      try {
        await ctx.close();
      } catch {
        // 不能确认物理退出，保留关闭能力。下一位只能先重试关闭，禁止直接擦除或复用。
        member.retryClose = {run: () => ctx.close(), attempted:false};
        console.warn(`[browser-pool] 成员 ${member.id} 关闭未确认，暂时隔离`);
      }
    }
    // 关窗不必等待数据库，但已经送出的写入必须先得到结果，之后才允许再借用。
    if (saving) await saving.catch(() => {});
    delete member.cleanupTimedOut;
    member.busy = false;
    wakeNext();
  };

  const retryClosing = async (member: Member): Promise<boolean> => {
    const retry = member.retryClose!;
    retry.attempted = true;
    try {
      await retry.run();
      delete member.retryClose;
      return true;
    } catch {
      return false;
    }
  };

  // 新请求已在别的空位成功。只帮助一个刚失败的旧成员一次，避免长期滞留或无限重试。
  const helpOneClose = () => {
    const other = members.find(m => !m.busy && m.retryClose && !m.retryClose.attempted);
    if (!other) return;
    other.busy = true;
    const work = retryClosing(other).then(() => releaseMember(other));
    void observeCleanup(other, work, {}).catch(() => {});
  };

  const makeHandle = (
    member: Member,
    ctx: C,
    domain: string,
    session: PoolSession,
    expectedRevision: string | null | undefined,
    options: PoolAcquireOptions,
  ): PoolHandle<C> => {
    let releasing: Promise<void> | undefined;
    let closing: Promise<void> | undefined;
    let saving: Promise<unknown> | undefined;
    const closeOnce = () => closing ??= releaseMember(member, ctx, saving);
    const prepare = async () => {
      const versioned = "getStateVersioned" in session;
      if (versioned) member.needsWipe = true;
      if ((!versioned || expectedRevision !== undefined) && ctx.storageState) {
        const state = await ctx.storageState().catch(() => null);
        if (closing) return;
        if (versioned ? validStorageState(state) : storageStateHasData(state)) {
          try {
            const json = JSON.stringify(state);
            if (versioned && expectedRevision !== undefined) {
              const write = session.saveStateVersioned(domain, json, expectedRevision);
              saving = write;
              const result = await write;
              // 被关闭的旧上下文、写入冲突均不得把回执版本标到其他借用者的目录上。
              if (!closing && result.saved && result.revision) {
                member.binding = {userId:session.userId, revision:result.revision};
                member.needsWipe = false;
              }
            } else if (!versioned) {
              saving = session.saveState(domain, json);
              await saving;
            }
          } catch {
            console.warn(`[browser-pool] ${domain} 登录态回写 DB 失败(本次更新未保存)`);
          } finally {
            saving = undefined;
          }
        }
      }
      if (closing) return;
      try {
        if (ctx.clearCookies) await ctx.clearCookies();
        else if (versioned) member.needsWipe = true;
      } catch {
        if (!closing) member.needsWipe = true;
      }
    };
    const stopStalled = () => {
      if (closing) return;
      // 读状态、清 Cookie 卡住时也要关窗。迟到回执不能再写库或修改这个成员。
      member.needsWipe = true;
      void closeOnce();
    };
    return {
      context: ctx, domain, memberDir: member.dir,
      release: () => releasing ??= observeCleanup(member, prepare().finally(closeOnce), options, stopStalled),
    };
  };

  const acquire = async (
    domain: string,
    session: PoolSession,
    options: PoolAcquireOptions = {},
    excluded = new Set<string>(),
    forceClean = false,
  ): Promise<PoolHandle<C>> => {
    const check = () => {
      options.signal?.throwIfAborted();
      if (options.deadlineAt !== undefined && Date.now() >= options.deadlineAt) throw new Error("浏览器等待已超时");
    };
    const versioned = "getStateVersioned" in session;
    if (versioned && !session.userId) throw new Error("浏览器登录态缺少用户归属");
    const yielded = new Set<string>();
    for (;;) {
      check();
      const member = pickIdle(domain, versioned ? session.userId : undefined, excluded);
      if (!member) {
        if (members.some((m) => m.busy && !excluded.has(m.id))) {
          if (stalled(options, excluded)) throw profileBusy();
          // 全 busy(或余下的都被拒用)→ FIFO 排队,等归还唤醒。
          return new Promise<PoolHandle<C>>((resolve, reject) => {
            let timer: ReturnType<typeof setTimeout> | undefined;
            const waiter: Waiter = {
              domain, session, options, excluded, forceClean,
              resolve: resolve as (h: PoolHandle) => void, reject,
              cleanup: () => { options.signal?.removeEventListener("abort", cancel); if (timer) clearTimeout(timer); },
            };
            const cancel = () => {
              const index = waiters.indexOf(waiter);
              if (index < 0) return;
              waiters.splice(index, 1);
              waiter.cleanup();
              reject(options.signal?.reason ?? new Error("浏览器等待已超时"));
            };
            waiters.push(waiter);
            options.signal?.addEventListener("abort", cancel, {once: true});
            if (options.deadlineAt !== undefined) timer = setTimeout(cancel, Math.max(0, options.deadlineAt - Date.now()));
            if (options.signal?.aborted) cancel();
          });
        }
        if (members.some(m => m.retryClose)) {
          throw profileBusy();
        }
        throw new Error(
          "浏览器池没有可用成员:征用他域成员时存储擦除失败,拒绝带残留数据启动。请重启应用后再试。",
        );
      }
      member.busy = true; // 同步预留(先占后做异步事,防并发重复选中)
      if (member.retryClose) {
        const retry = retryClosing(member);
        let closed: boolean;
        try {
          closed = await observeCleanup(member, retry, options);
        } catch (error) {
          // 交还原补关操作负责唤醒后继，不能在取消时提前放行。
          void retry.then(() => releaseMember(member));
          throw error;
        }
        if (!closed) {
          excluded.add(member.id);
          await releaseMember(member);
          continue;
        }
        try {
          check();
        } catch (error) {
          await releaseMember(member);
          throw error;
        }
      }
      let ctx: C | undefined;
      let returning = false;
      let wipeFailed = false;
      let skipped = false;
      let entered = false;
      try {
        check();
        // 进程重启后 p1 等目录可能仍有上一次的本地存储。只有同一用户、域和
        // 已确认回写的版本能沿用目录。读不到可信记录时只允许干净匿名读取。
        const binding = member.binding;
        const prior = versioned ? await waitForBrowserStep(
          () => readVerified(session, domain), options, initialReadBudget,
        ) : undefined;
        check();
        let reuse = versioned && !forceClean && !member.needsWipe && member.lastDomain === domain &&
          binding?.userId === session.userId && !!prior?.revision && prior.revision === binding.revision;
        if (versioned) member.needsWipe = true;
        const start = async (canonicalDir = member.dir) => {
          entered = true;
          delete member.isOccupied;
          check();
          reuse &&= member.lastDir === canonicalDir;
          const mustWipe = versioned ? !reuse :
            member.needsWipe || binding !== undefined || (member.lastDomain !== null && member.lastDomain !== domain);
          if (mustWipe) {
            try { await wipe(canonicalDir); }
            catch (err) { wipeFailed = true; throw err; }
            check();
          }
          member.lastDir = canonicalDir;
          return deps.launch(canonicalDir);
        };
        const guard = deps.guardLaunch;
        ctx = await (guard ? withAcquireDeadline(options, signal => guard(member.dir, start, {
          ...options,
          signal,
          skipOccupied(isOccupied) {
            if (entered || signal?.aborted || yielded.has(member.id)) return false;
            member.isOccupied = isOccupied;
            skipped = members.some(m => !m.busy && !excluded.has(m.id) && ready(m));
            return skipped;
          },
        })) : start());
        delete member.binding;
        member.lastDomain = domain; // 注入中途取消也要按已接触此域处理。
        check();
        const snapshot = versioned && prior !== null
          ? await waitForBrowserStep(() => readVerified(session, domain), options) : null;
        if (reuse && snapshot?.revision !== prior?.revision) {
          // 在排队/启动期间已切换或移除登录。旧档案绝不交付，仅允许一次全新启动。
          forceClean = true;
          returning = true;
          await observeCleanup(member, releaseMember(member,ctx), options);
          continue;
        }
        const stateJson = versioned ? snapshot?.stateJson
          : await waitForBrowserStep(() => session.getState(domain).catch(() => null), options, initialReadBudget);
        check();
        if (stateJson) {
          member.needsWipe = true;
          await injectStorageState(ctx, stateJson, options);
        }
        check();
        member.needsWipe = false;
        helpOneClose();
        return makeHandle(member, ctx, domain, session, snapshot?.revision, options);
      } catch (err) {
        if (returning) throw err; // 版本冲突已开始归还，不能重复关闭同一上下文。
        if (skipped && !entered && (err as {code?: unknown} | null)?.code === "CHROMIUM_PROFILE_LOCKED") {
          // 只有守卫在启动前明确让出时才换位。保留原截止时间，不重放已执行的启动。
          // 与擦除失败分开记录。其他成员不可用时，可按原预算回到已让位的成员。
          yielded.add(member.id);
          await releaseMember(member);
          continue;
        }
        if (wipeFailed) {
          console.warn(`[browser-pool] 成员 ${member.id} 存储擦除失败,拒用(换下一个)`);
          excluded.add(member.id);
          await releaseMember(member, ctx);
          continue;
        }
        const closing = releaseMember(member, ctx);
        if (ctx) await observeCleanup(member, closing, options).catch(() => {}); // 保留原获取错误。
        else await closing;
        throw err;
      }
    }
  };

  return {
    checkout: (domain, session, options) => acquire(domain, session, options),
    stats: () => ({
      size,
      busy: members.filter((m) => m.busy || !ready(m)).length,
      queued: waiters.length,
    }),
  };
}
