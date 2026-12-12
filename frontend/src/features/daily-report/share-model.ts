import {
  metricValue,
  nativeMetric,
  nativeMetricKind,
  nativeTotal,
  NATIVE_METRICS,
  sumKnown,
  type DailyReport,
} from "./report-metrics";
import { reportPeriodLabel } from "./report-period";
import { platformName } from "@/features/group-workspace/workspace-query";

// SEMANTIC_BOUNDARY_ALLOW: 原生指标分别汇总和排序，不跨指标比较，不判断内容优劣或推断原因。
export function buildShareModel(report: DailyReport) {
  const works = report.works.map((work) => ({
    title: work.title,
    capturedAt: work.capturedAt,
    platform: work.platform ? platformName(work.platform) : null,
    metric: nativeMetricKind(work),
    views: nativeMetric(work, "views"),
    reads: nativeMetric(work, "reads"),
    browses: nativeMetric(work, "browses"),
    followers: metricValue(work.metrics, ["follower_gain"]),
    interactions: [["likes", "digg"], ["comments"], ["shares"], ["favorites", "collect"]].map((keys) =>
      metricValue(work.metrics, keys),
    ),
  }));
  return {
    accountName: report.accountName ?? "我的创作",
    period: reportPeriodLabel(report),
    generatedAt: report.generatedAt,
    positioningOneLiner: report.positioningOneLiner ?? null,
    profileUrl: report.accountProfileUrl ?? null,
    profilePlatform: report.platform
      ? platformName(report.platform)
      : report.works.length === 1 && report.works[0].platform
        ? platformName(report.works[0].platform)
        : null,
    count: works.length,
    views: nativeTotal(report, "views"),
    reads: nativeTotal(report, "reads"),
    browses: nativeTotal(report, "browses"),
    followers: sumKnown(works.map((w) => w.followers)),
    interactions: sumKnown(works.flatMap((w) => w.interactions)),
    highlights: NATIVE_METRICS.flatMap(({ key }) =>
      works
        .filter((work) => work.metric === key)
        .sort((a, b) => (b[key] ?? -Infinity) - (a[key] ?? -Infinity)),
    ),
  };
}
