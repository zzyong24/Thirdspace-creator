import {completionWaitMs, executionTimeoutMs} from "@creatoros/contract/timeout-policy";
import {waitForBrowserStep} from "./browser-wait";
import type { GuardedLaunchOptions } from "./chromium-guard";

import { isSafeWebDomain,webDomainFromUrl } from "./web-domain";

// [T-217a] Web Session Vault(登录态保管库)—— 把抖音采集已有的「launchPersistentContext +
// .auth/ 持久 profile + 被动探针」(douyin-cdp.ts)**泛化成任意域名**的登录态保管库。
//
// 与 douyin-cdp 完全同款分层/依赖注入范式:
//   ① openWebContext —— 自起独立 Chromium + 按目录持久 profile(`.auth/web/<domain>/`),
//      不连用户日常 Chrome(connectOverCDP 对用户 Chrome149 卡死,记忆「douyin-collection-approach」);
//   ② [T-221] openWebLoginWindow(有头,主路径)—— 弹窗让用户**自己**登录后**保持打开**,由用户
//      在 vault 卡显式点「我登好了」→ handle.confirm() 关窗持久化。**不轮询 cookie 自动关**(治
//      「浏览器秒关」:收紧前的 cookie 启发式会把登录页匿名 cookie 误判已登录,首轮就关窗)。
//      loginWeb(轮询「该域出现会话 cookie」判成功)保留为低层测试基元,不再是 vault 登录主路径。
//   ③ checkWebSessionStatus(headless 不弹窗)—— 快查 `.auth/web/<domain>/` 是否有有效会话
//      (泛化 douyin-cdp:813 被动探针;profile 存在≠有效登录,cookie 失效同样返回未登录)。
//
// 隐私红线(与抖音登录态同规格):cookie/session **只活在本机持久 profile**,绝不外传任何后端/
// 云端;登录全程由用户在有头浏览器里自己做,系统只持久化登录**结果**(profile),绝不代填账密。

export {webDomainFromUrl,webSessionLookupDomains} from "./web-domain";

// ── 会话 cookie 启发式 ──────────────────────────────────────────────────────
// 不硬编码单一 cookie 名(不同站会话 cookie 名不同):匹配一组常见「会话/登录态」cookie 名。
// [T-221] **收紧**:去掉裸子串 "session" / "sid" / "sso" —— 它们太泛,会命中登录页刚 set 的匿名
// 会话 cookie(如 chatgpt.com 登录页的 `__Host-next-auth.*` / datadome 等),导致「未登录也判已登录」
// → loginWeb 首轮轮询即成功关窗(用户看到浏览器秒关)。改用**全等名 + 强特征子串**白名单
// (如 `_session` 必带下划线,避开裸 `session`;`session-token`/`sessionid` 是真实登录态 cookie)。
// 保守偏「宁可少判已登录」——徽标误显未登录只是低成本(读取时真失败会再落「去登录」降级),
// 绝不因误显已登录而糊弄用户。登录成功判定改由「用户显式确认」兜底(见 openWebLoginWindow),
// 不再赌 cookie 名。
export const SESSION_COOKIE_HINTS = [
  "sessionid",
  "session-token",
  "session_token",
  "_session", // laravel_session / xxx_session(必带下划线,避开裸 "session" 匿名会话)
  "__secure-next-auth", // ChatGPT / NextAuth 登录后会话(登录页不 set 此名)
  "next-auth.session",
  "logged_in",
  "passport", // 抖音等
  "access_token",
  "auth_token",
];

interface CookieLike {
  name: string;
}

/** 一组 cookie 里是否存在「会话/登录态」cookie(启发式,见 SESSION_COOKIE_HINTS)。 */
export function hasSessionCookie(cookies: readonly CookieLike[]): boolean {
  return cookies.some((c) => {
    const n = (c.name ?? "").toLowerCase();
    return SESSION_COOKIE_HINTS.some((h) => n.includes(h));
  });
}

// ── [T-370a] storageState 注入/回写(SPEC 2026-07-17 browser-session-pool §2.5)──────────
// `launchPersistentContext` **不接受 storageState 选项** → 注入 = `context.addCookies(cookies)`
// + `addInitScript` 按 origin 回灌 localStorage(init script 每次导航都跑,只在 key 缺失时 set,
// 不覆盖站点会话中刷新的新值);回写 = `context.storageState()` 全量读(cookies+origins)。
// 本组纯函数/窄接口供 web-session 探针 + browser-pool(T-370b)共用。

/** playwright storageState 的结构子集(全量 JSON 原样存 DB,这里只解读两块)。 */
export interface StorageStateOrigin {
  origin: string;
  localStorage?: Array<{ name: string; value: string }>;
}
export interface StorageStateLike {
  cookies?: unknown[];
  origins?: StorageStateOrigin[];
}

/** 注入所需的最小 context 能力(真 BrowserContext 结构上满足;fake 可只实现用到的)。 */
export interface StorageInjectableContext {
  addCookies?(cookies: unknown[]): Promise<void>;
  addInitScript?(script: string): Promise<void>;
}

/**
 * 生成「按 origin 回灌 localStorage」的 init script(每次导航都执行,自包含、防
 * `</script>` 注入的 `<` 转义)。只在 key 缺失时 set —— 不覆盖站点自己刷新的新 token。
 */
export function buildLocalStorageInitScript(
  origins: readonly StorageStateOrigin[],
): string {
  const map: Record<string, Array<{ name: string; value: string }>> = {};
  for (const o of origins) {
    if (!o?.origin || !Array.isArray(o.localStorage) || !o.localStorage.length) continue;
    map[o.origin] = o.localStorage
      .filter((e) => typeof e?.name === "string" && typeof e?.value === "string")
      .map((e) => ({ name: e.name, value: e.value }));
  }
  const payload = JSON.stringify(map).replace(/</g, "\\u003c");
  return `(() => {
  try {
    var data = ${payload};
    var entries = data[window.location.origin];
    if (!entries) return;
    for (var i = 0; i < entries.length; i++) {
      try {
        if (window.localStorage.getItem(entries[i].name) === null) {
          window.localStorage.setItem(entries[i].name, entries[i].value);
        }
      } catch (e) {}
    }
  } catch (e) {}
})();`;
}

/**
 * 把 DB 里的 storageState JSON 注入一个(persistent)context:addCookies + localStorage
 * init script。JSON 损坏/空 state → 返 false(诚实视为无登录态,不抛)。
 */
export async function injectStorageState(
  ctx: StorageInjectableContext,
  stateJson: string,
  options?: {signal?:AbortSignal; deadlineAt?:number},
): Promise<boolean> {
  let state: StorageStateLike;
  try {
    state = JSON.parse(stateJson) as StorageStateLike;
  } catch {
    return false;
  }
  let injected = false;
  if (Array.isArray(state.cookies) && state.cookies.length && ctx.addCookies) {
    const cookies = state.cookies;
    await waitForBrowserStep(() => ctx.addCookies!(cookies), options);
    injected = true;
  }
  if (Array.isArray(state.origins) && state.origins.length && ctx.addInitScript) {
    const script = buildLocalStorageInitScript(state.origins);
    await waitForBrowserStep(() => ctx.addInitScript!(script), options);
    injected = true;
  }
  return injected;
}

/** 一份 storageState 是否携带任何登录材料(cookies 或 localStorage origins)。 */
export function storageStateHasData(state: unknown): state is StorageStateLike {
  if (!state || typeof state !== "object") return false;
  const s = state as StorageStateLike;
  return (
    (Array.isArray(s.cookies) && s.cookies.length > 0) ||
    (Array.isArray(s.origins) &&
      s.origins.some((o) => (o.localStorage?.length ?? 0) > 0))
  );
}

// ── 可注入端口(收窄浏览器能力,便于 fake ctx 单测,不起真 Chromium)─────────────
// 真实 Playwright BrowserContext/Page 结构上满足(默认注入时向上转型目标),与 douyin-cdp 一致。
export interface WebSessionCapablePage {
  goto(url: string, opts?: { waitUntil?: string; timeout?: number }): Promise<unknown>;
  waitForTimeout(ms: number): Promise<void>;
}
export interface WebSessionCapableContext {
  pages(): WebSessionCapablePage[];
  newPage(): Promise<WebSessionCapablePage>;
  cookies(url?: string): Promise<CookieLike[]>;
  close(): Promise<void>;
  isClosed?(): boolean;
  on?(event: "close", listener: () => void): unknown;
  off?(event: "close", listener: () => void): unknown;
  // [T-370a] 注入/回写能力(可选:真 BrowserContext 都有;老 fake 不实现也不破)。
  storageState?(): Promise<unknown>;
  addCookies?(cookies: unknown[]): Promise<void>;
  addInitScript?(script: string): Promise<void>;
}

/** loginWeb / checkWebSessionStatus 的可注入依赖(默认真 openWebContext;单测注 fake ctx)。 */
export interface WebSessionDeps {
  /** 仅当实际关窗失败时交回关闭能力，不含登录确认、归档、保存等业务操作。 */
  onClosePending?: (retryClose: () => Promise<void>, completion?: Promise<void>) => void;
  /** 每次真实启动独立领取；迁移探针与后续检查不能复用已释放的租约。 */
  acquireLaunch?: (authDir: string, headless: boolean) => Promise<Pick<GuardedLaunchOptions, "onStopped" | "signal">>;
  openContext?: (
    authDir: string,
    headless: boolean,
    options?: Pick<GuardedLaunchOptions, "onStopped" | "signal">,
  ) => Promise<WebSessionCapableContext>;
  // [T-370a] 登录态 DB 端口(persistence-client 绑 browserSessionsService + ctx 注入;缺省 =
  // 旧行为,只走 profile 目录)。saveState 失败(master-key 不可用)会**上抛人话错**(gate F-3
  // 拒存,绝不静默),getState 失败视为未登录。
  saveState?: (domain: string, stateJson: string) => Promise<void>;
  getState?: (domain: string) => Promise<string | null>;
  /** 存量惰性迁移 fs 端口(单测注 fake):旧 profile 目录是否有内容 / 归档(mv 加后缀)。 */
  legacyProfileHasData?: (authDir: string) => Promise<boolean>;
  archiveLegacyProfile?: (authDir: string) => Promise<void>;
}

// 旧 `.auth/web/<domain>` 目录是否存在且非空(有过登录/使用痕迹)。ENOENT → false。
async function realLegacyProfileHasData(authDir: string): Promise<boolean> {
  const { readdir } = await import("node:fs/promises");
  try {
    const entries = await readdir(authDir);
    return entries.some((e) => !e.startsWith(".") && !e.startsWith("Singleton"));
  } catch {
    return false;
  }
}

// 归档旧 profile 目录(mv 加后缀,不删 —— 可回滚;导入 DB 成功后才调)。
async function realArchiveLegacyProfile(authDir: string): Promise<void> {
  const { rename } = await import("node:fs/promises");
  await rename(authDir, `${authDir}.migrated-${Date.now()}`);
}

// 自起独立 Chromium + 持久化 profile(与 douyin-cdp.openContext 同款做法:反自动化标记)。
// **不加 `--no-proxy-server`**(抖音是国内直连才跳代理;通用 web —— 如 chatgpt.com —— 用户常
// 需系统代理才可达,故这里走系统默认代理)。首启若无 Chromium,由 douyin-cdp 的下载逻辑覆盖
// (同一 @playwright/test 浏览器),此处直接 launchPersistentContext。
async function realOpenWebContext(
  authDir: string,
  headless: boolean,
  options: Pick<GuardedLaunchOptions, "onStopped" | "signal"> = {},
): Promise<WebSessionCapableContext> {
  const { guardedLaunch, chromiumSandboxOpts } = await import("./chromium-guard");
  const ctx = await guardedLaunch(authDir, async () => {
    // 准备失败也走同一个停止回调；取消后不再加载/启动外部浏览器。
    const { chromium } = await import("@playwright/test");
    const { mkdir } = await import("node:fs/promises");
    await mkdir(authDir, { recursive: true }).catch(() => {});
    options.signal?.throwIfAborted();
    const { launchWithBrowser } = await import("./browser-launch");
    // 保留系统 Chrome → 打包 Chromium、系统代理、沙箱与既有登录窗口参数。
    return launchWithBrowser(sel => {
      options.signal?.throwIfAborted();
      return chromium.launchPersistentContext(authDir, {
          timeout: executionTimeoutMs(180_000),
      headless,
      viewport: { width: 1440, height: 900 },
      ...chromiumSandboxOpts(),
      args: ["--disable-blink-features=AutomationControlled"],
      ignoreDefaultArgs: ["--enable-automation"],
      ...sel,
      });
    });
  }, { ...options, label: "登录浏览器窗口" });
  ctx.setDefaultTimeout(executionTimeoutMs());
  ctx.setDefaultNavigationTimeout(executionTimeoutMs());
  return ctx as unknown as WebSessionCapableContext;
}

async function openSessionContext(authDir: string, headless: boolean, deps: WebSessionDeps) {
  if (deps.acquireLaunch) {
    // 先重试已确认停止的旧释放；否则重新领取会被同一未清理租约拦住。
    const { retryBrowserProfileCleanup } = await import("./chromium-guard");
    await retryBrowserProfileCleanup(authDir);
  }
  const options = await deps.acquireLaunch?.(authDir, headless);
  const onStopped = options?.onStopped;
  let stopped = false;
  const ctx = await (deps.openContext ?? realOpenWebContext)(authDir, headless, onStopped ? {
    ...options,
    onStopped: () => {
      stopped = true;
      return onStopped();
    },
  } : options);
  const {onClosePending} = deps;
  let closing: Promise<void> | undefined;
  let closed = false;
  const close = (): Promise<void> => {
    if (closed) return Promise.resolve();
    if (closing) return closing;
    const physical = Promise.resolve().then(() => ctx.close()).catch(error => {
      // 守卫已确认停止、仅释放租约失败时，由下一次 acquire 前的既有清理接管。
      if (!stopped) throw error;
    });
    // 观察超时后仍保留实际占用。重复请求复用停止结果，只有明确拒绝后才允许补关。
    void physical.then(() => { closed = true; }, () => { closing = undefined; });
    closing = waitForBrowserStep(() => physical).catch(() => {
      onClosePending?.(close, physical);
      throw new Error("网站登录窗口尚未关闭，请稍后重试。");
    });
    return closing;
  };
  return {ctx, close};
}

/** 业务失败时保留原错误。业务成功时必须先确认关窗，才能报告成功或搬移目录。 */
async function withWebContext<T>(
  authDir: string,
  headless: boolean,
  deps: WebSessionDeps,
  run: (ctx: WebSessionCapableContext) => Promise<T>,
): Promise<T> {
  const {ctx, close} = await openSessionContext(authDir, headless, deps);
  const result = await run(ctx).catch(async error => {
    await close().catch(() => {});
    throw error;
  });
  await close();
  return result;
}

/**
 * [T-217a 能力 A] 有头登录:弹 Chromium 窗口,导航到目标 URL,让用户**自己**登录;轮询「该域
 * 出现会话 cookie」判成功(泛化 douyin-cdp:833 loginDouyin)。成功即落持久 profile 到 authDir。
 * 仅在用户机器(sidecar)跑;单测经 deps.openContext 注 fake ctx。
 */
export async function loginWeb(
  opts: { authDir: string; url: string; domain: string; timeoutSec?: number },
  deps: WebSessionDeps = {},
): Promise<{ loggedIn: boolean }> {
  const timeoutSec = executionTimeoutMs(opts.timeoutSec === undefined ? undefined : opts.timeoutSec * 1000, 300_000) / 1000;
  const cookieUrl = `https://${opts.domain}`;
  return withWebContext(opts.authDir, false, deps, async ctx => {
    const page = ctx.pages()[0] ?? (await ctx.newPage());
    await page
      .goto(opts.url, { waitUntil: "domcontentloaded", timeout: executionTimeoutMs() })
      .catch(() => {}); // 打不开也不阻断登录窗口(用户可手动导航)
    for (let i = 0; i < timeoutSec; i++) {
      const cookies = await ctx.cookies(cookieUrl).catch(() => [] as CookieLike[]);
      if (hasSessionCookie(cookies)) {
        // [T-370a] 登录成功检测点:storageState 全量读 → 经端口回写 DB(单一真值)。
        // 拒存(master-key 不可用)上抛人话错 —— 绝不静默假装保存成功。
        await persistContextState(ctx, opts.domain, deps);
        return { loggedIn: true };
      }
      await page.waitForTimeout(1000);
    }
    return { loggedIn: false };
  });
}

// [T-370a] 从活 context 读 storageState 全量 JSON → saveState 端口回写 DB。
//   · 端口缺省 / context 无 storageState 能力(老 fake)→ no-op(旧行为);
//   · 读不到 state(浏览器已崩等)→ no-op(profile 目录仍是兜底);
//   · saveState 抛(master-key 不可用,gate F-3 拒存)→ **原样上抛**(人话错到 UI)。
async function persistContextState(
  ctx: WebSessionCapableContext,
  domain: string,
  deps: WebSessionDeps,
): Promise<void> {
  if (!deps.saveState || typeof ctx.storageState !== "function") return;
  let stateJson: string | null = null;
  try {
    const state = await ctx.storageState();
    if (storageStateHasData(state)) stateJson = JSON.stringify(state);
  } catch {
    return; // 读不到 → 不回写(诚实 no-op,不编造)
  }
  if (stateJson) await deps.saveState(domain, stateJson);
}

// ── [T-221] 显式确认登录窗口(治「浏览器秒关」)──────────────────────────────
// 根因:loginWeb 靠 hasSessionCookie 首轮命中就 return 并 close(finally),而收紧前的启发式会把
// 登录页刚 set 的匿名 cookie 误判「已登录」→ 弹窗瞬间被关,用户来不及登。SPEC
// 2026-07-11-web-session-vault-reader-design 允许「用户显式确认 或 cookie 出现」二选一——这里选
// **显式确认**(最稳,完全不赌 cookie 名):
//   openWebLoginWindow 只负责**开着**独立 Chromium 让用户自己登(不轮询、不自动关);返回一个
//   handle,由组合根(persistence-client webSessionRuntime)跨请求持有。用户在 vault 卡点「我登好了」
//   → handle.confirm() 关窗(launchPersistentContext 关闭时把登录态持久化到 authDir);点「取消」
//   或超时 → handle.cancel() 关窗不留承诺。
//
// 隔离/隐私不变:独立 Chromium + 按域持久 profile,登录全程用户自己做,系统只持久化结果。
// 端口注入(deps.openContext)同 loginWeb,单测注 fake ctx 验「开窗不自动关 / confirm|cancel 才关」。

export interface WebLoginHandle {
  readonly domain: string;
  isClosed(): boolean;
  /** 用户显式「我登好了」:关窗(持久化 profile),认可登录成功(不赌 cookie 名)。幂等。 */
  confirm(options?: {requireOpen: boolean}): Promise<{ loggedIn: boolean }>;
  /** 用户「取消」/ 超时:关窗,不留登录承诺。幂等(与 confirm 互斥,先到先关)。 */
  cancel(): Promise<void>;
}

/**
 * [T-221] 开一个有头登录窗口并**保持打开**(不轮询、不自动关),返回待确认 handle。导航到目标
 * URL(打不开不阻断,用户可手动导航)。真实采集只在用户机器(sidecar)跑;单测经 deps.openContext
 * 注 fake ctx。**不在此关 ctx** —— 关窗交给 handle.confirm() / handle.cancel()(跨 HTTP 请求)。
 */
export async function openWebLoginWindow(
  opts: { authDir: string; url: string; domain: string },
  deps: WebSessionDeps = {},
): Promise<WebLoginHandle> {
  const {ctx, close} = await openSessionContext(opts.authDir, false, deps); // 有头,让用户自己登
  try {
    const page = ctx.pages()[0] ?? (await waitForBrowserStep(() => ctx.newPage()));
    await waitForBrowserStep(() => page
      .goto(opts.url, { waitUntil: "domcontentloaded", timeout: executionTimeoutMs() })
      .catch(() => {}), {}, completionWaitMs([executionTimeoutMs()])); // 导航失败仍可手动打开
  } catch (error) {
    await close().catch(() => {});
    throw error;
  }
  let cancelled = false;
  let confirmation: Promise<{loggedIn: boolean}> | undefined;
  const isClosed = () => ctx.isClosed?.() === true;
  const confirm = async (requireOpen: boolean) => {
    if (cancelled || (requireOpen && isClosed())) return {loggedIn: false};
    // [T-370a] 趁窗口打开读取登录态，确认关窗后再保存。关窗补偿不得重放保存。
    let stateJson: string | null = null;
    if (deps.saveState && typeof ctx.storageState === "function") {
      // 只在读取期间监听用户直接关窗。主动关闭前撤销监听，关窗和档案释放仍归启动守卫。
      const closed = requireOpen && ctx.on && ctx.off ? new AbortController() : undefined;
      const onClose = () => closed?.abort();
      try {
        if (closed) ctx.on!("close", onClose);
        const state = await waitForBrowserStep(() => ctx.storageState!().catch(() => null), {
          signal: closed?.signal,
        }).finally(() => { if (closed) ctx.off!("close", onClose); });
        if (closed?.signal.aborted || (requireOpen && isClosed())) return {loggedIn: false};
        if (storageStateHasData(state)) stateJson = JSON.stringify(state);
      } catch (error) {
        if (closed?.signal.aborted || (requireOpen && isClosed())) return {loggedIn: false};
        await close().catch(() => {});
        throw error;
      }
    }
    await close();
    if (stateJson && deps.saveState) await deps.saveState(opts.domain, stateJson);
    return {loggedIn: true};
  };
  return {
    domain: opts.domain,
    isClosed,
    confirm: options => confirmation ??= confirm(options?.requireOpen ?? false),
    cancel: async () => {
      cancelled = true;
      if (confirmation) await confirmation.catch(() => {});
      await close();
    },
  };
}

// ── [T-370a] 存量惰性迁移(SPEC §3.3,一次性 best-effort)────────────────────────
/**
 * DB 无该域记录时,尝试从旧 `.auth/web/<domain>` persistent profile 导入:目录非空 → 起一次
 * headless context 读 storageState → saveState 落 DB → **成功后**才归档旧目录(mv 加后缀,
 * 不删可回滚)。任何一步不成 → 返 null(诚实要求重新登录,不硬凑)。saveState 拒存
 * (master-key 不可用)→ warn + 不归档,本次仍可用读到的 state(下次再迁)。
 */
export async function importLegacyProfileState(
  opts: { authDir: string; domain: string },
  deps: WebSessionDeps = {},
): Promise<string | null> {
  if (!deps.saveState) return null;
  // [T-378] 迁移候选只认**裸域名**:归档目录名(`x.migrated-<ts>`)被当域名传进来 → 直接跳过,
  //   绝不对归档目录再触发「迁移→归档」(否则产出 `x.migrated-a.migrated-b` 嵌套 + DB 脏行增殖)。
  if (!isSafeWebDomain(opts.domain)) return null;
  const hasData = deps.legacyProfileHasData ?? realLegacyProfileHasData;
  const archive = deps.archiveLegacyProfile ?? realArchiveLegacyProfile;
  if (!(await hasData(opts.authDir).catch(() => false))) return null;
  const stateJson = await withWebContext(opts.authDir, true, deps, async ctx => {
    if (typeof ctx.storageState !== "function") return null;
    const state = await waitForBrowserStep(() => ctx.storageState!().catch(() => null));
    return storageStateHasData(state) ? JSON.stringify(state) : null;
  });
  if (!stateJson) return null; // 目录坏/无登录材料 → 诚实要求重新登录
  try {
    await deps.saveState(opts.domain, stateJson);
  } catch (err) {
    // 拒存(master-key 不可用等)→ 不归档(旧目录仍是唯一真值),本次探针仍可用读到的 state。
    console.warn(
      `[web-session] ${opts.domain} 存量登录态导入 DB 失败(旧目录保留,未归档):`,
      err instanceof Error ? err.message : String(err),
    );
    return stateJson;
  }
  await archive(opts.authDir).catch((err) => {
    console.warn(
      `[web-session] ${opts.domain} 旧 profile 归档失败(DB 已导入,不影响使用):`,
      err instanceof Error ? err.message : String(err),
    );
  });
  return stateJson;
}

/**
 * [T-217a 能力 B] 被动状态探针:headless 起 context 快查 `.auth/web/<domain>/` 里是否有会话
 * cookie(泛化 douyin-cdp:818 checkDouyinStatus),**不弹窗**。profile 存在≠有效登录 —— cookie
 * 失效(过期)同样返回 false,前端据此显「需重登」。单测经 deps.openContext 注 fake ctx。
 */
export async function checkWebSessionStatus(
  opts: { authDir: string; domain: string },
  deps: WebSessionDeps = {},
): Promise<{ loggedIn: boolean }> {
  // [T-370a] DB 单一真值优先:有该域加密 state → 注入回灌(addCookies + localStorage init
  // script,§2.5)后按 cookie 判定(Chromium 会丢弃过期 cookie,注入后读回 = 真实有效性);
  // 无 → 存量惰性迁移(旧 `.auth/web/<domain>` 目录导入 DB 后归档);都无 → 旧行为
  // (profile 目录裸探针,通常未登录)。
  let stateJson: string | null = null;
  if (deps.getState) {
    stateJson = await deps.getState(opts.domain).catch(() => null);
  }
  if (!stateJson) {
    stateJson = await importLegacyProfileState(opts, deps);
  }
  return withWebContext(opts.authDir, true, deps, async ctx => {
    if (stateJson) await injectStorageState(ctx, stateJson);
    const cookies = await waitForBrowserStep(() => ctx
      .cookies(`https://${opts.domain}`)
      .catch(() => [] as CookieLike[]));
    return { loggedIn: hasSessionCookie(cookies) };
  });
}
