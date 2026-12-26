import type {RequestContext} from "@creatoros/contract";

type Projects = Pick<ReturnType<typeof import("../../modules/projects").createProjectsService>, "listOutputRefsByProjects">;
type Publishing = Pick<ReturnType<typeof import("../../modules/publishing").createPublishingService>, "listPublicationsByOutputIds">;
type Analytics = Pick<ReturnType<typeof import("../../modules/analytics").createAnalyticsService>, "listLatestSnapshotsByPublicationIds">;
type ListPorts = {projects: Projects; publishing: Publishing};

/** 每一步都保留同一请求的授权边界，只沿真实父子 ID 关联，不按标题配对。 */
export async function readListPublications(ctx: RequestContext, projectIds: readonly string[], ports: ListPorts) {
  const ids = new Set(projectIds);
  const outputs = ids.size ? await ports.projects.listOutputRefsByProjects(ctx, [...ids]) : [];
  const projectByOutput = new Map(outputs.filter(o => ids.has(o.projectId)).map(o => [o.outputId, o.projectId]));
  const publications = projectByOutput.size
    ? await ports.publishing.listPublicationsByOutputIds(ctx,[...projectByOutput.keys()])
    : [];
  return {projectByOutput, owned: publications.filter(p => projectByOutput.has(p.contentOutputId))};
}

export async function readProjectListMetricFacts(
  ctx: RequestContext, projectIds: readonly string[], ports: ListPorts & {analytics: Analytics},
) {
  const {projectByOutput, owned} = await readListPublications(ctx,projectIds,ports);
  if (!owned.length) return [];
  const byPublication = new Map(owned.map(p => [p.id,{projectId:projectByOutput.get(p.contentOutputId)!,platform:p.platform}]));
  const snapshots = await ports.analytics.listLatestSnapshotsByPublicationIds(ctx,[...byPublication.keys()]);
  return snapshots.flatMap(s => {
    const pub = byPublication.get(s.publicationId);
    if (!pub) return [];
    const raw = (s.rawMetrics ?? {}) as Record<string,unknown>;
    return [{projectId:pub.projectId,platform:pub.platform ?? s.nativePlatform ?? raw._platform,
      views:raw.views,plays:raw.plays,likes:raw.likes,comments:raw.comments}];
  });
}
