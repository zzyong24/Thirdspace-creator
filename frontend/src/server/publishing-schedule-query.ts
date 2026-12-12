import "server-only";
import type { RequestContext } from "@creatoros/contract";
import { createServerClient } from "@/lib/contract-client.server";
import { getPublishingScheduleProjection } from "@/server/persistence-client";
import type { PublishingScheduleProjection } from "./publishing-schedule-projection";
import {
  strictWorkspaceQueryFromSearch,
  workspaceMatchesQuery,
  type GroupWorkspace,
} from "@/features/group-workspace/workspace-query";
import { isPublished } from "@/features/publishing-center/publishing-metrics";
import {
  scopeGroupPublishingProjection,
  trendInPeriod,
  unavailableGroupPublishingProjection,
} from "@/features/publishing-center/publishing-group-scope";

type Search = Record<string, string | string[] | undefined>;

async function readWorkspace(ctx: RequestContext, search: Search): Promise<GroupWorkspace | null> {
  if (!ctx.groupId) return null;
  // 不能把校验失败的筛选字段静默丢掉，否则范围会扩大到全组。
  const query = strictWorkspaceQueryFromSearch({ ...search, accountId: search.accountId ?? ctx.accountId ?? undefined });
  if (!query || (ctx.accountId && query.accountId !== ctx.accountId)) return null;
  const { workspace } = await createServerClient(ctx).getGroupWorkspace({
    params: { groupId: ctx.groupId },
    query,
    body: undefined,
  });
  return workspaceMatchesQuery(workspace, ctx.groupId, query) ? workspace : null;
}

// 仓储按最近 N 个采样日取数，多取前一天作为差分基线。查询历史范围时也要跨过其后的采样日。
function trendDays(workspace: GroupWorkspace) {
  const start = Date.parse(workspace.startDate + "T00:00:00+08:00");
  let end = Date.parse(workspace.endDate + "T00:00:00+08:00");
  for (const stamp of [workspace.generatedAt, workspace.latestCapturedAt]) {
    if (stamp && Number.isFinite(Date.parse(stamp))) end = Math.max(end, Date.parse(stamp));
  }
  return Math.floor((end - start) / 86400000) + 1;
}

export async function queryPublishingSchedule(ctx: RequestContext, search: Search) {
  const month = typeof search.month === "string" ? search.month : undefined;
  if (!ctx.groupId) return { projection: await getPublishingScheduleProjection(ctx, month), workspace: null };
  const [base, workspace] = await Promise.all([
    getPublishingScheduleProjection(ctx, month, { deferGroupTrend: true }),
    readWorkspace(ctx, search).catch(() => null),
  ]);
  if (!workspace) return { projection: unavailableGroupPublishingProjection(base), workspace: null };

  const projection: PublishingScheduleProjection = scopeGroupPublishingProjection(base, { workspace });
  const videoIds = projection.performance.publications
    .filter((row) => isPublished(row) && row.metricKind === "views")
    .map((row) => row.id);
  if (base.readGroupTrend && videoIds.length) {
    try {
      const trend = await base.readGroupTrend(videoIds, trendDays(workspace));
      projection.performance = { ...projection.performance, trend: trendInPeriod(trend, workspace) };
    } catch {
      projection.performance = {
        ...projection.performance,
        trend: [],
        warnings: [...new Set([...(projection.performance.warnings ?? []), "每日新增播放暂时无法读取。"])],
      };
    }
  }
  return { projection, workspace };
}
