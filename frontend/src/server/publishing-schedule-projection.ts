import "server-only";
import { readCachedPageValue } from "@/lib/page-read-cache.server";

import type { RequestContext } from "@creatoros/contract";
import type { ContentCalendarService } from "@creatoros/backend/modules/content-calendar";
import { calendarMonthWindow, normalizeMonth } from "@/features/content-calendar/calendar-month";
import { readCalendarEntries } from "@/features/content-calendar/calendar-entries";
import {
  accountRail,
  isPublished,
  publicationMetricKind,
  publicationMetrics,
} from "@/features/publishing-center/publishing-metrics";
import type { ProjectsService } from "@creatoros/backend/modules/projects";
import type { PublishingService } from "@creatoros/backend/modules/publishing";
import type { AnalyticsService } from "@creatoros/backend/modules/analytics";
import type { ContentCalendarViewModel } from "@/features/content-calendar/content-calendar-page";
import type {
  PublicationRow,
  PublishingCenterViewModel,
} from "@/features/publishing-center/publishing-center-page";

export interface PublishingScheduleProjection {
  calendar:
    | { state: "ready"; viewModel: ContentCalendarViewModel; error: null }
    | { state: "error"; viewModel: null; error: Error };
  performance: PublishingCenterViewModel;
  /** 只留在服务端，用本次请求及已经授权的发布 ID 查询逐日增量。 */
  readGroupTrend?: (publicationIds: string[], days: number) => Promise<PublishingCenterViewModel["trend"]>;
}

export interface PublishingScheduleProjectionDeps {
  calendar: ContentCalendarService;
  projects: ProjectsService;
  publishing: PublishingService;
  analytics: AnalyticsService;
  /** 仅展示投影使用；日历与时区每次读取。 */
  readRevision?: () => Promise<string>;
}

const PLATFORM_LABELS: Record<string, string> = {
  youtube: "YouTube",
  bilibili: "哔哩哔哩",
  douyin: "抖音",
  kuaishou: "快手",
  xiaohongshu: "小红书",
  wechatOfficial: "公众号",
  wechatOfficialAccount: "公众号",
  wechatVideo: "视频号",
  x: "X",
};
const STATUS_LABELS: Record<PublicationRow["status"], string> = {
  published: "已发布",
  scheduled: "排期中",
  draft: "草稿",
  removed: "已下架",
};
const CONTENT_TABS = [
  { id: "all", label: "全部" },
  { id: "video", label: "视频" },
  { id: "image", label: "图文" },
  { id: "audio", label: "音频" },
] as const;

function platformLabel(platform: string): string {
  return PLATFORM_LABELS[platform] ?? platform;
}

function mapStatus(status: string): PublicationRow["status"] {
  if (status === "published" || status === "scheduled" || status === "draft" || status === "removed") {
    return status;
  }
  return status === "scheduling" || status === "publishing" ? "scheduled" : "draft";
}

function mapContentType(contentType: string): PublicationRow["contentType"] {
  if (contentType === "image" || contentType === "imageText" || contentType === "article") {
    return "image";
  }
  return contentType === "audio" || contentType === "podcast" ? "audio" : "video";
}

function createDateFormatter(timeZone: string) {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return (instant: string): string => {
    const parts = formatter.formatToParts(new Date(instant));
    const value = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? "";
    return `${value("year")}-${value("month")}-${value("day")}`;
  };
}

function errorPerformance(message: string): PublishingCenterViewModel {
  return {
    scenario: "error",
    kind: "publishing-center",
    loading: false,
    error: { code: "publishing_projection_failed", message },
    contentTypeTabs: [],
    publications: [],
    metrics: [],
    platformComparison: [],
    trend: [],
    topContent: [],
    pagination: { currentPage: 1, totalPages: 1 },
  };
}

/**
 * T-599 发布中心服务端批量投影。项目、outputs、publications、revisions、
 * analytics 各至多一次调用；不会随行数产生 N+1。
 */
export async function buildPublishingScheduleProjection(
  deps: PublishingScheduleProjectionDeps,
  ctx: RequestContext,
  monthParam?: string,
  options: { deferGroupTrend?: boolean } = {},
): Promise<PublishingScheduleProjection> {
  const accountId = ctx.accountId ?? null;
  const deferGroupTrend = Boolean(ctx.groupId && options.deferGroupTrend);
  if (!ctx.groupId && !accountId) {
    throw new Error("AccountRequiredError: publishing schedule requires account");
  }

  let calendarContext: Awaited<ReturnType<ContentCalendarService["getCalendarRequestContext"]>> | null = null;
  let contextError: Error | null = null;
  try {
    calendarContext = await deps.calendar.getCalendarRequestContext(ctx);
  } catch (error) {
    contextError = error instanceof Error ? error : new Error("读取日历上下文失败");
  }

  const dateInTimezone = createDateFormatter(calendarContext?.effectiveTimezone ?? "UTC");
  const month = normalizeMonth(monthParam) ?? calendarContext?.today.slice(0, 7) ?? "1970-01";
  const window = calendarMonthWindow(month);
  const calendarEntriesPromise = calendarContext
    ? readCalendarEntries(500, (page) =>
        ctx.groupId
          ? deps.calendar.listGroupCalendar(ctx, ctx.groupId, window, page)
          : deps.calendar.listCalendar(ctx, accountId!, window, page),
      )
    : Promise.reject(contextError ?? new Error("日历上下文不可用"));

  let sharedProjects: Array<{ id: string; title: string; schedulable?: boolean }> | null = null;
  const readPerformance = async () => {
    const creativeContext = ctx.groupId ? { ...ctx, accountId: null, membershipVersion: undefined } : ctx;
    const projects = (await deps.projects.listProjectsForComposition(creativeContext)).map(
      ({ id, title, status, source, currentStage }) => ({
        id,
        title,
        schedulable:
          status !== "archived" && status !== "completed" && source !== "imported" && currentStage !== "review",
      }),
    );
    sharedProjects = projects;
    const projectById = new Map(projects.map((project) => [project.id, project]));
    const outputs = await deps.projects.listOutputRefsByProjects(
      creativeContext,
      projects.map((project) => project.id),
    );
    const outputById = new Map(outputs.map((output) => [output.outputId, output]));
    const publications = await deps.publishing.listPublicationsByOutputIds(
      ctx,
      outputs.map((output) => output.outputId),
    );
    const publicationIds = publications.map((publication) => publication.id);
    const videoIds = publications
      .filter(
        (publication) =>
          publicationMetricKind(publication.platform) === "views" &&
          (!ctx.groupId ||
            (publication.status === "published" &&
              publication.publishedAt &&
              !publication.hiddenAt &&
              !publication.removedAt)),
      )
      .map((publication) => publication.id);
    const [revisionResult, snapshotResult, dailyTrendResult] = await Promise.allSettled([
      deps.publishing.listCurrentRevisionSummariesByPublicationIds(ctx, publicationIds),
      deps.analytics.listLatestSnapshotsByPublicationIds(ctx, publicationIds),
      !deferGroupTrend && videoIds.length
        ? deps.analytics.getDailyPlayTrend(ctx, {
            publicationIds: videoIds,
            days: 7,
          })
        : Promise.resolve([]),
    ]);
    const revisions = revisionResult.status === "fulfilled" ? revisionResult.value : [];
    const snapshots = snapshotResult.status === "fulfilled" ? snapshotResult.value : [];
    const dailyPlayTrend =
      dailyTrendResult.status === "fulfilled"
        ? dailyTrendResult.value.map((point) => ({
            label: point.day,
            value: point.plays,
          }))
        : [];
    const warnings = [
      ...(revisionResult.status === "rejected" ? ["版本信息暂时无法读取，先显示作品标题。"] : []),
      ...(snapshotResult.status === "rejected" ? ["部分作品指标暂时无法读取。"] : []),
      ...(dailyTrendResult.status === "rejected" ? ["每日新增播放暂时无法读取。"] : []),
    ];
    const failure = [revisionResult, snapshotResult, dailyTrendResult].find(
      (result) => result.status === "rejected",
    );
    const projectionError = failure
      ? failure.reason instanceof Error
        ? failure.reason
        : new Error("发布表现暂时不可用")
      : null;
    const revisionByPublication = new Map(revisions.map((revision) => [revision.publicationId, revision]));
    const snapshotByPublication = new Map(snapshots.map((snapshot) => [snapshot.publicationId, snapshot]));

    const rows: PublicationRow[] = [];
    for (const publication of publications) {
      const output = outputById.get(publication.contentOutputId);
      if (!output) continue;
      const project = projectById.get(output.projectId);
      if (!project) continue;
      const revision = revisionByPublication.get(publication.id);
      const status = mapStatus(publication.status);
      const when = publication.publishedAt ?? publication.scheduledAt ?? publication.createdAt;
      const title = revision?.title?.trim() || output.title || platformLabel(publication.platform);
      rows.push({
        id: publication.id,
        accountId: publication.accountId ?? null,
        accountName: publication.accountReference ?? undefined,
        revisionId: publication.currentRevisionId,
        ...publicationMetrics(publication.platform, snapshotByPublication.get(publication.id)),
        snapshotUnavailable: snapshotResult.status === "rejected",
        removedAt: publication.removedAt,
        dateKind: publication.publishedAt ? "published" : publication.scheduledAt ? "scheduled" : "created",
        contentTitle: title,
        projectId: project.id,
        projectTitle: project.title,
        contentType: mapContentType(output.contentType),
        platform: publication.platform,
        platformLabel: platformLabel(publication.platform),
        publishedAt: when,
        publishedAtLabel: calendarContext ? dateInTimezone(when) : when.slice(0, 10),
        status,
        statusLabel:
          ({ failed: "发布失败", publishing: "发布中", scheduling: "排期中" } as Record<string, string>)[
            publication.status
          ] ?? STATUS_LABELS[status],
        hidden: publication.hiddenAt != null,
        thumbnailToken: `pub-${publication.id}`,
        coverAssetId: revision?.coverAssetId ?? null,
      });
    }
    rows.sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
    const rail = accountRail(rows, dailyPlayTrend);
    return {
      projects,
      rows,
      rail,
      projectionError,
      warnings,
      contentTypeTabs: CONTENT_TABS.map((tab) => ({
        ...tab,
        count: tab.id === "all" ? rows.length : rows.filter((row) => row.contentType === tab.id).length,
      })),
    };
  };
  const performancePromise =
    deps.readRevision && calendarContext
      ? readCachedPageValue({
          ctx,
          key: [
            "projection",
            "publishing-performance",
            calendarContext.effectiveTimezone,
            calendarContext.today,
            deferGroupTrend,
          ],
          readRevision: deps.readRevision,
          read: readPerformance,
          isCacheable: (value) => !value.projectionError,
          maxAgeMs: 30_000,
        })
      : readPerformance();

  const [calendarResult, performanceResult, cadenceResult] = await Promise.allSettled([
    calendarEntriesPromise,
    performancePromise,
    ctx.groupId
      ? deps.calendar.getGroupCadence({ ...ctx, accountId: null, membershipVersion: undefined }, ctx.groupId)
      : Promise.resolve(null),
  ]);

  // 辅助查询失败仅标记受影响的指标。发布、账号、平台与日期仍来自授权的发布记录。
  const result = performanceResult.status === "fulfilled" ? performanceResult.value : null;
  const performance: PublishingCenterViewModel = result
    ? {
        scenario: result.projectionError ? "error" : "default",
        kind: "publishing-center",
        loading: false,
        error: result.projectionError
          ? { code: "publishing_partial", message: result.projectionError.message }
          : null,
        warnings: result.warnings,
        contentTypeTabs: result.contentTypeTabs,
        publications: result.rows,
        ...result.rail,
        pagination: { currentPage: 1, totalPages: 1 },
      }
    : errorPerformance("发布记录暂时无法核实，请稍后重试。");

  // 有界展示缓存仅保存上面的数据，不缓存请求上下文或方法。
  const readGroupTrend =
    ctx.groupId && result
      ? async (publicationIds: string[], days: number) => {
          const allowed = new Set(
            result.rows.filter((row) => isPublished(row) && row.metricKind === "views").map((row) => row.id),
          );
          if (!publicationIds.length) return [];
          if (!publicationIds.every((id) => allowed.has(id))) throw new Error("无法核实发布范围");
          const read = async () => {
            const points = await deps.analytics.getDailyPlayTrend(ctx, { publicationIds, days });
            return points.map((point) => ({ label: point.day, value: point.plays }));
          };
          return deps.readRevision
            ? readCachedPageValue({
                ctx,
                read,
                readRevision: deps.readRevision,
                key: ["projection", "publishing-group-trend", publicationIds, days],
                maxAgeMs: 30_000,
                isCacheable: () => true,
              })
            : read();
        }
      : undefined;

  if (!calendarContext || calendarResult.status === "rejected") {
    const reason = calendarResult.status === "rejected" ? calendarResult.reason : contextError;
    return {
      calendar: {
        state: "error",
        viewModel: null,
        error: reason instanceof Error ? reason : new Error("内容日历暂时不可用"),
      },
      performance,
      readGroupTrend,
    };
  }

  const publishedRows = (performanceResult.status === "fulfilled" ? performanceResult.value.rows : []).filter(
    (row) =>
      Boolean(row.publishedAt) &&
      row.publishedAt.slice(0, 7) !== "" &&
      row.status !== "draft" &&
      row.status !== "scheduled",
  );
  const { entries, entriesIncomplete } = calendarResult.value;
  return {
    calendar: {
      state: "ready",
      error: null,
      viewModel: {
        accountId,
        groupId: ctx.groupId ?? null,
        accounts: [],
        month,
        referenceDateKey: calendarContext.today,
        publications: publishedRows
          .filter((row) => dateInTimezone(row.publishedAt).slice(0, 7) === month)
          .map((row) => ({
            id: row.id,
            dateKey: dateInTimezone(row.publishedAt),
            title: row.contentTitle,
            projectId: row.projectId ?? null,
            platformLabel: row.platformLabel,
            views: row.views,
            coverAssetId: row.coverAssetId ?? null,
          })),
        entries,
        entriesIncomplete,
        projects: (performanceResult.status === "fulfilled"
          ? performanceResult.value.projects
          : (sharedProjects ?? [])
        ).map((project) => ({
          id: project.id,
          title: project.title,
          schedulable: project.schedulable,
        })),
        publicationsUnavailable: performanceResult.status === "rejected",
        cadence: cadenceResult.status === "fulfilled" ? cadenceResult.value : null,
        cadenceUnavailable: cadenceResult.status === "rejected",
        attainment: null,
        window,
      },
    },
    performance,
    readGroupTrend,
  };
}
