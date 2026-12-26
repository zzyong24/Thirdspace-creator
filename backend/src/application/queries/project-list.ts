import type { RequestContext } from "@creatoros/contract";

type Projects = Pick<
  ReturnType<typeof import("../../modules/projects").createProjectsService>,
  "listOutputRefsByProjects"
>;
type Publishing = Pick<
  ReturnType<typeof import("../../modules/publishing").createPublishingService>,
  "listPublicationsByOutputIds"
>;
type Analytics = Pick<
  ReturnType<typeof import("../../modules/analytics").createAnalyticsService>,
  "listLatestSnapshotsByPublicationIds"
>;
type ListPorts = { projects: Projects; publishing: Publishing };

// PGlite 0.2.17 单条查询最多 32767 个绑定参数。用户、组和账号过滤最多占 3 个。
const MAX_LIST_IDS = 32_767 - 3;

/** 调用方按真实 ID 去重。正常规模只读一次，超限时串行读取，任一批失败立即向上抛出。 */
export async function readProjectListBatches<Row>(
  ids: readonly string[],
  read: (batch: readonly string[]) => Promise<Row[]>,
): Promise<Row[]> {
  if (!ids.length) return [];
  if (ids.length <= MAX_LIST_IDS) return read(ids);
  const result: Row[] = [];
  for (let start = 0; start < ids.length; start += MAX_LIST_IDS) {
    const rows = await read(ids.slice(start, start + MAX_LIST_IDS));
    // 一条父记录可能有大量子记录，避免以函数实参数量限制结果条数。
    for (const row of rows) result.push(row);
  }
  return result;
}

// PGlite 的 UTF-8 / C 排序按码点升序。先切出有序区间，各批按 publication_id 返回后即可顺接。
function comparePublicationIds(a: string, b: string) {
  for (let i = 0; i < a.length && i < b.length; i++) {
    const diff = a.codePointAt(i)! - b.codePointAt(i)!;
    if (diff) return diff;
  }
  return a.length - b.length;
}

/** 每一步都保留同一请求的授权边界，只沿真实父子 ID 关联，不按标题配对。 */
export async function readListPublications(
  ctx: RequestContext,
  projectIds: readonly string[],
  ports: ListPorts,
) {
  const ids = new Set(projectIds);
  const outputs = await readProjectListBatches([...ids], (batch) =>
    ports.projects.listOutputRefsByProjects(ctx, batch),
  );
  const projectByOutput = new Map(
    outputs.filter((o) => ids.has(o.projectId)).map((o) => [o.outputId, o.projectId]),
  );
  const publications = await readProjectListBatches([...projectByOutput.keys()], (batch) =>
    ports.publishing.listPublicationsByOutputIds(ctx, batch),
  );
  return { projectByOutput, owned: publications.filter((p) => projectByOutput.has(p.contentOutputId)) };
}

export async function readProjectListMetricFacts(
  ctx: RequestContext,
  projectIds: readonly string[],
  ports: ListPorts & { analytics: Analytics },
) {
  const { projectByOutput, owned } = await readListPublications(ctx, projectIds, ports);
  if (!owned.length) return [];
  const byPublication = new Map(
    owned.map((p) => [
      p.id,
      { projectId: projectByOutput.get(p.contentOutputId)!, platform: p.platform },
    ]),
  );
  const publicationIds = [...byPublication.keys()];
  if (publicationIds.length > MAX_LIST_IDS) publicationIds.sort(comparePublicationIds);
  const snapshots = await readProjectListBatches(publicationIds, (batch) =>
    ports.analytics.listLatestSnapshotsByPublicationIds(ctx, batch),
  );
  return snapshots.flatMap((s) => {
    const pub = byPublication.get(s.publicationId);
    if (!pub) return [];
    const raw = (s.rawMetrics ?? {}) as Record<string, unknown>;
    return [
      {
        projectId: pub.projectId,
        platform: pub.platform ?? s.nativePlatform ?? raw._platform,
        views: raw.views,
        plays: raw.plays,
        likes: raw.likes,
        comments: raw.comments,
      },
    ];
  });
}
