import type { PublishingScheduleProjection } from "@/server/publishing-schedule-projection";
import { platformName, type GroupWorkspace } from "@/features/group-workspace/workspace-query";
import { workspaceMetricDefinitions, workspaceMetricKinds } from "@/features/group-workspace/platform-metrics";
import type { PublishingCenterViewModel } from "./publishing-center-page";
import {
  coverageTime,
  formatCount,
  isPublished,
  metricCard,
  publicationMetricKind,
  topByMetric,
  units,
} from "./publishing-metrics";

const fmt = (n: number | null | undefined) => (n == null ? "—" : n.toLocaleString("zh-CN"));
type Trend = PublishingCenterViewModel["trend"];

export function trendInPeriod(trend: Trend, workspace: GroupWorkspace) {
  return trend.filter((point) => point.label >= workspace.startDate && point.label <= workspace.endDate);
}

/** 范围未知时不把任何平台数据传给客户端，已授权的组创作计划仍可用。 */
export function unavailableGroupPublishingProjection({
  calendar,
}: PublishingScheduleProjection): PublishingScheduleProjection {
  return {
    performance: {
      kind: "publishing-center",
      scenario: "error",
      loading: false,
      error: {
        code: "publishing_scope_unavailable",
        message: "暂时无法核实发布范围，请检查筛选条件或刷新后重试。",
      },
      publications: [],
      metrics: [],
      topContent: [],
      trend: [],
      platformComparison: [],
      contentTypeTabs: [],
      pagination: { currentPage: 1, totalPages: 1 },
    },
    calendar:
      calendar.state === "ready"
        ? {
            ...calendar,
            viewModel: { ...calendar.viewModel, publications: [], publicationsUnavailable: true },
          }
        : calendar,
  };
}

/** SEMANTIC_BOUNDARY_ALLOW: 对已授权记录落实所选平台、账号与北京时间范围，不推断内容关联。 */
export function scopeGroupPublishingProjection(
  projection: PublishingScheduleProjection,
  { workspace: w }: { workspace: GroupWorkspace; dataOverview?: { trend: Trend } },
): PublishingScheduleProjection {
  const { calendar, performance: base } = projection;
  const start = Date.parse(`${w.startDate}T00:00:00+08:00`);
  const end = Date.parse(`${w.endDate}T00:00:00+08:00`) + 86400000;
  if (!(start < end) || (calendar.state === "ready" && calendar.viewModel.groupId !== w.groupId)) {
    return unavailableGroupPublishingProjection(projection);
  }
  const accounts = new Map(w.accounts.map((account) => [account.id, account]));
  const rows = base.publications
    .filter(
      (row) =>
        (!w.platform || row.platform === w.platform) &&
        (!w.accountId || row.accountId === w.accountId) &&
        Date.parse(row.publishedAt) >= start &&
        Date.parse(row.publishedAt) < end,
    )
    .map((row) => {
      const metricKind = publicationMetricKind(row.platform);
      return {
        ...row,
        metricKind,
        platformLabel: platformName(row.platform),
        accountName: accounts.get(row.accountId ?? "")?.name ?? row.accountName,
        views: row.metricValue == null ? "—" : `${formatCount(row.metricValue)} ${units[metricKind]}`,
        engagementLabel: `点赞 ${fmt(row.likes)} · 评论 ${fmt(row.comments)} · 分享 ${fmt(row.shares)}`,
      };
    });
  const rowById = new Map(rows.map((row) => [row.id, row]));
  const kinds = workspaceMetricKinds(w);
  const metrics = [
    ...kinds.map((kind) =>
      metricCard(
        `pubc-total-${kind === "views" ? "plays" : kind}`,
        workspaceMetricDefinitions[kind].label,
        fmt(kind === "views" ? w.videoViews : kind === "reads" ? w.articleReads : w.browseViews),
      ),
    ),
    metricCard("pubc-published-count", "期间已发布（条）", fmt(w.publicationCount), "neutral"),
    metricCard("pubc-content-count", "期间内容（期）", fmt(w.contentCount), "neutral"),
  ];
  // 同步调用仅在全组没有任何发布被滤掉且全部为可比视频时保留原序列。
  // 正式组页面在服务端按所选发布 ID 重查日增量。首页摘要不提供该序列。
  const sameScope =
    !w.accountId &&
    !w.platform &&
    rows.length > 0 &&
    rows.length === base.publications.length &&
    rows.every((row) => isPublished(row) && row.metricKind === "views");
  const performance: PublishingCenterViewModel = {
    ...base,
    publications: rows,
    metrics,
    showVideoCharts: kinds.some((kind) => kind === "views"),
    // 账号组筛选栏已展示作品覆盖情况，发布区只补充采集时间和榜单口径。
    coverage: [coverageTime(w.latestCapturedAt), "热门内容只统计有指标的发布记录"]
      .filter(Boolean)
      .join(" · "),
    contentTypeTabs: (base.contentTypeTabs ?? []).map((tab) => ({
      ...tab,
      count: rows.filter((row) => tab.id === "all" || row.contentType === tab.id).length,
    })),
    platformComparison: w.platforms
      .filter(
        (p) =>
          p.views !== null &&
          publicationMetricKind(p.platform) === "views" &&
          (!w.platform || p.platform === w.platform),
      )
      .map((p) => ({
        platform: p.platform,
        platformLabel: platformName(p.platform),
        share: p.views!,
        views: fmt(p.views),
      }))
      .sort((a, b) => b.share - a.share),
    trend: sameScope ? trendInPeriod(base.trend, w) : [],
    topContent: topByMetric(rows),
  };
  if (calendar.state !== "ready") return { performance, calendar };
  const vm = calendar.viewModel;
  const known = new Set(base.publications.map((row) => row.id));
  const unresolved = vm.publications.some((pub) => !known.has(pub.id));
  return {
    performance,
    calendar: {
      ...calendar,
      viewModel: {
        ...vm,
        publicationsUnavailable: vm.publicationsUnavailable || unresolved,
        publications: vm.publications.flatMap((pub) => {
          const row = rowById.get(pub.id);
          return row ? [{ ...pub, platformLabel: row.platformLabel, views: row.views }] : [];
        }),
      },
    },
  };
}
