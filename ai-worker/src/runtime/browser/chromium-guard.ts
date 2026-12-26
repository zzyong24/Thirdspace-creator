import {executionTimeoutMs, completionWaitMs} from "@creatoros/contract/timeout-policy";

// [T-369] 弹窗/无头 Chromium 启动守卫 —— 治「内置浏览器经常打不开」三根因,四个
// launchPersistentContext / chromium.launch 调用点(douyin-cdp openContext、web-session
// realOpenWebContext、web-reader realOpenReaderContext、web-capture realOpenContext)共用,
// 不再各自复制 clearSingletonLocks:
//   ① 启动预检:上次 Chromium 没退干净(强杀/崩溃)会留残留进程 + SingletonLock,二次
//      launch 静默失败/超时。预检按 **profile 路径精确匹配** 杀残留 Chromium(绝不误杀用户
//      自己的 Chrome —— 用户 Chrome 命令行不含我们的 .auth 目录),再清 Singleton* 锁文件。
//      **只清锁、只杀残留进程,绝不动 profile 里的登录态数据(cookie 等)。**
//   ② 并发防抖:同一 profile 并发 launch(如「状态探针 headless」撞上「登录弹窗 headed」)
//      按 profile 串行化;且 profile 上还有**我们自己在用**的活 context(如跨请求保持打开的
//      登录窗)时跳过杀进程/清锁 —— 否则预检会把活窗户的锁删掉、把活进程杀掉。
//   ③ 失败诚实:launch 包超时(默认 370s，覆盖两次180s启动及余量)+ 失败抛人话 BrowserLaunchError,沿既有错误通道
//      回 UI(各调用方 route 已渲错误态),不再静默挂死。
//
// 附:--no-sandbox 警告横幅根因 —— 仓库代码从没传过它,是 Playwright 默认
// `chromiumSandbox !== true` 时自动注入(playwright-core coreBundle chromiumSwitches 后
// push("--no-sandbox")),真 Chrome(channel:"chrome")对该 flag 显「不受支持的命令行标记」
// 横幅。mac/win 上 Chrome 沙箱开箱即用,不需要禁用 → chromiumSandboxOpts() 显式开沙箱,
// 横幅消失;linux 沙箱依赖 setuid helper,保留 Playwright 默认(禁用)不冒险。

/** 浏览器启动失败(人话 message,直接可渲给用户)。 */
import {hostBrowserShutdownScope,type BrowserShutdownScope} from './browser-shutdown-scope';

export class BrowserLaunchError extends Error {
  readonly code?: string;

  constructor(message: string, code?: string) {
    super(message);
    this.name = "BrowserLaunchError";
    this.code = code;
  }
}

/** 浏览器已停但宿主租约尚未释放；宿主持有同一清理能力重试，不能重新启动。 */
export class BrowserCleanupPendingError extends BrowserLaunchError {
  constructor(readonly retryCleanup: () => Promise<void>) {
    super("浏览器已停止，登录档案释放尚未完成，请重试清理。", "BROWSER_CLEANUP_PENDING");
    this.name = "BrowserCleanupPendingError";
  }
}

/** 持久 profile 锁的稳定内部码；收藏链会映射为用户可操作的 contract code。 */
export const CHROMIUM_PROFILE_LOCKED_CODE = "CHROMIUM_PROFILE_LOCKED";

/** 默认 launch 超时(毫秒)。 */
// Playwright单次启动原默认180秒；Chrome失败后还有内置浏览器一次启动。
export const DEFAULT_LAUNCH_TIMEOUT_MS = completionWaitMs([180_000, 180_000]);

/**
 * [T-369] 显式开 Chromium 沙箱(darwin/win32),去掉 Playwright 默认注入的 --no-sandbox
 * → 弹窗顶部「不受支持的命令行标记 --no-sandbox」警告横幅消失。所有 launch 调用点 spread。
 */
export function chromiumSandboxOpts(): { chromiumSandbox?: boolean } {
  return process.platform === "darwin" || process.platform === "win32"
    ? { chromiumSandbox: true }
    : {};
}

// ── 可注入端口(单测注 fake,不碰真进程/真文件系统)────────────────────────────
export interface ChromiumGuardDeps {
  /** 列出确认归属该档案的残留 Chromium 主进程 pid(默认 pgrep+ps 双验)。 */
  listProfileProcesses?: (profileDir: string) => Promise<number[]>;
  /** 杀单个 pid(默认 SIGKILL —— 对象只可能是残留僵尸,活 context 已被 ② 挡在预检外)。 */
  killPid?: (pid: number) => Promise<void>;
  /** 删单个锁文件(默认 rm force;只删 Singleton*,绝不碰 profile 其他内容)。 */
  removeFile?: (path: string) => Promise<void>;
}

const BROWSER_EXECUTABLES = [
  "Google Chrome for Testing", "Google Chrome", "Chromium", "chrome", "chromium",
  "google-chrome", "google-chrome-stable", "chromium-browser", "headless_shell", "chrome-headless-shell",
];

/** SEMANTIC_BOUNDARY_ALLOW: 仅按系统进程身份和启动参数确认清理归属，不从页面或命令行内容猜测。 */
function matchesProfileBrowser(output: string, profileDir: string, uid: number): boolean {
  const row = output.replace(/\r?\n$/, "");
  if (/[\r\n\0]/.test(row) || !profileDir.startsWith("/") || profileDir === "/") return false;
  // ps 将 argv 展平。只取开关前一个分隔符，保留档案路径的内部空格和尾空格。
  const [header, ...args] = row.split(/ (?=--)/);
  const identity = /^ *(\d+) +(\d+) +(.+)$/.exec(header ?? "");
  if (!identity || Number(identity[1]) !== uid) return false;
  const parent = Number(identity[2]);
  if (parent !== process.pid && parent !== 1) return false; // 不接管别的存活宿主。
  // ucomm 为内核进程名，部分系统只保留前 15/16 字符，仍须同时核对完整 argv[0]。
  const names = identity[3]!;
  const browser = BROWSER_EXECUTABLES.some(name => {
    const kernelName = [name, name.slice(0, 15), name.slice(0, 16)].find(value => names.startsWith(value + " "));
    if (!kernelName) return false;
    const executable = names.slice(kernelName.length).trimStart().replace(/^(["'])(.*)\1$/, "$2");
    return executable === name || (executable.startsWith("/") && executable.endsWith("/" + name));
  });
  if (!browser || args.some(arg => /^--(?:type(?:=| |$)| |$)/.test(arg))) return false;
  // 若开关恰落在另一个参数的引号内，分段后引号不配对，无法确认独立参数。
  if (args.some(arg => !arg.startsWith("--user-data-dir=") && !/^(?:[^"']|"[^"]*"|'[^']*')*$/.test(arg))) return false;
  if (!args.some(arg => /^--remote-debugging-(?:pipe|port=\d+)(?: |$)/.test(arg))) return false;
  const profiles = args.filter(arg => /^--user-data-dir(?:=| |$)/.test(arg));
  if (profiles.length !== 1) return false;
  return [profileDir, `"${profileDir}"`, `'${profileDir}'`].some(value => profiles[0] === "--user-data-dir=" + value);
}

async function realListProfileProcesses(profileDir: string): Promise<number[]> {
  if (process.platform === "win32") return []; // win 无 pgrep;锁清理仍生效,进程侧交 T-365 树杀
  const uid = process.getuid?.();
  if (uid === undefined) return [];
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const run = promisify(execFile);
  // pgrep -f 只筛选候选，路径子串不能证明是目标档案。
  const pattern = profileDir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  let pids: number[] = [];
  try {
    const { stdout } = await run("pgrep", ["-f", pattern]);
    pids = stdout
      .split("\n")
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isSafeInteger(n) && n > 1 && n !== process.pid);
  } catch {
    return []; // pgrep 无匹配退出码 1 → 无残留
  }
  // 单次 ps 同时读取归属和完整命令行，字段不可用时不允许终止。
  const confirmed: number[] = [];
  for (const pid of pids) {
    try {
      const { stdout } = await run("ps", ["-ww", "-p", String(pid), "-o", "uid=,ppid=,ucomm=,command="]);
      if (matchesProfileBrowser(stdout, profileDir, uid)) confirmed.push(pid);
    } catch {
      // 进程已消失 → 跳过
    }
  }
  return confirmed;
}

async function realKillPid(pid: number): Promise<void> {
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // ESRCH(已退出)等 → 幂等忽略
  }
}

async function realRemoveFile(path: string): Promise<void> {
  const { rm } = await import("node:fs/promises");
  await rm(path, { force: true }).catch(() => {});
}

/** Chromium 持久 profile 的单例锁文件(异常退出会残留,导致 relaunch abort)。 */
export const SINGLETON_LOCK_FILES = [
  "SingletonLock",
  "SingletonCookie",
  "SingletonSocket",
] as const;

/**
 * 启动预检:杀掉该 profile 的残留 Chromium 进程 + 清 Singleton* 锁文件。
 * **只清锁、只杀进程,绝不动 profile 内登录态数据。** 导出供单测直接验。
 */
export async function ensureChromiumLaunchable(
  profileDir: string,
  deps: ChromiumGuardDeps = {},
): Promise<void> {
  const list = deps.listProfileProcesses ?? realListProfileProcesses;
  const kill = deps.killPid ?? realKillPid;
  const remove = deps.removeFile ?? realRemoveFile;
  const pids = await list(profileDir).catch(() => [] as number[]);
  for (const pid of pids) {
    console.warn(
      `[chromium-guard] 清理残留 Chromium 进程 pid=${pid}(profile: ${profileDir})`,
    );
    await kill(pid);
  }
  const { join } = await import("node:path");
  for (const f of SINGLETON_LOCK_FILES) {
    await remove(join(profileDir, f));
  }
}

// ── 并发防抖 + 活 context 追踪(进程内单例状态)────────────────────────────────
// [T-567] Chromium 的 user-data-dir 锁覆盖的是整个 BrowserContext 生命周期，不只是
// launch 那一瞬间。旧实现只等前一个 launch Promise resolve，context 仍活着时第二个请求
// 已经开始 launchPersistentContext，必然撞 SingletonLock。队首必须持有到实际停止。
// Set 保持插入顺序，让已交还自身租约的取消请求直接离队，不挂在未完成的前驱 Promise 上。
type CleanupListener = (error?: unknown) => void;
type LaunchLease = {
  wake?: () => void;
  retryCleanup?: () => Promise<void>;
  retryLateClose?: () => Promise<void>;
  retrying?: { run: () => Promise<void>; listeners: Set<CleanupListener> };
  /** 仅在已取消的启动仍等第一轮关闭时存在，多次让位合并为一次补关。 */
  lateCloseRequested?: boolean;
  waitingSignal?: AbortSignal;
};
const launchQueues = new Map<string, Set<LaunchLease>>();
const occupancyCheck = (dir: string) => () => launchQueues.has(dir);

// 同一迟到关闭或宿主清理只订阅一次。等待者可以撤销观察，不能取消真实关闭。
function retryLease(lease: LaunchLease, run: () => Promise<void>) {
  if (lease.retrying?.run === run) return lease.retrying.listeners;
  const listeners = new Set<CleanupListener>();
  const flight = { run, listeners };
  lease.retrying = flight;
  const finish = (error?: unknown) => {
    if (lease.retrying === flight) delete lease.retrying;
    for (const listener of listeners) listener(error);
    listeners.clear();
  };
  void Promise.resolve().then(run).then(() => finish(), error => finish(error ?? profileBusy()));
  return listeners;
}

/** 首次关窗失败和新请求入队的先后顺序不固定。只有仍在等候的后继才能触发补关。 */
function retryLateCloseForWaiter(profileDir: string, waiting = false): void {
  const queue = launchQueues.get(profileDir);
  const owner = queue?.values().next().value;
  if (!queue || !owner) return;
  if (waiting && owner.lateCloseRequested !== undefined) {
    owner.lateCloseRequested = true;
    return;
  }
  if (!owner.retryLateClose || owner.retryCleanup) return;
  for (const lease of queue) {
    if (waiting || (lease.waitingSignal && !lease.waitingSignal.aborted)) {
      retryLease(owner, owner.retryLateClose);
      return;
    }
  }
}

/** 只尝试本次请求之前已有的清理。即使前驱不返回，撤销等待也能立即移除回调。 */
function watchQueueCleanup(queue: Set<LaunchLease>, removing: boolean, done: CleanupListener, until?: LaunchLease) {
  const pending: LaunchLease[] = [];
  for (const lease of queue) {
    if (lease === until) break;
    if (lease.retryCleanup || (removing && lease.retryLateClose)) pending.push(lease);
  }
  let index = 0, listeners: Set<CleanupListener> | undefined;
  const next: CleanupListener = error => {
    if (error !== undefined) return done(error);
    while (index < pending.length) {
      const lease = pending[index++]!;
      const run = lease.retryCleanup ?? (removing ? lease.retryLateClose : undefined);
      if (!run) continue;
      listeners = retryLease(lease, run);
      listeners.add(next);
      return;
    }
    done();
  };
  next();
  return () => listeners?.delete(next);
}

async function waitForLease(
  profileDir: string, queue: Set<LaunchLease>, lease: LaunchLease,
  signal: AbortSignal, label: string, timeoutMs: number,
): Promise<void> {
  let onAbort: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let unwatch: (() => void) | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      lease.wake = resolve;
      lease.waitingSignal = signal;
      timer = setTimeout(() => reject(new BrowserLaunchError(
        `${label}的登录档案仍被占用，请等待相关浏览器退出后重试。`, CHROMIUM_PROFILE_LOCKED_CODE,
      )), timeoutMs);
      onAbort = () => reject(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
      if (signal.aborted) return onAbort();
      retryLateCloseForWaiter(profileDir);
      unwatch = watchQueueCleanup(queue, false, error => {
        if (error !== undefined) reject(error);
      }, lease);
    });
  } finally {
    delete lease.waitingSignal;
    delete lease.wake;
    if (timer) clearTimeout(timer);
    if (onAbort) signal.removeEventListener("abort", onAbort);
    unwatch?.();
  }
}
const profileBusy = () => new BrowserLaunchError(
  "登录档案仍被占用，请等待浏览器退出后再移除。", CHROMIUM_PROFILE_LOCKED_CODE,
);
/** 仅重试已确认浏览器停止后的清理，绝不关闭活资源或抢占租约。 */
export async function retryBrowserProfileCleanup(
  profileDir: string,
  opts: Pick<GuardedLaunchOptions, "signal" | "queueTimeoutMs"> = {},
): Promise<void> {
  await runProfileCleanup(profileDir, opts, false);
}

async function runProfileCleanup(
  profileDir: string,
  opts: Pick<GuardedLaunchOptions, "signal" | "queueTimeoutMs">,
  removing: boolean,
): Promise<void> {
  opts.signal?.throwIfAborted();
  const queue = launchQueues.get(profileDir);
  if (!queue) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  let unwatch: (() => void) | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      timer = setTimeout(() => reject(removing ? profileBusy() :
        new BrowserCleanupPendingError(() => retryBrowserProfileCleanup(profileDir))),
        executionTimeoutMs(opts.queueTimeoutMs, DEFAULT_LAUNCH_TIMEOUT_MS));
      onAbort = () => reject(opts.signal!.reason);
      opts.signal?.addEventListener("abort", onAbort, { once: true });
      if (opts.signal?.aborted) return onAbort();
      unwatch = watchQueueCleanup(queue, removing, error => error === undefined ? resolve() : reject(error));
    });
  } finally {
    unwatch?.();
    if (timer) clearTimeout(timer);
    if (onAbort) opts.signal?.removeEventListener("abort", onAbort);
  }
}

const liveContexts = new Map<string, number>();

/** 删除档案前由同一用户和域的维护队列调用。绝不接管仍有使用者的窗口。 */
export async function assertBrowserProfileIdle(profileDir: string): Promise<void> {
  await runProfileCleanup(profileDir, {}, true);
  if (launchQueues.has(profileDir)) throw profileBusy();
}

/** 单测辅助:读某 profile 当前活 context 数。 */
export function liveContextCount(profileDir: string): number {
  return liveContexts.get(profileDir) ?? 0;
}

interface Closable {
  close(): Promise<void>;
  // 方法签名(双变)—— 让 Playwright BrowserContext/Browser 的窄参 on 重载也结构满足。
  on?(event: string, cb: () => void): unknown;
}

export interface GuardedLaunchOptions {
  /** 仅供读取池在启动前换空位。传给池的是实时占用检查，不转交旧窗口或释放权。 */
  skipOccupied?: (isOccupied: () => boolean) => boolean;
  /** 仅作用于当前宿主自建资源；测试可注入独立生命周期。 */
  shutdownScope?: BrowserShutdownScope;
  /** 宿主预先持有的资源租约：仅实际停止后释放；失败时保持本地占用，可重试。 */
  onStopped?: () => Promise<void>;
  /** 取消排队或等待启动；已启动但尚未关闭的资源继续持有占用。 */
  signal?: AbortSignal;
  /** 等待前一个浏览器退出的上限，默认同启动超时。 */
  queueTimeoutMs?: number;
  /** launch 超时毫秒(默认 DEFAULT_LAUNCH_TIMEOUT_MS)。 */
  timeoutMs?: number;
  /** 错误文案里的入口名(如「登录窗口」「网页读取」),默认「浏览器」。 */
  label?: string;
}

function isChromiumProfileLockedFailure(error: unknown): boolean {
  const record =
    error !== null && typeof error === "object"
      ? (error as { code?: unknown; name?: unknown; message?: unknown })
      : null;
  if (
    record?.code === CHROMIUM_PROFILE_LOCKED_CODE ||
    record?.code === "EBUSY" ||
    record?.code === "EACCES"
  ) {
    return true;
  }
  const name = typeof record?.name === "string" ? record.name : "";
  const message = typeof record?.message === "string" ? record.message : "";
  return (
    name === "BrowserProfileLockedError" ||
    /Singleton(?:Lock|Cookie|Socket)|profile.*(?:in use|locked)|browser.*lock|正在被占用/i.test(
      message,
    )
  );
}

/**
 * [T-369] 守卫式 launch:预检(杀残留+清锁,仅当该 profile 无活 context)→ 同 profile 串行
 * → 超时 + 人话报错。`profileDir=null` 表示无持久 profile(web-capture 干净无头),只做
 * 超时/报错包装。launch 闭包内可自由做 channel:"chrome" → 打包 chromium 的双试。
 */
export async function guardedLaunch<T extends Closable>(
  profileDir: string | null,
  launch: () => Promise<T>,
  opts: GuardedLaunchOptions = {},
  deps: ChromiumGuardDeps = {},
): Promise<T> {
  const scope=opts.shutdownScope??hostBrowserShutdownScope;
  const signal=opts.signal?AbortSignal.any([opts.signal,scope.signal]):scope.signal;
  return scope.trackPending(runGuardedLaunch(profileDir,launch,{...opts,signal,shutdownScope:scope},deps));
}

async function runGuardedLaunch<T extends Closable>(profileDir:string|null,launch:()=>Promise<T>,opts:GuardedLaunchOptions,deps:ChromiumGuardDeps):Promise<T>{
  const shutdownScope=opts.shutdownScope!;
  const timeoutMs = Math.max(DEFAULT_LAUNCH_TIMEOUT_MS, executionTimeoutMs(opts.timeoutMs, DEFAULT_LAUNCH_TIMEOUT_MS));
  const label = opts.label ?? "浏览器",signal=opts.signal;
  let resourceUnresolved=false;
  let ownLease: LaunchLease | undefined;
  let releaseQueue=()=>{};
  let registerCleanup: (retry: () => Promise<void>) => void = () => {};
  let stopped = false;
  let stopPending: Promise<void> | undefined;
  const notifyStopped = (): Promise<void> => {
    if (stopped) return Promise.resolve();
    if (!stopPending) {
      stopPending = Promise.resolve().then(() => opts.onStopped?.()).then(() => { stopped = true; });
      void stopPending.catch(() => { stopPending = undefined; });
    }
    return stopPending;
  };
  let forgetCleanup:(()=>void)|undefined;
  const finishStopped = async (): Promise<void> => {
    forgetCleanup??=shutdownScope.register(finishStopped);
    registerCleanup(finishStopped);
    try { await notifyStopped(); releaseQueue(); forgetCleanup(); }
    catch { registerCleanup(finishStopped); throw new BrowserCleanupPendingError(finishStopped); }
  };
  if (signal?.aborted) { await finishStopped(); signal.throwIfAborted(); }
  const track=(ctx:T):T=>{
    if(profileDir)liveContexts.set(profileDir,liveContextCount(profileDir)+1);
    let released=false;
    let forgetContext=()=>{};
    let releasePending: Promise<void> | undefined;
    const release=(): Promise<void> => {
      if (released) return Promise.resolve();
      if (!releasePending) {
        releasePending = notifyStopped().then(() => {
          released=true;resourceUnresolved=false;
          if (profileDir) {
            const remaining = liveContextCount(profileDir) - 1;
            if (remaining > 0) liveContexts.set(profileDir, remaining);
            else liveContexts.delete(profileDir);
          }
          releaseQueue();
          forgetContext();
        });
        registerCleanup(release);
        void releasePending.catch(() => { releasePending = undefined; });
      }
      return releasePending;
    };
    const close=ctx.close.bind(ctx);
    let closing:Promise<void>|undefined;
    let activeClose=false;
    ctx.close=()=>{
      if(released)return Promise.resolve();
      if(!closing){
        // close事件可能先于原close完成，甚至同步发出；原停止等待期间不能放行目录搬移。
        activeClose=true;
        closing=(async()=>{try{await close();await release();}finally{activeClose=false;}})();
        void closing.catch(()=>{closing=undefined;});
      }
      return closing;
    };
    forgetContext=shutdownScope.register(()=>ctx.close());
    try{ctx.on?.('close',()=>{if(!activeClose)void release().catch(()=>{});});}catch{/* 无事件时以 close 成功作为关闭证据。 */}
    return ctx;
  };
  const attempt=async(runPreflight=true):Promise<T>=>{
    signal?.throwIfAborted();
    if(runPreflight&&profileDir&&liveContextCount(profileDir)===0)await ensureChromiumLaunchable(profileDir,deps);
    signal?.throwIfAborted();
    let timer:ReturnType<typeof setTimeout>|undefined;
    let onAbort:(()=>void)|undefined;
    resourceUnresolved=true;
    const launching=Promise.resolve().then(()=>{signal?.throwIfAborted();return launch();}).then(track,error=>{resourceUnresolved=false;throw error;});
    shutdownScope.trackPending(launching);
    try{
      return await Promise.race([
        launching,
        new Promise<never>((_,reject)=>{
          timer=setTimeout(()=>reject(new BrowserLaunchError(`${label}启动超时(${Math.round(timeoutMs/1000)} 秒)，正在等待已启动的浏览器退出；退出后请重试。`)),timeoutMs);
          onAbort=()=>reject(signal!.reason);signal?.addEventListener('abort',onAbort,{once:true});if(signal?.aborted)onAbort();
        }),
      ]);
    }catch(error){
      // 超时/取消先返回；队列仍由未确认启动或迟到 context 持有，直到实际退出。
      if (resourceUnresolved) {
        if (ownLease) ownLease.lateCloseRequested = false;
        void launching.then(async ctx => {
          try { await ctx.close(); }
          catch {
            if (profileDir && ownLease && resourceUnresolved && !ownLease.retryCleanup) {
              const requested = ownLease.lateCloseRequested;
              delete ownLease.lateCloseRequested;
              ownLease.retryLateClose = () => ctx.close();
              retryLateCloseForWaiter(profileDir, requested);
            }
          }
        }, () => finishStopped()).catch(() => {});
      }
      signal?.throwIfAborted();
      if(error instanceof BrowserLaunchError)throw error;
      if(isChromiumProfileLockedFailure(error))throw new BrowserLaunchError(`${label}的登录档案仍被占用。已自动清理并重试一次；请关闭相关登录窗口后再试。`,CHROMIUM_PROFILE_LOCKED_CODE);
      const message=error instanceof Error?error.message:String(error);
      throw new BrowserLaunchError(`${label}没能启动:${message.split('\n')[0]}。已自动清理残留进程与锁,请重试;若反复失败请重启应用。`);
    }finally{
      if(timer)clearTimeout(timer);if(onAbort)signal?.removeEventListener('abort',onAbort);
    }
  };
  const runGuarded=async():Promise<T>=>{
    try{return await attempt();}
    catch(error){
      signal?.throwIfAborted();
      if(!profileDir||resourceUnresolved||liveContextCount(profileDir)!==0||!isChromiumProfileLockedFailure(error))throw error;
      console.warn('[chromium-guard] profile 锁启动失败，确认无活 context 后清理并重试一次');
      await ensureChromiumLaunchable(profileDir,deps);return attempt(false);
    }
  };
  if(!profileDir) {
    try { return await runGuarded(); }
    catch (error) { if (!resourceUnresolved) await finishStopped(); throw error; }
  }
  if (launchQueues.has(profileDir) && opts.skipOccupied?.(occupancyCheck(profileDir))) {
    // 不把请求排到故障成员后面。可以补关未交付的迟到窗口，不能清锁或接管已交付窗口。
    retryLateCloseForWaiter(profileDir, true);
    await finishStopped();
    throw new BrowserLaunchError(`${label}的登录档案仍被占用。`, CHROMIUM_PROFILE_LOCKED_CODE);
  }
  const queue = launchQueues.get(profileDir) ?? new Set<LaunchLease>();
  if (!queue.size) launchQueues.set(profileDir, queue);
  const lease: LaunchLease = {};
  ownLease = lease;
  queue.add(lease);
  registerCleanup = retry => { lease.retryCleanup = retry; };
  releaseQueue = () => {
    const wasHead = queue.values().next().value === lease;
    if (!queue.delete(lease)) return;
    delete lease.retryCleanup;
    delete lease.retryLateClose;
    delete lease.lateCloseRequested;
    if (!queue.size) launchQueues.delete(profileDir);
    else if (wasHead) queue.values().next().value?.wake?.();
  };
  try {
    if (queue.size > 1) {
      await waitForLease(profileDir, queue, lease, signal!, label, executionTimeoutMs(opts.queueTimeoutMs, timeoutMs));
    }
    signal?.throwIfAborted();
    return await runGuarded();
  } catch (error) {
    if (!resourceUnresolved) await finishStopped();
    throw error;
  }
}
