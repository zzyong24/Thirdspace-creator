import type { ProjectListRow } from "@/types/view-models";
import type { Project } from "@/types/domain";
import { workspaceViewMetric } from "@creatoros/contract";

export interface ProjectMetricFact {
  projectId: string;
  platform?: unknown;
  views?: unknown;
  plays?: unknown;
  likes?: unknown;
  comments?: unknown;
}

const projectIds = new Intl.Collator("en", { numeric: true });
function stamp(value: string | undefined): number {
  const time = value ? Date.parse(value) : NaN;
  return Number.isFinite(time) ? time : -Infinity;
}

/** 发布时间沿用导入项目真实发布时刻，未发布项目按建立时间。所有分页次序均有稳定的同值规则。 */
export function sortProjects(projects: readonly Project[], byPublication: boolean) {
  return projects
    .map((p) => ({
      p,
      time: stamp(byPublication ? (p.platformRef?.publishedAt ?? p.createdAt) : p.updatedAt),
    }))
    .sort(
      (a, b) => b.time - a.time || projectIds.compare(a.p.id, b.p.id) || a.p.id.localeCompare(b.p.id),
    )
    .map((item) => item.p);
}

function measured(value: unknown) {
  if (typeof value !== "number" && !(typeof value === "string" && value.trim())) return null;
  const result = Number(value);
  return Number.isFinite(result) ? result : null;
}

export function withProjectMetrics(
  rows: readonly ProjectListRow[],
  facts: readonly ProjectMetricFact[],
) {
  const result = new Map<string, NonNullable<ProjectListRow["metrics"]>>();
  function add(current: number | null | undefined, value: number | null) {
    return value === null ? (current ?? null) : (current ?? 0) + value;
  }
  for (const f of facts) {
    const prior = result.get(f.projectId);
    // 与工作区汇总一致，阅读和浏览不计入播放。
    const plays =
      workspaceViewMetric(f.platform) !== "views"
        ? null
        : (measured(f.views) ?? measured(f.plays));
    result.set(f.projectId, {
      plays: add(prior?.plays, plays),
      likes: add(prior?.likes, measured(f.likes)),
      comments: add(prior?.comments, measured(f.comments)),
    });
  }
  return rows.map((row) => (result.has(row.id) ? { ...row, metrics: result.get(row.id)! } : row));
}
