import type { ENDPOINTS } from "@creatoros/contract";
import { normalizeWorkspacePlatform } from "@/features/group-workspace/platform-metrics";

export type DailyReport = (typeof ENDPOINTS.getDailyReport.response)["_output"];
export type { DailyReportAnalysis } from "@creatoros/contract";
export type ReportWork = DailyReport["works"][number];

export const NATIVE_METRICS = [
  {
    key: "views",
    label: "播放",
    title: "视频播放",
    total: "视频累计播放",
    aliases: ["views", "plays", "play_count"],
  },
  {
    key: "reads",
    label: "阅读",
    title: "文章阅读",
    total: "文章累计阅读",
    aliases: ["reads", "read_count", "views"],
  },
  {
    key: "browses",
    label: "浏览",
    title: "浏览",
    total: "累计浏览",
    aliases: ["browses", "view_count", "views"],
  },
] as const;
export type NativeMetric = (typeof NATIVE_METRICS)[number]["key"];
type MetricSource = { readonly platform?: string; readonly metrics: Record<string, unknown> };

// SEMANTIC_BOUNDARY_ALLOW: 只按平台与约定字段确定计量单位，不做内容归因。
export function metricValue(raw: Record<string, unknown>, aliases: readonly string[]): number | null {
  for (const key of aliases) {
    const value = raw[key];
    if (typeof value === "number" && Number.isFinite(value)) return value;
  }
  return null;
}

export function nativeMetricKind(work: MetricSource): NativeMetric {
  const platform = normalizeWorkspacePlatform(work.platform ?? "");
  if (platform === "wechatOfficial") return "reads";
  if (platform === "xiaohongshu" || platform === "x") return "browses";
  // 存量报告可能没有平台，只有明确的阅读或浏览字段才能改变原播放口径。
  if (!platform && metricValue(work.metrics, ["views", "plays", "play_count"]) === null) {
    if (metricValue(work.metrics, ["reads", "read_count"]) !== null) return "reads";
    if (metricValue(work.metrics, ["browses", "view_count"]) !== null) return "browses";
  }
  return "views";
}

export function nativeMetric(work: MetricSource, metric: NativeMetric): number | null {
  if (nativeMetricKind(work) !== metric) return null;
  const aliases = NATIVE_METRICS.find((item) => item.key === metric)!.aliases;
  return metricValue(work.metrics, aliases);
}

export const METRICS = [
  NATIVE_METRICS[0],
  { key: "likes", label: "点赞", aliases: ["likes", "digg"] },
  { key: "comments", label: "评论", aliases: ["comments"] },
  { key: "shares", label: "分享", aliases: ["shares"] },
  { key: "favorites", label: "收藏", aliases: ["favorites", "collect"] },
  NATIVE_METRICS[1],
  NATIVE_METRICS[2],
] as const;

export function sumKnown(values: readonly (number | null)[]) {
  const known = values.filter((value): value is number => value !== null);
  const value = known.length ? known.reduce((a, b) => a + b, 0) : null;
  return { value, coverage: known.length, expected: values.length };
}

export function sumMetric(report: DailyReport, aliases: readonly string[]) {
  return sumKnown(report.works.map((work) => metricValue(work.metrics, aliases)));
}

export function nativeTotal(report: DailyReport, metric: NativeMetric) {
  const eligible = report.works.filter((work) => nativeMetricKind(work) === metric);
  return sumKnown(eligible.map((work) => nativeMetric(work, metric)));
}

export function totals(report: DailyReport) {
  return METRICS.map((metric) => ({
    ...metric,
    ...("title" in metric ? nativeTotal(report, metric.key) : sumMetric(report, metric.aliases)),
  }));
}

export function displayNumber(value: number | null) {
  return value === null ? "暂无" : value.toLocaleString("zh-CN");
}
export function beijingTime(value: string) {
  return new Date(value).toLocaleString("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

// SEMANTIC_BOUNDARY_ALLOW: 已归一化的百分数及其补数，只作图表展示，不作内容优劣判断。
export function percentage(raw: Record<string, number>, key: string) {
  const n = metricValue(raw, [key]);
  return n !== null && n >= 0 && n <= 100 ? n : null;
}
export function displayRate(n: number | null) {
  return n === null ? "暂无" : `${n.toLocaleString("zh-CN", { maximumFractionDigits: 2 })}%`;
}
export function retention(work: ReportWork | undefined) {
  const raw = work?.metrics ?? {},
    bounce = percentage(raw, "bounce_2s_rate");
  return [
    { label: "2 秒留存", value: bounce === null ? null : 100 - bounce },
    { label: "5 秒留存", value: percentage(raw, "finish_5s_rate") },
    { label: "完整观看", value: percentage(raw, "finish_rate") },
  ];
}

export function overviewMetrics(report: DailyReport, work: ReportWork | undefined) {
  const likes = sumMetric(report, ["likes", "digg"]);
  const comments = sumMetric(report, ["comments"]);
  const profile = sumMetric(report, ["profile_visits"]);
  return [
    ...NATIVE_METRICS.map((metric) => {
      const { value, coverage, expected } = nativeTotal(report, metric.key);
      return {
        label: metric.total,
        value: displayNumber(value),
        note: expected ? `${coverage}/${expected} 条有${metric.label}数据` : `本期无${metric.title}指标`,
      };
    }),
    {
      label: "点赞 / 评论",
      value: `${displayNumber(likes.value)} / ${displayNumber(comments.value)}`,
      note: `点赞 ${likes.coverage}/${report.works.length} · 评论 ${comments.coverage}/${report.works.length} 条有数据`,
    },
    {
      label: "5 秒留存率",
      value: displayRate(percentage(work?.metrics ?? {}, "finish_5s_rate")),
      note: work ? `所选作品 · ${work.title}` : "暂无可观察作品",
    },
    {
      label: "主页访问",
      value: displayNumber(profile.value),
      note: `${profile.coverage}/${report.works.length} 条有数据`,
    },
  ];
}
