"use client";

/**
 * [T-217a] Web Session Vault 管理面板(SPEC §2.1 能力 C)。
 *
 * 列已保存的网站登录态(域名 + 上次登录时间 + 状态徽标)/ 重新登录 / 移除;底部输入框粘一个
 * 网站链接「登录」→ 弹**独立 Chromium** 让用户自己登录(账密/扫码/SSO 都行,系统不碰凭据)→
 * 落 `.auth/web/<domain>/` 持久 profile。登录态只在本机,绝不外传。
 *
 * 全走 POST /api/web-session。仅用户显式刷新时启动状态探针，按服务端核验的用户分区缓存
 * 上次结果和时间。未提供有效分区的旧服务仅在当前卡片保存徽标。
 */

import * as React from "react";
import { ChevronDown, ChevronRight, RefreshCw } from "lucide-react";
import { handshakeHeaders } from "@/lib/handshake-client";

import { SectionCard } from "@/components/project/section-card";
import { Badge } from "@/components/ui/badge";

interface WebSession {
  domain: string;
  lastLoginAt: string | null;
  loggedIn?: boolean;
  checkedAt?: string;
}

interface CachedWebSessionStatus {
  loggedIn: boolean;
  checkedAt: string;
}

type WebSessionStatusCache = Record<string, CachedWebSessionStatus>;

const STATUS_STORAGE_PREFIX = "creatoros.settings.web-session-status.v2.";
const SCOPE_HEADER = "X-CreatorOS-Vault-Scope";
const WINDOW_HEADER = "X-CreatorOS-Vault-Window";
const LIST_BODY_ID = "web-session-vault-list";
const SCOPE_CHANGED_MESSAGE = "当前登录身份需要重新核对，请重新加载网站列表或刷新页面。";

// undefined 表示列表尚未返回，null 表示当前服务未提供可用分区。
type VaultView = {scope?: string | null; cache: WebSessionStatusCache};
class VaultScopeChanged extends Error {
  constructor(readonly rejected = false) { super(SCOPE_CHANGED_MESSAGE); }
}
class LoginWindowExpired extends Error {
  constructor() { super("登录窗口已关闭或已被替换，请重新打开登录窗口。"); }
}

async function requestWebSession(body: Record<string, unknown>, owner?: string | null, windowId?: string) {
  if (body.action !== "list" && owner === undefined) {
    throw new Error("未能加载网站列表，请刷新页面后重试。");
  }
  const res = await fetch("/api/web-session", {
    method: "POST",
    // [T-372 L2] 桌面壳启动级握手 token(loopback-guard 校验;web/dev 为空不带)。
    headers: {
      "content-type": "application/json",
      ...handshakeHeaders(),
      ...(body.action !== "list" && owner ? { [SCOPE_HEADER]: owner } : {}),
      ...(windowId !== undefined ? { [WINDOW_HEADER]: windowId } : {}),
    },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (res.status === 409) throw new VaultScopeChanged(true);
  const header = res.headers?.get(SCOPE_HEADER) ?? "";
  const scope = /^[0-9a-f]{64}$/.test(header) ? header : null;
  if (res.status === 412 && windowId !== undefined) {
    if (scope !== owner) throw new VaultScopeChanged();
    throw new LoginWindowExpired();
  }
  if (!res.ok) {
    throw new Error(
      typeof data?.error === "string" ? data.error : `请求失败(${res.status})`,
    );
  }
  if (owner !== undefined && scope !== owner) throw new VaultScopeChanged();
  const opened = body.action === "login" ? res.headers?.get(WINDOW_HEADER) ?? undefined : undefined;
  return {data, scope, opened};
}

function formatWhen(iso: string | null): string {
  if (!iso) return "未知时间";
  try {
    return new Date(iso).toLocaleString("zh-CN", {
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

function readStatusCache(view: VaultView): WebSessionStatusCache {
  if (!view.scope || typeof window === "undefined") return view.cache;
  try {
    const parsed = JSON.parse(
      window.localStorage.getItem(STATUS_STORAGE_PREFIX + view.scope) ?? "{}",
    ) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const clean: WebSessionStatusCache = {};
    for (const [domain, value] of Object.entries(parsed)) {
      if (
        value &&
        typeof value === "object" &&
        typeof (value as CachedWebSessionStatus).loggedIn === "boolean" &&
        typeof (value as CachedWebSessionStatus).checkedAt === "string"
      ) {
        clean[domain] = value as CachedWebSessionStatus;
      }
    }
    return clean;
  } catch {
    return view.cache;
  }
}

function writeStatusCache(view: VaultView, cache: WebSessionStatusCache): void {
  view.cache = cache;
  if (!view.scope || typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STATUS_STORAGE_PREFIX + view.scope, JSON.stringify(cache));
  } catch {
    // localStorage 被禁用/空间不足时仅失去跨挂载缓存，不影响真实探测。
  }
}

function mergeCachedStatuses(rows: WebSession[], view: VaultView): WebSession[] {
  const cache = readStatusCache(view);
  return rows.map((session) => {
    const cached = cache[session.domain];
    return cached ? { ...session, ...cached } : session;
  });
}

export function WebSessionVaultCard() {
  // 分区变化后，只有用户明确要求重载才重新绑定。待确认的窗口、输入和缓存都属于原视图。
  const [revision, resetView] = React.useReducer((n: number) => n + 1, 0);
  return (
    <SectionCard
      title="网站登录保管库"
      description="在这里登录一次网站，编导就能读取你登录后才能看到的内容（如 ChatGPT 分享、知乎、公众号）。登录信息只保存在本机，不会上传。"
    >
      <div data-slot="web-session-vault" className="flex flex-col gap-3">
        <WebSessionVaultView key={revision} resetView={resetView} />
      </div>
    </SectionCard>
  );
}

function WebSessionVaultView({ resetView }: { resetView: () => void }) {
  const view = React.useRef<VaultView>({cache:{}});
  const activeView = React.useRef(true);
  const refreshingDomains = React.useRef<Set<string> | null>(null);
  const removedDuringList = React.useRef<Set<string> | null>(null);
  const [reloadReason, setReloadReason] = React.useState<"scope" | "rejected" | "list" | "remove" | null>(null);
  const needsNewView = reloadReason === "scope" || reloadReason === "rejected";
  const [readingList, setReadingList] = React.useState(false);
  const retireView = React.useCallback(() => {
    activeView.current = false;
    removedDuringList.current = null;
    refreshingDomains.current?.clear();
    // 解除队列归属，防止在途移除失败后的 finally 把旧域重新入队。
    refreshingDomains.current = null;
  }, []);
  const handleScopeChange = React.useCallback((err: VaultScopeChanged) => {
    if (!activeView.current) return;
    // 409 已明确拒绝旧用户。回执缺少分区时只拒绝该回执，保留原页的已知状态。
    if (err.rejected) retireView();
    setReloadReason(err.rejected ? "rejected" : "scope");
  }, [retireView]);
  const callWebSession = React.useCallback(
    async (body: Record<string, unknown>, windowId?: string) => {
      if (!activeView.current) throw new Error("原设置页已关闭。");
      try {
        const {data, opened} = await requestWebSession(body, view.current.scope, windowId);
        // 旧窗口回执不能写回徽标，也不能触发下一次列表请求。
        if (!activeView.current) throw new Error("原设置页已关闭。");
        return body.action === "login" ? {...data, windowId:opened} : data;
      } catch (err) {
        if (err instanceof VaultScopeChanged) handleScopeChange(err);
        throw err;
      }
    },
    [handleScopeChange],
  );
  const [sessions, setSessions] = React.useState<WebSession[]>([]);
  const [loaded, setLoaded] = React.useState(false);
  const [expanded, setExpanded] = React.useState(false);
  const [refreshProgress, setRefreshProgress] = React.useState<{
    done: number;
    total: number;
  } | null>(null);
  const [urlInput, setUrlInput] = React.useState("");
  const [busy, setBusy] = React.useState<"idle" | "loggingIn">("idle");
  const [feedback, setFeedback] = React.useState<string | null>(null);
  const [rowBusy, setRowBusy] = React.useState<Record<string, boolean>>({});
  // [T-221] 待确认登录:开窗后登录窗保持打开,等用户点「我登好了」。null = 无待确认窗。
  const [pendingLogin, setPendingLogin] = React.useState<{
    domain: string;
    windowId?: string;
    operation?: "confirm" | "cancel";
  } | null>(null);

  const refresh = React.useCallback(async () => {
    if (!activeView.current) return;
    // 后发列表替代前一份。等待期间已移除的域不能被旧快照带回来。
    const removed = new Set<string>();
    removedDuringList.current = removed;
    setReadingList(true);
    try {
      const {data, scope} = await requestWebSession({ action: "list" }, view.current.scope);
      if (removedDuringList.current !== removed) return;
      if (!Array.isArray(data?.sessions)) throw new Error("未收到网站列表");
      const rows = data.sessions.filter((session: WebSession) => !removed.has(session.domain));
      view.current.scope = scope;
      setSessions(mergeCachedStatuses(rows, view.current));
      setLoaded(true);
      setReloadReason(reason => reason === "scope" ? reason : null);
    } catch (err) {
      if (removedDuringList.current !== removed) return;
      if (err instanceof VaultScopeChanged) handleScopeChange(err);
      else setReloadReason(reason => reason === "scope" ? reason : "list");
    } finally {
      if (removedDuringList.current === removed) {
        removedDuringList.current = null;
        setReadingList(false);
      }
    }
  }, [handleScopeChange]);

  React.useEffect(() => {
    activeView.current = true;
    void refresh();
    return retireView;
  }, [refresh, retireView]);

  const rememberStatus = React.useCallback(
    (domain: string, loggedIn: boolean, checkedAt = new Date().toISOString()) => {
      const cache = readStatusCache(view.current);
      cache[domain] = { loggedIn, checkedAt };
      writeStatusCache(view.current, cache);
      setSessions((prev) =>
        prev.map((session) =>
          session.domain === domain
            ? { ...session, loggedIn, checkedAt }
            : session,
        ),
      );
    },
    [],
  );

  const refreshAllStatuses = React.useCallback(async () => {
    if (sessions.length === 0 || refreshProgress) return;
    const active = new Set(sessions
      .filter(s => !rowBusy[s.domain] && pendingLogin?.domain !== s.domain)
      .map(s => s.domain));
    refreshingDomains.current = active;
    setFeedback(null);
    setRefreshProgress({ done: 0, total: sessions.length });
    let checked = 0, failed = 0;
    for (let index = 0; index < sessions.length; index += 1) {
      const {domain} = sessions[index]!;
      try {
        // 移除或重新登录可能发生在排队或请求进行中，两个时点都需要核对当前域。
        if (!active.has(domain)) continue;
        const result = await callWebSession({action:"status", domain}) as {loggedIn?: boolean};
        if (!active.has(domain)) continue;
        if (typeof result?.loggedIn !== "boolean") throw new Error("未收到检查结果");
        rememberStatus(domain, result.loggedIn);
        checked += 1;
      } catch (err) {
        if (!active.has(domain)) continue;
        if (err instanceof VaultScopeChanged) {
          setFeedback(err.message);
          break;
        }
        // 单站失败保留旧缓存，不把浏览器/网络故障冒充“需重登”。
        failed += 1;
      } finally {
        setRefreshProgress({ done: index + 1, total: sessions.length });
      }
    }
    refreshingDomains.current = null;
    setRefreshProgress(null);
    // 较早发起的刷新不得冲掉随后完成的移除或取消回执。
    setFeedback(current => current ?? (
      failed === 0
        ? `已检查 ${checked} 个网站。`
        : `已检查 ${checked + failed} 个网站，其中 ${failed} 个检查失败，已保留它们上次的状态。`
    ));
  }, [callWebSession, pendingLogin?.domain, refreshProgress, rememberStatus, rowBusy, sessions]);

  // [T-221] 开窗登录:开窗即返(独立浏览器保持打开),等用户在窗口里登好后点「我登好了」。
  //   不再赌 cookie 名自动关(治「浏览器秒关」)。
  const openLogin = React.useCallback(
    async (url: string) => {
      if (!loaded || !url || busy !== "idle" || pendingLogin) return;
      setBusy("loggingIn");
      setFeedback(null);
      try {
        const res = (await callWebSession({ action: "login", url })) as {
          domain?: string;
          pending?: boolean;
          windowId?: string;
        };
        if (res?.pending === true && typeof res.domain === "string" && res.domain) {
          refreshingDomains.current?.delete(res.domain);
          setPendingLogin({ domain: res.domain, windowId: res.windowId });
          setFeedback(
            `已打开 ${res.domain} 的登录窗口。请在弹出的浏览器里登录（账号密码或扫码都可以），完成后回到这里点「我登好了」。`,
          );
        } else {
          setFeedback("没能打开登录窗口,请重试。");
        }
      } catch (err) {
        setFeedback(err instanceof Error ? err.message : "打开登录窗口失败,请重试。");
      } finally {
        setBusy("idle");
      }
    },
    [loaded, busy, pendingLogin, callWebSession],
  );

  const login = React.useCallback(async () => {
    await openLogin(urlInput.trim());
  }, [openLogin, urlInput]);

  const relogin = React.useCallback(
    async (domain: string) => {
      await openLogin(`https://${domain}`);
    },
    [openLogin],
  );

  // [T-221] 用户点「我登好了」:关登录窗 + 持久化登录态,刷新徽标。
  const confirmLogin = React.useCallback(async () => {
    if (!pendingLogin || pendingLogin.operation || rowBusy[pendingLogin.domain]) return;
    const domain = pendingLogin.domain;
    setPendingLogin({ ...pendingLogin, operation:"confirm" });
    try {
      const res = (await callWebSession({
        action: "loginConfirm",
        domain,
      }, pendingLogin.windowId)) as { loggedIn?: boolean };
      if (typeof res?.loggedIn !== "boolean") throw new Error("未收到登录确认结果，请重试。");
      refreshingDomains.current?.delete(domain);
      if (res.loggedIn) {
        rememberStatus(domain, true);
        setFeedback(`已登录 ${domain}。`);
        setUrlInput("");
      } else {
        rememberStatus(domain, false);
        setFeedback(`没能确认 ${domain} 的登录(窗口可能已关闭)——请重新打开登录窗口。`);
      }
      setPendingLogin(null);
      await refresh();
    } catch (err) {
      setPendingLogin(err instanceof LoginWindowExpired ? null : pendingLogin);
      setFeedback(err instanceof Error ? err.message : "确认登录失败,请重试。");
    }
  }, [callWebSession, pendingLogin, refresh, rememberStatus, rowBusy]);

  // [T-221] 用户点「取消」:关登录窗,不留登录承诺。
  const cancelLogin = React.useCallback(async () => {
    if (!pendingLogin || pendingLogin.operation || rowBusy[pendingLogin.domain]) return;
    const domain = pendingLogin.domain;
    setPendingLogin({...pendingLogin, operation:"cancel"});
    setFeedback(null);
    try {
      const result = await callWebSession({action:"loginCancel", domain}, pendingLogin.windowId) as {cancelled?:boolean};
      if (result?.cancelled !== true) throw new Error("未确认取消");
      setPendingLogin(null);
      setFeedback("已取消登录。");
    } catch (err) {
      setPendingLogin(err instanceof LoginWindowExpired ? null : pendingLogin);
      setFeedback(err instanceof VaultScopeChanged || err instanceof LoginWindowExpired
        ? err.message : "未能确认取消登录，窗口可能仍然打开，请重试。");
    }
  }, [callWebSession, pendingLogin, rowBusy]);

  const remove = React.useCallback(
    async (domain: string) => {
      const active = refreshingDomains.current;
      const wasActive = active?.delete(domain);
      let removed = false;
      setRowBusy((p) => ({ ...p, [domain]: true }));
      try {
        const result = await callWebSession({ action: "remove", domain }) as { removed?: boolean } | null;
        // 请求完成时服务端仍可能拒绝路径或找不到记录，只有明确移除才能清掉本地状态。
        if (result?.removed !== true) {
          setFeedback(`未能确认移除 ${domain} 的登录信息，请重新加载网站列表后重试。`);
          setReloadReason(reason => reason ?? "remove");
          return;
        }
        removed = true;
        removedDuringList.current?.add(domain);
        setPendingLogin((pending) => pending?.domain === domain ? null : pending);
        setSessions((prev) => prev.filter((p) => p.domain !== domain));
        const cache = readStatusCache(view.current);
        delete cache[domain];
        writeStatusCache(view.current, cache);
        setFeedback(`已移除 ${domain} 的登录信息。`);
      } catch (err) {
        setFeedback(err instanceof Error ? err.message : "移除失败。");
      } finally {
        if (!removed && wasActive && active === refreshingDomains.current) active?.add(domain);
        setRowBusy((p) => ({ ...p, [domain]: false }));
      }
    },
    [callWebSession],
  );

  const connectedCount = sessions.filter((s) => s.loggedIn === true).length;
  const reloginCount = sessions.filter((s) => s.loggedIn === false).length;
  const uncheckedCount = sessions.length - connectedCount - reloginCount;
  const toggleExpanded = React.useCallback(() => {
    setExpanded((current) => !current);
  }, []);

  const listError = loaded ? "网站列表未更新，已保留之前的列表。" : "未能加载网站列表，请重新加载或刷新页面后重试。";
  const loading = readingList && !needsNewView;
  const recovery = reloadReason ? (
    <div className="flex flex-wrap items-center gap-2" role="status">
      {reloadReason !== "remove" ? (
        <span className="text-xs text-muted-foreground">
          {needsNewView ? SCOPE_CHANGED_MESSAGE : listError}
        </span>
      ) : null}
      <button
        type="button"
        data-slot="web-session-reload-list"
        disabled={loading}
        onClick={() => {
          if (needsNewView) return resetView();
          setFeedback(null);
          void refresh();
        }}
        className="inline-flex h-8 shrink-0 items-center rounded-control border border-border px-3 text-xs font-medium hover:bg-surface disabled:opacity-50"
      >
        {loading ? "正在加载…" : "重新加载网站列表"}
      </button>
    </div>
  ) : null;
  if (reloadReason === "rejected") return recovery;

  const hasSessions = sessions.length > 0;
  return (
    <>
        <div
          data-slot="web-session-list-shell"
          className="overflow-hidden rounded-lg border border-border bg-surface-subtle/50"
        >
          {/* 和折叠行共用高度，列表回执不应把正在编辑的网址或下方的更新卡推走。 */}
          {!hasSessions ? (
            <div className="flex min-h-12 items-center px-3 py-2">
              {!loaded && recovery ? recovery : (
                <p role="status" className="text-sm font-medium text-foreground">
                  {loaded ? "还没有登录任何网站。" : "正在读取网站列表…"}
                </p>
              )}
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2 px-3 py-2.5">
              <button
                type="button"
                aria-expanded={expanded}
                aria-controls={LIST_BODY_ID}
                aria-label={expanded ? "收起网站列表" : "展开网站列表"}
                data-slot="web-session-list-toggle"
                onClick={toggleExpanded}
                className="flex min-w-0 flex-1 items-center gap-2 rounded-control text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {expanded ? (
                  <ChevronDown
                    aria-hidden="true"
                    className="size-4 shrink-0 text-muted-foreground"
                  />
                ) : (
                  <ChevronRight
                    aria-hidden="true"
                    className="size-4 shrink-0 text-muted-foreground"
                  />
                )}
                <span className="text-sm font-medium text-foreground">
                  {sessions.length} 个网站
                </span>
                <span className="truncate text-xs text-muted-foreground">
                  已登录 {connectedCount} · 需重登 {reloginCount} · 未检查{" "}
                  {uncheckedCount}
                </span>
              </button>
              <button
                type="button"
                aria-label="刷新全部网站状态"
                data-slot="web-session-refresh-all"
                disabled={refreshProgress !== null}
                onClick={() => void refreshAllStatuses()}
                className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-control border border-border bg-surface px-2.5 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-50"
              >
                <RefreshCw
                  aria-hidden="true"
                  className={`size-3.5 ${refreshProgress ? "animate-spin" : ""}`}
                />
                {refreshProgress
                  ? `检查中 ${refreshProgress.done}/${refreshProgress.total}`
                  : "刷新状态"}
              </button>
            </div>
          )}
          <p className="border-t border-border/70 px-3 py-2 text-xs text-muted-foreground">
            {hasSessions
              ? "显示的是上次检查结果，登录可能随网站过期，需要时再刷新。"
              : "粘贴网站链接并登录，编导就能读取登录后的内容。"}
          </p>
          {hasSessions && (
            <div
              id={LIST_BODY_ID}
              data-slot="web-session-list-body"
              hidden={!expanded}
              className="max-h-[26rem] overflow-y-auto border-t border-border p-2"
            >
              <ul className="flex flex-col gap-2" data-slot="web-session-list">
                {sessions.map((s) => (
                  <li
                    key={s.domain}
                    data-slot="web-session-row"
                    data-domain={s.domain}
                    className="flex flex-col gap-2 rounded-md border border-border bg-surface px-3 py-2.5 sm:flex-row sm:items-center sm:gap-3"
                  >
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="truncate text-sm font-medium text-foreground">
                        {s.domain}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        上次登录 {formatWhen(s.lastLoginAt)}
                        {s.checkedAt
                          ? ` · 状态检查 ${formatWhen(s.checkedAt)}`
                          : " · 状态尚未检查"}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 sm:justify-end">
                      {s.loggedIn === true ? (
                        <Badge
                          variant="outline"
                          data-slot="web-session-status"
                          data-connected="true"
                          className="border-success/40 bg-success-soft text-success"
                        >
                          已登录
                        </Badge>
                      ) : s.loggedIn === false ? (
                        <Badge
                          variant="outline"
                          data-slot="web-session-status"
                          data-connected="false"
                          className="border-warning/40 bg-warning/10 text-warning"
                        >
                          需重登
                        </Badge>
                      ) : (
                        <Badge
                          variant="outline"
                          data-slot="web-session-status"
                          className="border-border bg-surface text-muted-foreground"
                        >
                          未检查
                        </Badge>
                      )}
                      <button
                        type="button"
                        data-slot="web-session-relogin"
                        disabled={
                          busy !== "idle" ||
                          pendingLogin !== null ||
                          rowBusy[s.domain]
                        }
                        onClick={() => void relogin(s.domain)}
                        className="inline-flex h-7 shrink-0 items-center rounded-control border border-border px-2 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-50"
                      >
                        重新登录
                      </button>
                      <button
                        type="button"
                        data-slot="web-session-remove"
                        disabled={rowBusy[s.domain] || (pendingLogin?.domain === s.domain && !!pendingLogin.operation)}
                        onClick={() => void remove(s.domain)}
                        className="inline-flex h-7 shrink-0 items-center rounded-control border border-destructive/40 px-2 text-xs font-medium text-destructive hover:bg-destructive/5 disabled:opacity-50"
                      >
                        移除
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <div className="flex items-center gap-2">
          <input
            type="url"
            inputMode="url"
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void login();
            }}
            placeholder="粘贴网站链接，如 https://chatgpt.com"
            data-slot="web-session-url-input"
            disabled={busy !== "idle" || pendingLogin !== null}
            className="h-8 min-w-0 flex-1 rounded-control border border-border bg-surface px-2 text-sm text-foreground placeholder:text-text-subtle focus:border-brand focus:outline-none disabled:opacity-50"
          />
          <button
            type="button"
            data-slot="web-session-login"
            disabled={!loaded || busy !== "idle" || pendingLogin !== null || !urlInput.trim()}
            onClick={() => void login()}
            className="inline-flex h-8 shrink-0 items-center rounded-control bg-brand px-3 text-xs font-medium text-brand-foreground hover:bg-brand/90 disabled:opacity-50"
          >
            {busy === "loggingIn" ? "打开窗口中…" : "登录"}
          </button>
        </div>

        {/* [T-221] 待确认登录条:登录窗保持打开,用户登好后点「我登好了」才关窗持久化(治秒关)。 */}
        {pendingLogin ? (
          <div
            data-slot="web-session-login-confirm"
            data-domain={pendingLogin.domain}
            className="flex flex-wrap items-center gap-2 rounded-md border border-brand/40 bg-brand-soft/40 px-3 py-2"
          >
            <span className="min-w-0 flex-1 text-xs text-foreground">
              在弹出的浏览器窗口里登录 <b>{pendingLogin.domain}</b>,登好后点这里 →
            </span>
            <button
              type="button"
              data-slot="web-session-login-confirm-btn"
              disabled={!!pendingLogin.operation || rowBusy[pendingLogin.domain]}
              onClick={() => void confirmLogin()}
              className="inline-flex h-7 shrink-0 items-center rounded-control bg-brand px-3 text-xs font-medium text-brand-foreground hover:bg-brand/90 disabled:opacity-50"
            >
              {pendingLogin.operation === "confirm" ? "确认中…" : "我登好了"}
            </button>
            <button
              type="button"
              data-slot="web-session-login-cancel-btn"
              disabled={!!pendingLogin.operation || rowBusy[pendingLogin.domain]}
              onClick={() => void cancelLogin()}
              className="inline-flex h-7 shrink-0 items-center rounded-control border border-border px-2 text-xs font-medium text-foreground hover:bg-surface disabled:opacity-50"
            >
              {pendingLogin.operation === "cancel" ? "取消中…" : "取消"}
            </button>
          </div>
        ) : null}

        {feedback && !needsNewView ? (
          <p
            data-slot="web-session-feedback"
            className="text-xs text-muted-foreground"
          >
            {feedback}
          </p>
        ) : null}
        {loaded && recovery}
    </>
  );
}
