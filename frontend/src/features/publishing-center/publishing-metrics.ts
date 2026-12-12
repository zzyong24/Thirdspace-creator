import { normalizeWorkspacePlatform } from "@/features/group-workspace/platform-metrics";
import type { PublicationRow, PublishingCenterViewModel, TopContentRow } from "./publishing-center-page";

type MetricKind = NonNullable<PublicationRow["metricKind"]>;
type Snapshot = { capturedAt: string; rawMetrics: unknown };
type Metric = PublishingCenterViewModel["metrics"][number];
const kinds: MetricKind[] = ["views", "reads", "browses"];
export const units = { views: "播放", reads: "阅读", browses: "浏览" };
const keys = {
  views: ["views", "plays"],
  reads: ["reads", "read_count", "views"],
  browses: ["views", "view_count"],
};

// SEMANTIC_BOUNDARY_ALLOW: 平台指标和原始键按既定定义换算，不按内容标题或素材类型猜单位。
export function publicationMetricKind(platform: string): MetricKind {
  if (normalizeWorkspacePlatform(platform) === "wechatOfficial") return "reads";
  if (platform === "xiaohongshu" || platform === "x") return "browses";
  return "views";
}

export function formatCount(value: number) {
  if (value >= 10000) return `${(value / 10000).toFixed(value >= 100000 ? 0 : 1)}万`;
  return value.toLocaleString("zh-CN");
}

function sumKnown(values: (number | null | undefined)[]) {
  const known = values.filter((value): value is number => value != null);
  return known.length ? known.reduce((sum, value) => sum + value, 0) : null;
}

export function publicationMetrics(platform: string, snapshot?: Snapshot | null) {
  const raw =
    snapshot?.rawMetrics && typeof snapshot.rawMetrics === "object"
      ? (snapshot.rawMetrics as Record<string, unknown>)
      : {};
  function read(key: string) {
    const value = raw[key];
    return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
  }
  const metricKind = publicationMetricKind(platform);
  const metricValue = keys[metricKind].map(read).find((value) => value !== null) ?? null;
  const likes = read("likes"),
    comments = read("comments"),
    shares = read("shares");
  const interactions = sumKnown([likes, comments, shares, read("favorites")]);
  const rate =
    interactions !== null && metricValue !== null && metricValue > 0 ? interactions / metricValue : null;
  const engagementTone: PublicationRow["engagementTone"] =
    rate === null ? "neutral" : rate >= 0.06 ? "positive" : rate >= 0.02 ? "neutral" : "warning";
  return {
    metricKind,
    metricValue,
    likes,
    comments,
    shares,
    interactions,
    capturedAt: snapshot?.capturedAt ?? null,
    views: metricValue === null ? "暂无数据" : `${formatCount(metricValue)} ${units[metricKind]}`,
    engagementLabel:
      interactions === null
        ? "暂无数据"
        : `${formatCount(interactions)} 互动${rate === null ? "" : ` · ${(rate * 100).toFixed(1)}%`}`,
    engagementTone,
  };
}

export function isPublished(row: PublicationRow) {
  return (
    row.status === "published" &&
    !row.hidden &&
    !row.removedAt &&
    (!row.dateKind || row.dateKind === "published")
  );
}

/** 每种原生指标单独取前五条，保留真实 0，不让不同单位互相挤出榜单。 */
export function topByMetric(rows: readonly PublicationRow[]): TopContentRow[] {
  return kinds.flatMap((kind) =>
    rows
      .filter((row) => isPublished(row) && row.metricKind === kind && row.metricValue != null)
      .sort((a, b) => b.metricValue! - a.metricValue! || a.id.localeCompare(b.id))
      .slice(0, 5)
      .map((row) => ({
        id: row.id,
        title: row.contentTitle,
        platform: row.platform,
        platformLabel: row.platformLabel,
        metricKind: kind,
        coverAssetId: row.coverAssetId,
        views: row.views,
        engagement: row.engagementLabel,
      })),
  );
}

export function metricCard(id: string, label: string, value: string, tone: Metric["tone"] = "info"): Metric {
  return { id, label, value, delta: "", trend: "flat", tone };
}

export function coverageTime(instant: string | null | undefined) {
  if (!instant || !Number.isFinite(Date.parse(instant))) return "暂无采集时间";
  return (
    "最近采集 " +
    new Date(instant).toLocaleString("zh-CN", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    })
  );
}

/** 单账号保留原有历史累计口径，视频比较与互动率只使用有播放读数的同口径样本。 */
export function accountRail(rows: readonly PublicationRow[], trend: PublishingCenterViewModel["trend"]) {
  const metrics: Metric[] = [];
  const coverage: string[] = [];
  for (const kind of kinds) {
    const eligible = rows.filter((row) => row.metricKind === kind);
    if (!eligible.length && (rows.length || kind !== "views")) continue;
    const values = eligible.map((row) => row.metricValue);
    const total = sumKnown(values);
    metrics.push(
      metricCard(
        `pubc-total-${kind === "views" ? "plays" : kind}`,
        `总${units[kind]}`,
        total === null ? "—" : formatCount(total),
      ),
    );
    coverage.push(
      `${units[kind]} ${values.filter((value) => value != null).length}/${eligible.length} 条有数据`,
    );
  }
  const interactions = sumKnown(rows.map((row) => row.interactions));
  metrics.push(
    metricCard("pubc-total-interactions", "总互动", interactions === null ? "—" : formatCount(interactions)),
  );
  const videos = rows.filter((row) => row.metricKind === "views" && row.metricValue != null);
  const paired = videos.filter((row) => row.interactions != null);
  const plays = sumKnown(paired.map((row) => row.metricValue));
  const engaged = sumKnown(paired.map((row) => row.interactions));
  const showVideoCharts = rows.some((row) => row.metricKind === "views") || !rows.length;
  if (showVideoCharts) {
    metrics.push(
      metricCard(
        "pubc-average-engagement",
        "视频平均互动率",
        plays && engaged !== null ? `${((100 * engaged) / plays).toFixed(1)}%` : "—",
        "neutral",
      ),
    );
  }
  metrics.push(
    metricCard(
      "pubc-published-count",
      "已发布",
      String(rows.filter((row) => row.status === "published").length),
      "neutral",
    ),
  );
  const platforms = new Map<string, { label: string; plays: number }>();
  for (const row of videos) {
    const previous = platforms.get(row.platform);
    platforms.set(row.platform, { label: row.platformLabel, plays: (previous?.plays ?? 0) + row.metricValue! });
  }
  const latest = rows.reduce<string | null>(
    (last, row) =>
      row.capturedAt && (!last || Date.parse(row.capturedAt) > Date.parse(last)) ? row.capturedAt : last,
    null,
  );
  return {
    metrics,
    showVideoCharts,
    coverage: [...coverage, coverageTime(latest)].join(" · "),
    platformComparison: [...platforms]
      .sort((a, b) => b[1].plays - a[1].plays)
      .map(([platform, { label, plays }]) => ({
        platform,
        platformLabel: label,
        share: plays,
        views: formatCount(plays),
      })),
    trend,
    topContent: topByMetric(rows),
  };
}
