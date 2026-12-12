import { formatLocalDay } from "@/lib/date-time";
import "server-only";
import { publicationVisualNoteSchema } from "@creatoros/contract";

import { client as defaultClient } from "@/lib/contract-client.server";
import { accountRail, publicationMetrics } from "./publishing-metrics";
import type {
  PublicationContentType,
  PublicationRow,
  PublishingCenterViewModel,
} from "./publishing-center-page";

/** 兼容单账号月历的契约读取路径。与发布中心批量查询复用指标、总卡和榜单。 */
// Minimal structural DTOs — the contract client returns parsed resources; we
// only read the fields we map, so a narrow shape keeps the helper decoupled.
interface ProjectDto {
  readonly id: string;
  readonly title: string;
}

interface ContentOutputDto {
  readonly id: string;
  readonly projectId: string;
  readonly title: string;
  readonly contentType: string;
}

interface PublicationDto {
  readonly id: string;
  readonly contentOutputId: string;
  readonly platform: string;
  readonly status: string;
  readonly currentRevisionId: string;
  readonly scheduledAt: string | null;
  readonly publishedAt: string | null;
  readonly removedAt: string | null;
  // [T-073] 平台侧可见性(非空 = 抖音端「仅自己可见/已隐藏」;列表默认过滤)。
  readonly hiddenAt: string | null;
  readonly createdAt: string;
}

interface PublicationRevisionDto {
  readonly platformSettings?: Record<string, unknown>;
  readonly id: string;
  readonly title: string;
  readonly revisionNumber: number;
  // [T-078] 作品封面(采集回填 / 用户手选);null = 无封面 → 渐变占位。
  readonly coverAssetId?: string | null;
}

interface MetricSnapshotDto {
  readonly id: string;
  readonly publicationId: string;
  readonly capturedAt: string;
  readonly rawMetrics: Record<string, unknown>;
}

export interface PublishingCenterDataClient {
  listProjects(input: {
    params: undefined;
    query: { page: number; pageSize: number };
    body: undefined;
  }): Promise<unknown>;
  listOutputs(input: { params: { projectId: string }; query: undefined; body: undefined }): Promise<unknown>;
  listPublications(input: {
    params: { outputId: string };
    query: { page: number; pageSize: number };
    body: undefined;
  }): Promise<unknown>;
  listPublicationRevisions(input: {
    params: { publicationId: string };
    query: { page: number; pageSize: number };
    body: undefined;
  }): Promise<unknown>;
  getPublicationAnalytics(input: {
    params: { publicationId: string };
    query: { page: number; pageSize: number };
    body: undefined;
  }): Promise<unknown>;
}

const PLATFORM_LABELS: Record<string, string> = {
  youtube: "YouTube",
  bilibili: "哔哩哔哩",
  douyin: "抖音",
  xiaohongshu: "小红书",
  wechatOfficial: "公众号",
  wechatOfficialAccount: "公众号",
  kuaishou: "快手",
  wechatVideo: "微信视频号",
  x: "X",
};

const STATUS_LABELS: Record<PublicationRow["status"], string> = {
  published: "已发布",
  scheduled: "排期中",
  draft: "草稿",
  removed: "已下架",
};

const CONTENT_TYPE_TABS = [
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
  // Publishing's own lifecycle statuses (e.g. "publishing"/"failed") collapse to
  // the nearest table bucket; an unknown value renders as a draft so the row is
  // honest about being not-yet-published rather than claiming "已发布".
  if (status === "scheduling") return "scheduled";
  if (status === "publishing") return "scheduled";
  return "draft";
}

function mapContentType(contentType: string): PublicationContentType {
  if (contentType === "image" || contentType === "imageText" || contentType === "article") {
    return "image";
  }
  if (contentType === "audio" || contentType === "podcast") {
    return "audio";
  }
  return "video";
}

function formatDate(iso: string): string {
  return iso.length < 10 ? iso : formatLocalDay(iso);
}

/**
 * Resolve a publication's REAL current-revision title (the 真标题 stored in
 * `publicationRevisions`) AND its cover ([T-078] coverAssetId — 采集回填/手选).
 * Reads the publication's revisions (newest-first), prefers the row matching
 * `currentRevisionId`, else the newest. A non-empty title wins; anything
 * missing/blank → `null` so the caller falls back to the owning output title
 * placeholder. Try/catch → nulls (never throws into the row build). N+1 over a
 * small publication set — acceptable this wave (one read feeds title + cover).
 */
async function resolveRevisionMeta(
  client: PublishingCenterDataClient,
  pub: PublicationDto,
): Promise<{ title: string | null; coverAssetId: string | null; visualContentType?: "image" }> {
  try {
    const revisions = (await client.listPublicationRevisions({
      params: { publicationId: pub.id },
      query: { page: 1, pageSize: 20 },
      body: undefined,
    })) as ReadonlyArray<PublicationRevisionDto>;
    if (revisions.length === 0) return { title: null, coverAssetId: null };
    const current = revisions.find((r) => r.id === pub.currentRevisionId);
    const title = current?.title?.trim();
    return {
      title: title ? title : null,
      coverAssetId: current?.coverAssetId ?? null,
      ...(publicationVisualNoteSchema.safeParse(current?.platformSettings?.visualNote).success
        ? { visualContentType: "image" as const }
        : {}),
    };
  } catch {
    return { title: null, coverAssetId: null };
  }
}

async function resolveLatestSnapshot(
  client: PublishingCenterDataClient,
  publicationId: string,
): Promise<MetricSnapshotDto | null> {
  try {
    const snapshots = (await client.getPublicationAnalytics({
      params: { publicationId },
      query: { page: 1, pageSize: 20 },
      body: undefined,
    })) as ReadonlyArray<MetricSnapshotDto>;
    if (!snapshots || snapshots.length === 0) return null;
    return snapshots.slice().sort((a, b) => Date.parse(b.capturedAt) - Date.parse(a.capturedAt))[0]!;
  } catch {
    return null;
  }
}

/**
 * Build the REAL publication rows (and the rail aggregation inputs) by walking
 * projects → outputs → publications. Returns `null` (not an empty result) when
 * the projects read throws, so the caller can distinguish "read failed → fall
 * back wholesale" from "read ok, zero rows → honest empty".
 */
async function assembleRealRows(client: PublishingCenterDataClient): Promise<PublicationRow[] | null> {
  let projects: ReadonlyArray<ProjectDto>;
  try {
    projects = (await client.listProjects({
      params: undefined,
      query: { page: 1, pageSize: 500 },
      body: undefined,
    })) as ReadonlyArray<ProjectDto>;
  } catch {
    return null;
  }
  // [T-050] demo 项目过滤集退役:demo 行已从 DB 物理删除,list 返回的全是真项目。
  const projectTitleById = new Map<string, string>();
  for (const project of projects) {
    projectTitleById.set(project.id, project.title);
  }

  // For each project, resolve its outputs (so we can title each publication and
  // attribute it to a project), then list each output's publications.
  const perProject = await Promise.all(
    projects.map(async (project) => {
      let outputs: ReadonlyArray<ContentOutputDto>;
      try {
        outputs = (await client.listOutputs({
          params: { projectId: project.id },
          query: undefined,
          body: undefined,
        })) as ReadonlyArray<ContentOutputDto>;
      } catch {
        return [] as PublicationRow[];
      }

      const outputById = new Map<string, ContentOutputDto>();
      for (const output of outputs) outputById.set(output.id, output);

      const publicationLists = await Promise.all(
        outputs.map(async (output) => {
          try {
            // T-595：直接消费源边界归一后的 publication 域，不再透传 hidden 筛选。
            return (await client.listPublications({
              params: { outputId: output.id },
              query: {
                page: 1,
                pageSize: 50,
              },
              body: undefined,
            })) as ReadonlyArray<PublicationDto>;
          } catch {
            return [] as ReadonlyArray<PublicationDto>;
          }
        }),
      );

      return Promise.all(
        publicationLists.flat().map<Promise<PublicationRow>>(async (pub) => {
          const output = outputById.get(pub.contentOutputId);
          const status = mapStatus(pub.status);
          // 发布时间: prefer the real published timestamp, then the scheduled one,
          // then creation — so排期中 rows still show their scheduled date.
          const when = pub.publishedAt ?? pub.scheduledAt ?? pub.createdAt;
          // 内容标题: the publication's REAL current-revision title (the 真标题/文案
          // stored in publicationRevisions, read via publications.revisions.list).
          // Falls back to the owning output's title placeholder when the revision
          // read yields nothing (empty title / read fails). A platform suffix
          // disambiguates a 一稿多平台 fan-out where one output has N rows.
          const [revisionMeta, snapshot] = await Promise.all([
            resolveRevisionMeta(client, pub),
            // Read the publication's latest snapshot ONCE — it feeds both the
            // table 表现 cell and the rail aggregation, so no double N+1.
            resolveLatestSnapshot(client, pub.id),
          ]);
          const revisionTitle = revisionMeta.title;
          return {
            id: pub.id,
            contentTitle: revisionTitle ?? output?.title ?? platformLabel(pub.platform),
            projectId: project.id,
            projectTitle: projectTitleById.get(project.id) ?? project.id,
            contentType: revisionMeta.visualContentType ?? mapContentType(output?.contentType ?? "video"),
            platform: pub.platform,
            platformLabel: platformLabel(pub.platform),
            publishedAt: when,
            publishedAtLabel: formatDate(when),
            status,
            statusLabel: STATUS_LABELS[status],
            // [T-073] 平台侧已隐藏:列表默认过滤,可切「显示已隐藏」(徽标标注)。
            hidden: pub.hiddenAt != null,
            ...publicationMetrics(pub.platform, snapshot),
            removedAt: pub.removedAt,
            thumbnailToken: `pub-${pub.id}`,
            // [T-078] 真封面(采集回填/手选的 revision.coverAssetId);null → 渐变占位。
            coverAssetId: revisionMeta.coverAssetId,
          };
        }),
      );
    }),
  );

  return perProject.flat().sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
}

/** 旧契约只返回逐发布最新快照，旧时间轴按采集日展示视频累计读数。 */
function snapshotTrend(rows: PublicationRow[]) {
  const byDate = new Map<string, number>();
  for (const row of rows) {
    if (!row.capturedAt || row.metricKind !== "views" || row.metricValue == null) continue;
    const day = formatDate(row.capturedAt);
    byDate.set(day, (byDate.get(day) ?? 0) + row.metricValue);
  }
  return [...byDate].sort(([a], [b]) => a.localeCompare(b)).map(([label, value]) => ({ label, value }));
}

/**
 * Build the REAL Publishing Center ViewModel.
 *
 * Projects-read failure (`realRows === null`) returns an explicit error VM；
 * a successful read with zero rows returns an honest empty performance
 * projection. Neither branch reads or renders fixture data.
 *
 * @param client  the contract client (server-bound). Injected for tests.
 */
export async function buildPublishingCenterViewModelReal(
  client: PublishingCenterDataClient = defaultClient as unknown as PublishingCenterDataClient,
): Promise<PublishingCenterViewModel> {
  const errorVm = (): PublishingCenterViewModel => ({
    scenario: "default",
    kind: "publishing-center",
    loading: false,
    error: { code: "read_failed", message: "发布数据读取失败,请刷新重试" },
    contentTypeTabs: CONTENT_TYPE_TABS.map((tab) => ({
      id: tab.id,
      label: tab.label,
      count: 0,
    })),
    publications: [],
    metrics: [],
    platformComparison: [],
    trend: [],
    topContent: [],
    pagination: { currentPage: 1, totalPages: 1 },
  });

  let assembled: PublicationRow[] | null;
  try {
    assembled = await assembleRealRows(client);
  } catch {
    return errorVm();
  }

  // Projects read failed (threw) → honest error VM (a read failure, not an
  // empty result). A successful empty read falls through to the honest empty
  // VM below.
  if (assembled === null) {
    return errorVm();
  }

  const realRows = assembled;
  const rail = accountRail(realRows, snapshotTrend(realRows));

  // 兼容旧 ViewModel 字段；页面不再渲染这些 tabs。
  const contentTypeTabs = CONTENT_TYPE_TABS.map((tab) => ({
    id: tab.id,
    label: tab.label,
    count: tab.id === "all" ? realRows.length : realRows.filter((row) => row.contentType === tab.id).length,
  }));

  // Zero real rows → an honest empty rail；页面仍会保留月历。
  return {
    scenario: "default",
    kind: "publishing-center",
    loading: false,
    error: null,
    contentTypeTabs,
    publications: realRows.map((row) => ({
      ...row,
      contentTitle: `${row.contentTitle} · ${row.platformLabel}`,
    })),
    ...rail,
    pagination: { currentPage: 1, totalPages: 1 },
  };
}
