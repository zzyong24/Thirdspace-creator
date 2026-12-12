import Link from "next/link";
import { HorizontalBarsChart } from "@/components/analytics/horizontal-bars-chart";
import { platformName } from "@/features/group-workspace/workspace-query";
import {
  beijingTime,
  NATIVE_METRICS,
  nativeMetric,
  nativeMetricKind,
  type DailyReport,
} from "./report-metrics";
import { reportReviewHref } from "./report-period";
import styles from "./daily-report.module.css";

interface ComparisonProps {
  report: DailyReport;
  accountNames?: Readonly<Record<string, string>>;
  showReviewLinks?: boolean;
  showContentTitle?: boolean;
}

/** SEMANTIC_BOUNDARY_ALLOW: 各原生指标只按已采集的数值排序，共用零起点，不选择内容。 */
export function ReportNativeComparisons({
  report,
  accountNames = {},
  showReviewLinks = true,
  showContentTitle = true,
}: ComparisonProps) {
  const projects = [...new Map(report.works.map((work) => [work.projectId, work])).values()];
  const label = (work: DailyReport["works"][number]) =>
    [
      work.platform ? platformName(work.platform) : null,
      work.accountId ? accountNames[work.accountId] : null,
      showContentTitle && projects.length > 1 ? work.title : null,
    ]
      .filter(Boolean)
      .join(" · ") || work.title;
  const missing = report.works.filter((work) => nativeMetric(work, nativeMetricKind(work)) === null);
  const charts = NATIVE_METRICS.map((metric) => {
    const eligible = report.works.filter((work) => nativeMetricKind(work) === metric.key);
    const rows = eligible
      .flatMap((work) => {
        const value = nativeMetric(work, metric.key);
        return value === null ? [] : [{ label: label(work), value, capturedAt: work.capturedAt }];
      })
      .sort((a, b) => b.value - a.value);
    const latest = rows
      .flatMap((row) => (row.capturedAt ? [row.capturedAt] : []))
      .sort()
      .at(-1);
    return { ...metric, rows, latest, expected: eligible.length };
  });
  const applicable = charts.filter((chart) => chart.expected > 0);
  const unsupported = charts.filter((chart) => chart.expected === 0);
  return (
    <section aria-label="平台原生指标比较">
      <div className={styles.sectionHead}>
        <h2>作品表现比较</h2>
        <span className={styles.muted}>所选期间发布作品的累计表现 · 次</span>
      </div>
      {applicable.length === 0 ? (
        <p className={styles.muted}>所选期间暂无发布记录</p>
      ) : (
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,280px),1fr))] gap-5">
          {applicable.map(({ key, title, rows, latest, expected }) => (
            <section className={styles.panel} key={key}>
              <h3 className="mb-2 text-sm font-semibold">{title}比较</h3>
              <p className="mb-3 text-xs text-muted-foreground">
                {rows.length}/{expected} 条有数据{latest ? ` · 最近采集 ${beijingTime(latest)}` : ""}
              </p>
              <HorizontalBarsChart
                slot={`report-${key}`}
                ariaLabel={`${title}比较`}
                shape={key}
                unit="次"
                data={rows}
                emptyMessage={`尚未采集${title}指标`}
                summary={
                  rows.length
                    ? `${title}比较，${rows.map((row) => `${row.label} ${row.value} 次`).join("，")}`
                    : `${title}比较暂无数据`
                }
              />
            </section>
          ))}
        </div>
      )}
      {applicable.length > 0 && (
        <p className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
          <span>指标截至各作品采集时刻，各账号时间见下方发布记录。</span>
          {unsupported.map(({ key, title }) => <span key={key}>当前筛选作品不含{title}指标</span>)}
        </p>
      )}
      {showReviewLinks && (
        <div className="mt-3 flex flex-wrap gap-x-4 gap-y-2">
          {projects.map((work) => (
            <Link
              key={work.projectId}
              href={reportReviewHref(report, work.projectId)}
              className="text-sm text-brand underline-offset-4 hover:underline"
            >
              {work.title} · 复盘 →
            </Link>
          ))}
        </div>
      )}
      {missing.length > 0 && (
        <p className="mt-3 text-xs text-muted-foreground">暂无指标快照：{missing.map(label).join("、")}</p>
      )}
    </section>
  );
}
