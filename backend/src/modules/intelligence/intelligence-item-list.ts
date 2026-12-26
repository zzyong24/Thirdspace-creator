import { and, asc, desc, eq, inArray, or, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import type { RequestContext } from "@creatoros/contract";
import {
  executionTasks,
  intelligenceItems,
  intelligenceSourceCollectionMemberships,
  intelligenceSources,
  intelligenceTransforms,
  itemMetricSnapshots,
  itemSourceObservations,
  itemTranscripts,
  type Db,
} from "@creatoros/backend";
import { workspaceFilter } from "../../workspace-scope";
import {
  intelligenceTransformGuardFilter,
  intelligenceWorkspaceFilter,
} from "./intelligence-workspace-scope";

export interface RadarListQuery {
  collectionId?: string;
  sourceId?: string;
  query?: string;
  sort?: "newest" | "growth_desc" | "published_desc" | "engagement_desc" | "collect_desc" | "like_desc";
  transcriptStatus?: string;
  transcriptState?: TranscriptState;
  topicState?: TopicState;
  limit?: number;
  offset?: number;
}

type Item = typeof intelligenceItems.$inferSelect;
type Candidate = Pick<Item, "id" | "capturedAt" | "publishedAt">;
type Metric = typeof itemMetricSnapshots.$inferSelect;
type Transcript = Pick<typeof itemTranscripts.$inferSelect, "status" | "text">;
type TopicTransform = Pick<
  typeof intelligenceTransforms.$inferSelect,
  "status" | "targetTopicId" | "aiTaskId" | "outputSnapshot"
>;
type ExecutionTaskRow = typeof executionTasks.$inferSelect;

function transcriptStateOf(transcript: Transcript | undefined): TranscriptState {
  if (transcript?.status === "queued" || transcript?.status === "running") return "processing";
  if (transcript?.status === "done" && transcript.text?.trim()) return "extracted";
  if (transcript?.status === "failed" || transcript?.status === "blocked") return "attention";
  return "not_extracted";
}

type TranscriptState = "not_extracted" | "processing" | "extracted" | "attention";
type TopicState = "not_generated" | "generating" | "awaiting_confirmation" | "converted" | "attention";
type ProgressState =
  | "pending_transcript"
  | "transcript_processing"
  | "pending_topic"
  | "topic_generating"
  | "awaiting_confirmation"
  | "converted"
  | "attention";

export const ACTIVE_TOPIC_TASK_STATUSES = new Set([
  "queued",
  "running",
  "pause_requested",
  "paused",
  "cancel_requested",
]);

function hasTopicCandidate(snapshot: unknown): boolean {
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
    return false;
  }
  const value = snapshot as Record<string, unknown>;
  // 旧快照没有阶段元数据，沿用“非空即候选”的既有投影；新分段快照只有真正形成
  // 最小选题卡后才进入待确认，纯拆解/待补卡片显示 attention。
  if (!("generationProgress" in value)) return true;
  const draft = value.adaptedDraft;
  return Boolean(
    draft &&
      typeof draft === "object" &&
      !Array.isArray(draft) &&
      typeof (draft as Record<string, unknown>).contentText === "string" &&
      ((draft as Record<string, unknown>).contentText as string).trim(),
  );
}

function itemWorkflowProjection(
  transcript: Transcript | undefined,
  transforms: TopicTransform[],
  taskStatusById: Map<string, ExecutionTaskRow["status"]>,
): {
  transcriptState: TranscriptState;
  topicState: TopicState;
  progressState: ProgressState;
} {
  const transcriptState = transcriptStateOf(transcript);

  const confirmed = transforms.some(
    (transform) => transform.status === "confirmed" && Boolean(transform.targetTopicId),
  );
  const candidate = transforms.some(
    (transform) => transform.status === "candidate" && hasTopicCandidate(transform.outputSnapshot),
  );
  const partialCandidate = transforms.some(
    (transform) => transform.status === "candidate" && transform.outputSnapshot !== null,
  );
  const latest = transforms[0];
  const latestTaskStatus = latest?.aiTaskId ? taskStatusById.get(latest.aiTaskId) : undefined;
  const topicState: TopicState = confirmed
    ? "converted"
    : latestTaskStatus && ACTIVE_TOPIC_TASK_STATUSES.has(latestTaskStatus)
      ? "generating"
      : latestTaskStatus === "failed" || latestTaskStatus === "blocked"
        ? "attention"
        : candidate
          ? "awaiting_confirmation"
          : partialCandidate
            ? "attention"
            : "not_generated";

  const progressState: ProgressState =
    topicState === "converted"
      ? "converted"
      : topicState === "awaiting_confirmation"
        ? "awaiting_confirmation"
        : topicState === "generating"
          ? "topic_generating"
          : transcriptState === "processing"
            ? "transcript_processing"
            : transcriptState === "attention" || topicState === "attention"
              ? "attention"
              : transcriptState === "not_extracted"
                ? "pending_transcript"
                : "pending_topic";
  return { transcriptState, topicState, progressState };
}

// 小页直接绑定 ID，大集合只绑定一个参数，避免按候选数量增长直至超过驱动参数上限。
function includesId(column: AnyPgColumn, ids: string[]) {
  return ids.length <= 100
    ? inArray(column, ids)
    : sql`${column} IN (SELECT jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))`;
}

function matchingSources(db: Db, ctx: RequestContext, query: RadarListQuery) {
  if (!query.sourceId && !query.collectionId) return undefined;
  const members = intelligenceSourceCollectionMemberships;
  const sources = intelligenceSources;
  const observations = itemSourceObservations;
  const inCollection = query.collectionId
    ? or(
        inArray(
          observations.sourceId,
          db
            .select({ id: sources.id })
            .from(sources)
            .where(
              and(
                eq(sources.userId, ctx.userId),
                intelligenceWorkspaceFilter(sources, ctx),
                eq(sources.collectionId, query.collectionId),
              ),
            ),
        ),
        inArray(
          observations.sourceId,
          db
            .select({ id: members.sourceId })
            .from(members)
            .where(
              and(
                eq(members.userId, ctx.userId),
                intelligenceWorkspaceFilter(members, ctx),
                eq(members.collectionId, query.collectionId),
              ),
            ),
        ),
      )
    : undefined;
  // 来源只决定哪些作品入选。卡片上的来源数另按当页作品的全部授权记录去重。
  return inArray(
    intelligenceItems.id,
    db
      .select({ id: observations.itemId })
      .from(observations)
      .where(
        and(
          eq(observations.userId, ctx.userId),
          intelligenceWorkspaceFilter(observations, ctx),
          query.sourceId ? eq(observations.sourceId, query.sourceId) : undefined,
          inCollection,
        ),
      ),
  );
}

function visibleItems(ctx: RequestContext) {
  return and(
    eq(intelligenceItems.userId, ctx.userId),
    intelligenceWorkspaceFilter(intelligenceItems, ctx),
    sql`${intelligenceItems.availability} <> 'archived'`,
  );
}

async function readCandidates(db: Db, ctx: RequestContext, query: RadarListQuery): Promise<Candidate[]> {
  const { id, capturedAt, publishedAt, title, summary, authorName } = intelligenceItems;
  const keys = { id, capturedAt, publishedAt };
  const needle = query.query?.trim().toLocaleLowerCase("zh-CN");
  // SEMANTIC_BOUNDARY_ALLOW: 仅对大小写转换不改变的汉字和数字做字面子串预筛，保留逐字段 JS 大小写语义。
  const literal = needle?.match(/[0-9\u3400-\u9fff]+/u)?.[0];
  const where = and(
    visibleItems(ctx),
    matchingSources(db, ctx, query),
    literal
      ? or(
          sql`strpos(${title}, ${literal}) > 0`,
          sql`strpos(${summary}, ${literal}) > 0`,
          sql`strpos(${authorName}, ${literal}) > 0`,
        )
      : undefined,
  );
  if (!needle || literal === needle) return db.select(keys).from(intelligenceItems).where(where);
  const rows = await db
    .select({ ...keys, title, summary, authorName })
    .from(intelligenceItems)
    .where(where);
  return rows.filter((row) =>
    [row.title, row.summary, row.authorName].some((value) =>
      value?.toLocaleLowerCase("zh-CN").includes(needle),
    ),
  );
}

async function readTranscripts(db: Db, ctx: RequestContext, ids: string[]) {
  const { itemId, status, text } = itemTranscripts;
  const rows = await db
    .select({ itemId, status, text })
    .from(itemTranscripts)
    .where(
      and(
        eq(itemTranscripts.userId, ctx.userId),
        intelligenceWorkspaceFilter(itemTranscripts, ctx),
        includesId(itemId, ids),
      ),
    );
  return new Map(rows.map((row) => [row.itemId, row]));
}

async function readTopics(db: Db, ctx: RequestContext, ids: string[]) {
  const { itemId, status, targetTopicId, aiTaskId, outputSnapshot } = intelligenceTransforms;
  const transforms = await db
    .select({ itemId, status, targetTopicId, aiTaskId, outputSnapshot })
    .from(intelligenceTransforms)
    .where(
      and(
        eq(intelligenceTransforms.userId, ctx.userId),
        intelligenceTransformGuardFilter(intelligenceTransforms, ctx),
        includesId(itemId, ids),
      ),
    )
    .orderBy(desc(intelligenceTransforms.createdAt));
  const byItem = new Map<string, TopicTransform[]>();
  const taskIds: string[] = [];
  for (const transform of transforms) {
    const group = byItem.get(transform.itemId);
    if (group) group.push(transform);
    else {
      byItem.set(transform.itemId, [transform]);
      // 任务状态只引用最新一条。转为选题、旧候选等判断仍看全部版本。
      if (transform.aiTaskId) taskIds.push(transform.aiTaskId);
    }
  }
  const tasks = taskIds.length
    ? await db
        .select({ id: executionTasks.id, status: executionTasks.status })
        .from(executionTasks)
        .where(
          and(
            eq(executionTasks.userId, ctx.userId),
            workspaceFilter(executionTasks, ctx),
            includesId(executionTasks.id, taskIds),
          ),
        )
    : [];
  const statusById = new Map(tasks.map((task) => [task.id, task.status]));
  return (id: string, transcript?: Transcript) =>
    itemWorkflowProjection(transcript, byItem.get(id) ?? [], statusById);
}

async function readLatestMetrics(db: Db, ctx: RequestContext, ids: string[]) {
  const metrics = itemMetricSnapshots;
  const rows = await db
    .selectDistinctOn([metrics.itemId])
    .from(metrics)
    .where(
      and(
        eq(metrics.userId, ctx.userId),
        intelligenceWorkspaceFilter(metrics, ctx),
        includesId(metrics.itemId, ids),
      ),
    )
    .orderBy(asc(metrics.itemId), desc(metrics.capturedAt), desc(metrics.id));
  return new Map(rows.map((row) => [row.itemId, row]));
}

async function readSourceIds(db: Db, ctx: RequestContext, ids: string[]) {
  const { itemId, sourceId } = itemSourceObservations;
  const observations = await db
    .select({ itemId, sourceId })
    .from(itemSourceObservations)
    .where(
      and(
        eq(itemSourceObservations.userId, ctx.userId),
        intelligenceWorkspaceFilter(itemSourceObservations, ctx),
        includesId(itemId, ids),
      ),
    );
  // SEMANTIC_BOUNDARY_ALLOW: 仅按已授权作品/来源 ID 去重计数，不判断内容语义。
  const sourcesByItem = new Map<string, Set<string>>();
  for (const row of observations) {
    let sources = sourcesByItem.get(row.itemId);
    if (!sources) {
      sources = new Set<string>();
      sourcesByItem.set(row.itemId, sources);
    }
    sources.add(row.sourceId);
  }
  return sourcesByItem;
}

function timestamp(value: string | null) {
  const parsed = value ? Date.parse(value) : NaN;
  return Number.isFinite(parsed) ? parsed : null;
}

function sortValue(row: Candidate, sort: RadarListQuery["sort"], metric?: Metric) {
  switch (sort) {
    case "engagement_desc":
      return (
        (metric?.likeCount ?? 0) +
        (metric?.commentCount ?? 0) +
        (metric?.collectCount ?? 0) +
        (metric?.shareCount ?? 0)
      );
    case "like_desc":
      return metric?.likeCount ?? null;
    case "collect_desc":
      return metric?.collectCount ?? null;
    case "published_desc":
      return timestamp(row.publishedAt);
    default:
      return timestamp(row.capturedAt);
  }
}

function orderedIds(rows: Candidate[], sort: RadarListQuery["sort"], metrics?: Map<string, Metric>) {
  // 时间字段保留原有 Date.parse 与 ID 语言排序，单条只计算一次，缺发布时间或指标排末尾。
  return rows
    .map((row) => ({
      id: row.id,
      value: sortValue(row, sort, metrics?.get(row.id)) ?? -Infinity,
      captured: timestamp(row.capturedAt) ?? 0,
    }))
    .sort((a, b) => b.value - a.value || b.captured - a.captured || b.id.localeCompare(a.id))
    .map((row) => row.id);
}

export function readRadarItems(db: Db, ctx: RequestContext, query: RadarListQuery) {
  // 同步可能在候选命中后改名、重排或归档。保持同一页的匹配条件、总数和正文来自同一快照。
  return db.transaction((tx) => readRadarSnapshot(tx, ctx, query), {
    isolationLevel: "repeatable read",
    accessMode: "read only",
  });
}

async function readRadarSnapshot(db: Db, ctx: RequestContext, query: RadarListQuery) {
  let rows = await readCandidates(db, ctx, query);
  if (!rows.length) return { rows: [], total: 0 };

  const ids = () => rows.map((row) => row.id);
  const transcripts =
    query.transcriptStatus || query.transcriptState ? await readTranscripts(db, ctx, ids()) : undefined;
  if (transcripts) {
    rows = rows.filter(({ id }) => {
      const transcript = transcripts.get(id);
      return (
        (!query.transcriptStatus || transcript?.status === query.transcriptStatus) &&
        (!query.transcriptState || transcriptStateOf(transcript) === query.transcriptState)
      );
    });
    if (!rows.length) return { rows: [], total: 0 };
  }
  const topics = query.topicState ? await readTopics(db, ctx, ids()) : undefined;
  if (topics) rows = rows.filter(({ id }) => topics(id).topicState === query.topicState);
  const offset = Math.max(0, query.offset ?? 0);
  const limit = Math.max(1, query.limit ?? 20);
  if (offset >= rows.length) return { rows: [], total: rows.length };

  const metricSort =
    query.sort === "like_desc" || query.sort === "collect_desc" || query.sort === "engagement_desc";
  const metrics = metricSort ? await readLatestMetrics(db, ctx, ids()) : undefined;
  const page = orderedIds(rows, query.sort, metrics).slice(offset, offset + limit);
  const items = await db
    .select()
    .from(intelligenceItems)
    .where(and(visibleItems(ctx), includesId(intelligenceItems.id, page)));
  const byId = new Map(items.map((item) => [item.id, item]));
  const pageTranscripts = transcripts ?? (await readTranscripts(db, ctx, page));
  const pageTopics = topics ?? (await readTopics(db, ctx, page));
  const pageMetrics = metrics ?? (await readLatestMetrics(db, ctx, page));
  const sources = await readSourceIds(db, ctx, page);
  return {
    total: rows.length,
    rows: page.flatMap((id) => {
      const item = byId.get(id);
      if (!item) return [];
      return [
        {
          item,
          projection: pageTopics(id, pageTranscripts.get(id)),
          latestMetric: pageMetrics.get(id),
          sourceCount: Math.max(1, sources.get(id)?.size ?? 1),
        },
      ];
    }),
  };
}
