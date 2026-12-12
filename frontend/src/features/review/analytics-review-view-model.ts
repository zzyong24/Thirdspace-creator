/** 用已核实范围内的采集记录计算复盘指标。每条发布只贡献一次累计值。 */
import { formatLocalDay } from "@/lib/date-time";
import { buildAnalyticsReviewViewModel } from "@/fixtures/selectors";
import { isFixtureAnalyticsProject } from "@/fixtures/selectors/review";
import {
  beijingTime,
  metricValue,
  nativeMetric,
  nativeMetricKind,
  NATIVE_METRICS,
  sumKnown,
  type NativeMetric,
} from "@/features/daily-report/report-metrics";
import { platformName } from "@/features/group-workspace/workspace-query";
import type { AnalyticsViewModel, ComparisonRow, MetricCard, TopPublishedCard } from "@/types/view-models";

export interface MetricSnapshotDto {
  readonly id: string;
  readonly publicationId: string;
  readonly capturedAt: string;
  readonly source: string;
  readonly rawMetrics: Record<string, unknown>;
}

type Labels = Readonly<Record<string, { title: string; platform: string }>>;
type NullableRates = "finishRate" | "likeRate" | "shareRate";
type ReviewComparisonRow = Omit<ComparisonRow, NullableRates> & Record<NullableRates, number | null>;
export type ReviewMetric = MetricCard & { readonly coverage?: string };
export type ReviewTrend = {
  readonly key: NativeMetric;
  readonly label: string;
  readonly points: readonly { label: string; value: number | null }[];
  readonly mode: "empty" | "single" | "daily";
};
// 只在复盘页表达缺测和读取状态，共享页面及后端契约保持不变。
export type ReviewWorkspaceModel = Omit<AnalyticsViewModel, "comparison" | "metrics"> & {
  readonly comparison?: { readonly rows: readonly ReviewComparisonRow[] };
  readonly metrics: readonly ReviewMetric[];
  readonly nativeTrends?: readonly ReviewTrend[];
  readonly readWarnings?: readonly string[];
  readonly commentNotice?: string;
};

function formatCount(value: number): string {
  if (value >= 10000) return `${(value / 10000).toFixed(1)} 万`;
  return value.toLocaleString("zh-CN");
}

// [T-329] 平均播放时长格式化:<60s → "42.6s";≥60s → "1:05"(分:秒)。输入是秒(明细
// avg_duration_sec,已保留 1 位小数)。
export function formatDurationSec(seconds: number): string {
  if (seconds >= 60) {
    const m = Math.floor(seconds / 60);
    const s = Math.round(seconds % 60);
    // 进位边界:59.6s 四舍五入到 60 → 挪进分钟位,不显 "1:60"。
    if (s === 60) return `${m + 1}:00`;
    return `${m}:${String(s).padStart(2, "0")}`;
  }
  // 整数秒不带小数点(12s 比 12.0s 干净);带小数保留 1 位。
  return Number.isInteger(seconds) ? `${seconds}s` : `${seconds.toFixed(1)}s`;
}

export function snapshotDayKey(iso: string): string {
  return formatLocalDay(iso);
}

function isNewer(next: MetricSnapshotDto, current: MetricSnapshotDto) {
  const delta = Date.parse(next.capturedAt) - Date.parse(current.capturedAt);
  return delta > 0 || (delta === 0 && next.id > current.id);
}

function latestPerPublication(snapshots: readonly MetricSnapshotDto[]) {
  const byPublication = new Map<string, MetricSnapshotDto>();
  for (const row of snapshots) {
    if (!row.publicationId) continue;
    const prev = byPublication.get(row.publicationId);
    if (!prev || isNewer(row, prev)) byPublication.set(row.publicationId, row);
  }
  return [...byPublication.values()];
}

function sourceFor(row: MetricSnapshotDto, labels: Labels) {
  const metrics = row.rawMetrics ?? {};
  const platform =
    labels[row.publicationId]?.platform || (typeof metrics._platform === "string" ? metrics._platform : "");
  return { platform, metrics };
}

type Reading = ReturnType<typeof readingFor>;
function readingFor(row: MetricSnapshotDto, labels: Labels) {
  const source = sourceFor(row, labels);
  const key = nativeMetricKind(source);
  return { row, key, platform: source.platform, raw: source.metrics, value: nativeMetric(source, key) };
}

function rateValue(raw: Record<string, unknown>, key: string) {
  const value = metricValue(raw, [key]);
  return value !== null && value >= 0 && value <= 100 ? value : null;
}

// SEMANTIC_BOUNDARY_ALLOW: 仅聚合已采集的数值，按原生指标分列，零和值缺失严格区分。
function buildTrends(snapshots: readonly MetricSnapshotDto[], labels: Labels): ReviewTrend[] {
  const daily = new Map<string, MetricSnapshotDto[]>();
  for (const snapshot of snapshots) {
    if (!snapshot.capturedAt) continue;
    const day = snapshotDayKey(snapshot.capturedAt);
    const bucket = daily.get(day) ?? [];
    bucket.push(snapshot);
    daily.set(day, bucket);
  }
  const days = [...daily.keys()].sort().map((day) => ({
    label: day.slice(5),
    readings: latestPerPublication(daily.get(day)!).map((row) => readingFor(row, labels)),
  }));
  return NATIVE_METRICS.flatMap(({ key, label }): ReviewTrend[] => {
    const points = days.flatMap((day) => {
      const readings = day.readings.filter((r) => r.key === key);
      return readings.length
        ? [{ label: day.label, value: sumKnown(readings.map((r) => r.value)).value }]
        : [];
    });
    const known = points.filter((point) => point.value !== null).length;
    if (!known) return [];
    return [{ key, label, points, mode: known > 1 ? "daily" : "single" }];
  });
}

export function buildComparisonViewModel(snapshots: readonly MetricSnapshotDto[], labels: Labels = {}) {
  const rows = latestPerPublication(snapshots).flatMap((row): ReviewComparisonRow[] => {
    const { key, value: plays, raw, platform } = readingFor(row, labels);
    if (key !== "views" || plays === null) return [];
    const rate = (count: number | null) =>
      count !== null && plays > 0 ? Number(((count / plays) * 100).toFixed(1)) : null;
    return [
      {
        id: row.publicationId,
        title: labels[row.publicationId]?.title || `发布 ${row.publicationId.slice(0, 8)}`,
        platform: platform || "—",
        plays,
        finishRate: rateValue(raw, "finish_rate"),
        likeRate: rate(metricValue(raw, ["likes", "digg"])),
        shareRate: rate(metricValue(raw, ["shares"])),
        highlight: "",
      },
    ];
  });
  if (rows.length < 2) return { rows: [] };
  const max = Math.max(...rows.map((row) => row.plays));
  const min = Math.min(...rows.map((row) => row.plays));
  return {
    rows: rows.map((row): ReviewComparisonRow => ({
      ...row,
      highlight: max === min ? "" : row.plays === max ? "best" : row.plays === min ? "worst" : "",
    })),
  };
}

function buildMetrics(latest: readonly Reading[], labels: Labels): ReviewMetric[] {
  const counts = new Map<string, NativeMetric>();
  for (const [id, label] of Object.entries(labels)) {
    counts.set(id, nativeMetricKind({ platform: label.platform, metrics: {} }));
  }
  for (const reading of latest) counts.set(reading.row.publicationId, reading.key);
  const expected = (key?: NativeMetric) =>
    key ? [...counts.values()].filter((kind) => kind === key).length : counts.size;
  const card = (
    id: string,
    label: string,
    tone: MetricCard["tone"],
    read: (reading: Reading) => number | null,
    options: { kind?: NativeMetric; average?: boolean; format?: (value: number) => string } = {},
  ): ReviewMetric => {
    const samples = latest.flatMap((reading) => {
      if (options.kind && reading.key !== options.kind) return [];
      const value = read(reading);
      return value === null ? [] : [{ value, capturedAt: reading.row.capturedAt }];
    });
    const { value, coverage } = sumKnown(samples.map((sample) => sample.value));
    const capturedAt = samples
      .map((s) => s.capturedAt)
      .filter(Boolean)
      .sort()
      .at(-1);
    return {
      id,
      label,
      tone,
      delta: "",
      trend: "flat",
      value:
        value === null ? "暂无" : (options.format ?? formatCount)(options.average ? value / coverage : value),
      ...(value === null ? { note: "待采集" } : {}),
      coverage: `${coverage}/${expected(options.kind)} 条有数据${capturedAt ? ` · 最近采集 ${beijingTime(capturedAt)}` : ""}`,
    };
  };
  const rate = (id: string, label: string, key: string) =>
    card(id, label, "info", (r) => rateValue(r.raw, key), {
      kind: "views",
      average: true,
      format: (value) => `${value.toFixed(1)}%`,
    });
  return [
    ...NATIVE_METRICS.filter((metric) => expected(metric.key) > 0).map((metric) =>
      card(
        `m-${metric.key}`,
        metric.key === "views" ? "总播放量" : metric.total,
        "positive",
        (reading) => reading.value,
        { kind: metric.key },
      ),
    ),
    card("m-likes", "点赞数", "positive", (r) => metricValue(r.raw, ["likes", "digg"])),
    card("m-comments", "评论数", "neutral", (r) => metricValue(r.raw, ["comments"])),
    card("m-shares", "分享数", "positive", (r) => metricValue(r.raw, ["shares"])),
    card("m-favorites", "收藏数", "positive", (r) => metricValue(r.raw, ["favorites", "collect"])),
    card("m-followers", "新增粉丝", "positive", (r) => metricValue(r.raw, ["follower_gain"])),
    card("m-profile-visits", "主页访问量", "neutral", (r) => metricValue(r.raw, ["profile_visits"])),
    ...(expected("views")
      ? [
          rate("m-completion", "完播率", "finish_rate"),
          rate("m-finish-5s", "5s完播率", "finish_5s_rate"),
          rate("m-ctr", "封面点击率", "ctr"),
          rate("m-bounce-2s", "2s跳出率", "bounce_2s_rate"),
          card("m-avg-duration", "平均播放时长", "info", (r) => metricValue(r.raw, ["avg_duration_sec"]), {
            kind: "views",
            average: true,
            format: formatDurationSec,
          }),
        ]
      : []),
  ];
}

// 同一条视频的播放量和封面点击率配对后再求和。缺任一项时省略该阶段，
// 避免把部分作品的点击率用于全部播放，或把未采集的互动当作零。
function buildFunnel(latest: readonly Reading[]): AnalyticsViewModel["conversionFunnel"] {
  const videos = latest.filter((r) => r.key === "views" && r.value !== null);
  if (!videos.length) return [];
  const stages: { label: string; value: number }[] = [];
  const stage = (label: string, values: (number | null)[]) => {
    const { value, coverage, expected } = sumKnown(values);
    if (value !== null && Number.isFinite(value) && coverage === expected) {
      stages.push({ label, value: Math.round(value) });
    }
  };
  const measured = videos.map((r) => metricValue(r.raw, ["impressions"]));
  if (measured.every((v) => v !== null)) stage("曝光", measured);
  else
    stage(
      "估算曝光",
      videos.map((r, i) => {
        const ctr = rateValue(r.raw, "ctr");
        return measured[i] ?? (ctr && r.value !== null ? (r.value * 100) / ctr : null);
      }),
    );
  stage(
    "播放",
    videos.map((r) => r.value),
  );
  stage(
    "互动",
    videos.flatMap((r) => [
      metricValue(r.raw, ["likes", "digg"]),
      metricValue(r.raw, ["comments"]),
      metricValue(r.raw, ["shares"]),
      metricValue(r.raw, ["favorites", "collect"]),
    ]),
  );
  stage(
    "收藏",
    videos.map((r) => metricValue(r.raw, ["favorites", "collect"])),
  );
  return stages;
}

function buildTopPublished(
  snapshots: readonly MetricSnapshotDto[],
  latest: readonly Reading[],
  labels: Labels,
): readonly TopPublishedCard[] {
  const withGenre = snapshots.filter((s) => typeof s.rawMetrics?.genre === "string" && !!s.rawMetrics.genre);
  const genres = new Map(
    latestPerPublication(withGenre).map((s) => [s.publicationId, s.rawMetrics.genre as string]),
  );
  return NATIVE_METRICS.flatMap(({ key, label }) =>
    latest
      .filter((r) => r.key === key)
      .sort((a, b) => (b.value ?? -Infinity) - (a.value ?? -Infinity))
      .slice(0, 4)
      .map(({ row, platform, value }, index): TopPublishedCard => ({
        id: `tp-${row.publicationId}`,
        title: labels[row.publicationId]?.title || `作品 ${row.publicationId.slice(0, 8)}`,
        platform:
          platform === "bilibili"
            ? "B 站"
            : platform === "youtube"
              ? "YouTube"
              : platformName(platform) || "—",
        views: value === null ? "—" : `${formatCount(value)} ${label}`,
        tone: index === 0 ? "primary" : "compact",
        genre: genres.get(row.publicationId) ?? null,
      })),
  );
}

export function buildAnalyticsReviewViewModelFromOp(
  projectId: string,
  snapshots: readonly MetricSnapshotDto[],
  labels: Labels = {},
  options: { persisted?: boolean } = {},
): ReviewWorkspaceModel {
  const base = buildAnalyticsReviewViewModel(projectId);
  const demo = !options.persisted && isFixtureAnalyticsProject(projectId);
  const latest = latestPerPublication(snapshots).map((row) => readingFor(row, labels));
  if (!latest.length) {
    if (demo) return base;
    return {
      ...base,
      scenario: "empty",
      metrics: [],
      viewsTrend: [],
      viewsTrendMode: "empty",
      conversionFunnel: [],
      audienceProfile: [],
      audienceSource: [],
      retentionCurve: [],
      keyMoments: [],
      topPublished: [],
      comparison: { rows: [] },
    };
  }
  const nativeTrends = buildTrends(snapshots, labels);
  const video = nativeTrends.find((trend) => trend.key === "views");
  return {
    ...base,
    scenario: "default",
    metrics: buildMetrics(latest, labels),
    conversionFunnel: buildFunnel(latest),
    nativeTrends,
    viewsTrend:
      video?.points.flatMap((p) => (p.value === null ? [] : [{ label: p.label, value: p.value }])) ?? [],
    viewsTrendMode: video?.mode ?? "empty",
    topPublished: demo ? base.topPublished : buildTopPublished(snapshots, latest, labels),
    comparison: buildComparisonViewModel(
      latest.map((r) => r.row),
      labels,
    ),
  };
}
