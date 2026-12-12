import Link from "next/link";
import { PreviewSamples } from "@/features/preview/preview-samples";
import { hasPreviewSamples } from "@/features/preview/preview-mode.server";
import { PublishingCenterPage } from "@/features/publishing-center/publishing-center-page";
import { ContentCalendarView } from "@/features/content-calendar/content-calendar-view";
import { ErrorState } from "@/components/state/page-state";
import { resolveSession } from "@/lib/session.server";
import { ZeroAccountGuidance } from "@/components/shell/zero-account-guidance";
import { queryPublishingSchedule } from "@/server/publishing-schedule-query";
import { GroupWorkspaceFilters } from "@/features/group-workspace/group-workspace-filters";

export default async function PublishingCenterRoutePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await resolveSession();
  // T-595：旧 hidden URL 参数只做兼容吞掉，不参与下游筛选。
  const params = await searchParams;

  if (!session) {
    // No session (the (creator) layout guard redirects on a real request).
    return <PublishingCenterPage />;
  }

  // [T-353] 未选号(含 0 号)= 引导态(T-332 §4.2):本页 per-account 读会撞 S2 strict 门
  // (AccountRequiredError → 整页错误边界)。layout 的零账号守卫只在首次渲染判定(App Router
  // 客户端导航不重渲 layout),故页面自兜:ctx 无选中号 → 渲绑定引导,不发注定失败的读。
  if (!session.ctx.groupId && !session.ctx.accountId) {
    return <ZeroAccountGuidance />;
  }

  const { projection, workspace } = await queryPublishingSchedule(session.ctx, params);
  const resetHref = projection.calendar.state === "ready"
    ? `/publishing?month=${encodeURIComponent(projection.calendar.viewModel.month)}`
    : "/publishing";
  // 仅显式重置才允许清掉筛选。保留重复值，避免预取或翻月时把无效筛选扩大为全组。
  const calendarQuery = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (typeof value === "string") calendarQuery.append(key, value);
    else if (Array.isArray(value)) for (const item of value) calendarQuery.append(key, item);
  }
  const calendar =
    projection.calendar.state === "ready" ? (
      <ContentCalendarView
        key={session.ctx.groupId ?? session.ctx.accountId}
        viewModel={projection.calendar.viewModel}
        navigationQuery={calendarQuery.toString()}
      />
    ) : (
      <ErrorState
        error={{
          code: "calendar_unavailable",
          message: "内容日历暂时不可用，请稍后重试。",
        }}
      />
    );
  const preview =
    hasPreviewSamples(session.ctx.groupId) &&
    !projection.performance.error &&
    projection.performance.publications.length === 0;
  const content = (
    <PublishingCenterPage
      showPageHeading={!preview}
      viewModel={projection.performance}
      calendar={calendar}
      filters={workspace ? <GroupWorkspaceFilters workspace={workspace} /> : session.ctx.groupId ? (
        <Link href={resetHref} prefetch={false} className="self-start text-sm font-medium text-brand underline underline-offset-4">
          重置筛选
        </Link>
      ) : undefined}
      groupMode={Boolean(session.ctx.groupId)}
      navigationQuery={
        workspace
          ? new URLSearchParams({
              startDate: workspace.startDate,
              endDate: workspace.endDate,
              ...(workspace.platform ? { platform: workspace.platform } : {}),
              ...(workspace.accountId ? { accountId: workspace.accountId } : {}),
            }).toString()
          : undefined
      }
    />
  );
  return preview ? (
    <main data-page="preview-publishing" className="flex min-w-0 flex-col gap-5">
      <header>
        <h1 className="text-2xl font-semibold">发布中心</h1>
      </header>
      <PreviewSamples kind="publishing" />
      <details data-slot="preview-real-data">
        <summary>打开实际内容日历、筛选与发布记录</summary>
        {content}
      </details>
    </main>
  ) : (
    content
  );
}
