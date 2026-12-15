import { isIsolatedUiPreview } from "@/features/preview/preview-mode.server";
import {ObservabilityClient} from "@/lib/observability-client";
/**
 * (creator) segment layout — the single shell wrapping every authenticated
 * CreatorOS page, and (Module 00, Task 11) the SESSION GUARD.
 *
 * Foundation §2 names this layout the place where the session cookie becomes a
 * `RequestContext`:
 *  - no / invalid session cookie → `redirect("/login?from=<pathname>")`, so an
 *    unauthenticated visitor lands on the login page and returns afterwards,
 *  - a valid cookie → derive `ctx`, render the children, and bind the Shell
 *    user profile card to the REAL identity (`displayName` / `email`) — the
 *    `userResource` shape `settings.get` will eventually serve (Settings module,
 *    Wave 1). In Wave 0 the read comes from `identity.getCurrentUser(ctx)`,
 *    which returns the same DTO shape, so the card stops importing the static
 *    fixture and renders the logged-in user.
 *
 * It owns:
 *  - the shared `AppShell`, routed by `ShellRouter` based on the current
 *    pathname,
 *  - the `@modal` parallel slot for intercepting-route overlays,
 *  - the global `OverlayController` (inside the ShellRouter island).
 *
 * Pages remain Server Components by default. The router runs in a small Client
 * island so `usePathname()` / `useSearchParams()` resolve the active nav,
 * header mode, contextual-card variant and overlay state. The user card props
 * are derived here (server) and passed down, so no auth state leaks into the
 * client island beyond the display identity.
 */

import * as React from "react";
import { redirect } from "next/navigation";

import { ShellRouter, type ShellUser } from "./shell-router";
import { WorkspaceInitializationProvider, WorkspaceInitializationBoundary } from "@/components/shell/workspace-initialization";
import { GlobalSearchHotkey } from "@/components/shell/global-search-hotkey";
import { LicenseHeartbeatBridge } from "@/components/shell/license-heartbeat-bridge";
import { DesktopUpdateBridge } from "@/components/shell/desktop-update-bridge";
import { ChannelConfigBootstrap } from "@/components/shell/channel-config-bootstrap";
// [T-530/T-534] 渠道品牌名：只读 Rust 已验证并写入加密 .license 的 runtime 投影。
import { SidebarBrandNameProvider } from "@/components/shell/sidebar";
import {
  PACKAGE_BRAND_ICON_DATA_URL,
  PACKAGE_BRAND_NAME,
} from "@/lib/package-brand";
import { readChannelRuntime } from "@/server/activation/channel-runtime.server";
import { isDesktopRuntime } from "@/server/activation/is-desktop";
import { ZeroAccountRouteGuard } from "@/components/shell/zero-account-route-guard";
import { resolveSession, currentPathname } from "@/lib/session.server";
// T-147 P5 桌面激活授权 —— 桌面态未激活/到期则弹回 /activate;web/dev 永远放行(门不触发)。
import { isActivationAllowed } from "@/lib/activation-gate.server";
import { createServerClient } from "@/lib/contract-client.server";
import type { NotificationsViewModel } from "@/fixtures/selectors";
import type { RequestContext } from "@creatoros/contract";

interface CreatorLayoutProps {
  readonly children: React.ReactNode;
  readonly modal: React.ReactNode;
}

// G1 — the REAL Shell notifications read. The (creator) layout (an RSC) calls
// `GET /notifications` via the server contract client under the request ctx and
// projects the NotificationResource[] into the `NotificationsViewModel` the
// popover consumes (read = readAt !== null). Threaded down through the Shell so
// the bell + unread badge reflect real server state.
async function loadNotifications(
  ctx: RequestContext,
): Promise<NotificationsViewModel> {
  const items = (await createServerClient(ctx).listNotifications({
    params: undefined,
    query: { page: 1, pageSize: 20 },
    body: undefined,
  })) as unknown as ReadonlyArray<{
    id: string;
    title: string;
    body: string;
    notificationType: string;
    readAt: string | null;
    createdAt: string;
  }>;
  const views = items.map((n) => ({
    id: n.id,
    title: n.title,
    body: n.body,
    type: n.notificationType,
    read: n.readAt !== null,
    createdAt: n.createdAt,
  }));
  return {
    items: views,
    unreadCount: views.filter((v) => !v.read).length,
  };
}

function initialsFromName(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0]!.slice(0, 1).toUpperCase();
  return `${parts[0]!.charAt(0)}${parts[parts.length - 1]!.charAt(0)}`.toUpperCase();
}

export default async function CreatorLayout({
  children,
  modal,
}: CreatorLayoutProps) {
  const session = await resolveSession();
  if (!session) {
    const pathname = await currentPathname();
    redirect(`/login?from=${encodeURIComponent(pathname)}`);
  }

  // T-147 P5 — 一机一码激活门。**只桌面壳(CREATOROS_DESKTOP=1)拦**:未激活/年卡到期/超离线
  // 宽限 → 弹回 /activate。web/dev 恒放行(isActivationAllowed 内 isDesktopRuntime=false 硬短路,
  // 不启激活校验、不联网)——web 绝不被卡。放在 session 之后:先有本机用户再谈授权。
  if (!(await isActivationAllowed())) {
    redirect("/activate");
  }

  // Real identity for the Shell user card (Shell §4 row, Module = Identity).
  // The brand mark + unread dot stay intentionally inert (decorative); only the
  // user profile card is lifted to a real read. `planLabel` is a fixed display
  // string — no billing/plan entity exists in Wave 0.
  const user: ShellUser = {
    displayName: session.user.displayName,
    email: session.user.email,
    planLabel: "个人版",
    initials: initialsFromName(session.user.displayName),
  };

  // [T-332 S4 / T-348 / T-1023] 0 号全局引导守卫:该 user 名下没有任何 active 平台账号 →
  // per-account 创作域页面整页替换为绑定引导(壳/侧栏保留);账号管理/设置等 user 级
  // 页面放行(白名单),否则用户没入口去绑号。
  //   [T-348] **首页 `/` 现在也放行**:首页承接完整引导流(OnboardingCard,绑号=高亮
  //   第一步),不再被守卫盖成光秃秃「去绑定」页;首页的 per-account 读降级由 page.tsx
  //   自己 catch(AccountRequiredError → 诚实空 dashboard)。白名单判定见 isZeroAccountAllowedPath。
  // 判定读 accounts.list(user 级读,不需要当前号);读失败 fail-open 照常渲染 children ——
  // 守卫是引导,不是安全门(安全边界在 backend strict 门),绝不能因一次读失败把整个 app 锁死。
  // [T-909] 激活门通过后，路径、账号守卫、通知和渠道品牌互不依赖，必须并行读取。
  // 原实现四段串行 await，会把每一段延迟相加并阻塞所有页面/账号切换。
  const [hasActiveAccount, notifications, channelRuntime] =
    await Promise.all([
      (async () => {
        try {
          const accounts = (await createServerClient(session.ctx).listAccounts({
            params: undefined,
            query: { page: 1, pageSize: 100 },
            body: undefined,
          })) as unknown as ReadonlyArray<{
            status: "active" | "archived";
          }>;
          return (accounts ?? []).some((a) => a.status === "active");
        } catch {
          return true; // fail-open:读失败不误锁
        }
      })(),
      loadNotifications(session.ctx).catch(
        (): NotificationsViewModel => ({ items: [], unreadCount: 0 }),
      ),
      readChannelRuntime().catch(() => null),
    ]);

  // [T-530/T-534] 渠道品牌名只从已验证加密 runtime 读取。
  // 读失败/未激活/未配置 → runtime 为 null，Sidebar 使用构建期包品牌；Growth 已验签
  // brandName 到位后优先覆盖名称。业务链接仍保持 null 不回退，不能把包级品牌兜底误扩成链接兜底。
  const brandName = channelRuntime?.brandName ?? null;
  const bugFeedbackUrl = channelRuntime?.bugFeedbackUrl ?? null;

  return (
    <>
    <ObservabilityClient />
      {/* [T-051 2c] ⌘K 全局热键 → /search(让 TopHeader 的 kbd 提示言行一致)。 */}
      <GlobalSearchHotkey />
      {/* [T-372 L3] 授权心跳桥:Rust 心跳(内测 60min/买断 30d)判定 licensed=false 时
          立即跳激活页(内测到期/超宽限/吊销即时生效);web 下零副作用(封装内短路)。 */}
      <LicenseHeartbeatBridge />
      {/* [T-257] 外链处理已上移到根 layout(app/layout.tsx),覆盖 (creator) 外的页面;此处不再重复挂,避免双监听外链开两次。 */}
      {/* [T-530] 品牌名经 Provider 注入(server → client 只读;props 链被 ShellRouter
          隔断,沿 CurrentProjectProvider 同款上下文注入模式)。 */}
      <WorkspaceInitializationProvider initialScope={{groupId:session.ctx.groupId??null,accountId:session.ctx.groupId?null:session.ctx.accountId??null}}>
      {/* 后台核对等待真实workspace ready，不阻导航；设置页仅订阅同一owner结果。 */}
      {isDesktopRuntime(process.env) ? <ChannelConfigBootstrap /> : null}
      {isDesktopRuntime(process.env) ? <DesktopUpdateBridge /> : null}
      <SidebarBrandNameProvider
        brandName={brandName}
        bugFeedbackUrl={bugFeedbackUrl}
        packageBrandName={PACKAGE_BRAND_NAME}
        packageBrandIconDataUrl={PACKAGE_BRAND_ICON_DATA_URL}
      >
        <ShellRouter user={user} notifications={notifications} previewMode={isIsolatedUiPreview()}>
          {/* [T-332 S4] 0 号 → per-account 页面整页绑定引导(不渲染 children,防各页
              读 per-account op 撞 AccountRequiredError 的裸错;白名单页照常)。 */}
          <ZeroAccountRouteGuard hasActiveAccount={hasActiveAccount || Boolean(session.ctx.groupId)}>{children}</ZeroAccountRouteGuard>
        </ShellRouter>
      </SidebarBrandNameProvider>
      {/* The @modal parallel slot renders intercepting-route overlays
          (currently `/projects/new`). It is rendered above the AppShell
          so the dialog appears above the page chrome. */}
      <WorkspaceInitializationBoundary surface="overlay">{modal}</WorkspaceInitializationBoundary>
      </WorkspaceInitializationProvider>
    </>
  );
}
