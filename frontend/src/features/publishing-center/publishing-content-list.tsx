"use client";
import * as React from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { PlatformIcon } from "@/components/publishing/platform-icon";
import { SectionCard } from "@/components/project/section-card";
import { publicationMetricKind, units } from "./publishing-metrics";
import type { PublicationRow } from "./publishing-center-page";
const number = (value: number | null | undefined) => (value == null ? "—" : value.toLocaleString("zh-CN"));
export function PublishingContentList({
  rows,
  navigationQuery,
}: {
  rows: readonly PublicationRow[];
  navigationQuery?: string;
}) {
  const [mode, setMode] = React.useState<"content" | "publication">("content");
  const reviewHref = (row: PublicationRow) => {
    const query = new URLSearchParams(navigationQuery);
    if (navigationQuery) {
      query.set("platform", row.platform);
      if (row.accountId) query.set("accountId", row.accountId);
      else query.delete("accountId");
    }
    return `/projects/${encodeURIComponent(row.projectId!)}/review${query.size ? `?${query}` : ""}`;
  };
  // SEMANTIC_BOUNDARY_ALLOW: 只按服务端真实项目 ID 组织已关联版本，不从标题推断关联。
  const contents = new Map<string, PublicationRow[]>();
  for (const row of rows) {
    const key = row.projectId ?? row.id;
    contents.set(key, [...(contents.get(key) ?? []), row]);
  }
  const table = (versions: readonly PublicationRow[]) => (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[820px] text-left text-sm">
        <thead className="text-muted-foreground">
          <tr>
            {[
              "平台 / 账号",
              "当前版本",
              "状态",
              "发布 / 排期 / 创建时间",
              "累计播放 / 阅读 / 浏览（次）",
              "最近采集",
              "操作",
            ].map((label) => (
              <th key={label} className="border-b border-border px-3 py-3 font-medium">
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {versions.map((row) => (
            <tr key={row.id} data-publication-id={row.id}>
              <td className="border-b border-border px-3 py-3">
                <div className="flex items-center gap-2">
                  <PlatformIcon platform={row.platform} size="sm" />
                  <span>{row.platformLabel}</span>
                </div>
                <p className="mt-1 break-words text-muted-foreground">{row.accountName ?? "账号名称未知"}</p>
              </td>
              <td className="max-w-64 border-b border-border px-3 py-3">
                <p className="break-words">{row.contentTitle}</p>
                {mode === "publication" && contents.size > 1 && (
                  <p className="mt-1 text-muted-foreground">{row.projectTitle}</p>
                )}
              </td>
              <td className="border-b border-border px-3 py-3">
                <span
                  className={`whitespace-nowrap rounded-control px-2 py-1 ${row.status === "published" ? "bg-success-soft text-success" : "bg-surface-subtle text-muted-foreground"}`}
                >
                  {row.statusLabel}
                </span>
                {row.hidden && <p className="mt-1 text-muted-foreground">已隐藏</p>}
              </td>
              <td className="border-b border-border px-3 py-3 tabular-nums">
                {row.dateKind === "created" ? "创建于 " : row.dateKind === "scheduled" ? "排期 " : ""}
                {row.publishedAtLabel || "—"}
              </td>
              <td className="border-b border-border px-3 py-3 tabular-nums">
                <p>
                  {number(row.metricValue)}{" "}
                  <span className="text-muted-foreground">
                    {units[row.metricKind ?? publicationMetricKind(row.platform)]}
                  </span>
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  点赞 {number(row.likes)} · 评论 {number(row.comments)} · 分享 {number(row.shares)}
                </p>
              </td>
              <td className="border-b border-border px-3 py-3 tabular-nums text-muted-foreground">
                {row.snapshotUnavailable
                  ? "暂时无法读取"
                  : row.capturedAt
                    ? new Date(row.capturedAt).toLocaleString("zh-CN", {
                        timeZone: "Asia/Shanghai",
                        month: "2-digit",
                        day: "2-digit",
                        hour: "2-digit",
                        minute: "2-digit",
                      })
                    : "尚未采集"}
              </td>
              <td className="border-b border-border px-3 py-3">
                {row.projectId && (
                  <Link
                    className="whitespace-nowrap text-brand hover:underline"
                    href={
                      row.status === "published" || row.status === "removed"
                        ? reviewHref(row)
                        : `/projects/${encodeURIComponent(row.projectId)}`
                    }
                  >
                    {row.status === "published" || row.status === "removed" ? "复盘 →" : "编辑 →"}
                  </Link>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
  return (
    <SectionCard
      title="内容与多平台版本"
      description={`${contents.size === 1 ? [...contents.values()][0]?.[0]?.projectTitle + " · " : ""}${contents.size} 期内容 · ${rows.length} 条目标账号记录`}
    >
      <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label="作品查看方式">
        <Button
          variant={mode === "content" ? "secondary" : "ghost"}
          aria-pressed={mode === "content"}
          onClick={() => setMode("content")}
        >
          按一期内容
        </Button>
        <Button
          variant={mode === "publication" ? "secondary" : "ghost"}
          aria-pressed={mode === "publication"}
          onClick={() => setMode("publication")}
        >
          按发布记录
        </Button>
      </div>
      {!rows.length ? (
        <p className="py-6 text-center text-sm text-muted-foreground">
          所选范围暂无平台版本。可继续在组内创作、安排分发。
        </p>
      ) : mode === "publication" ? (
        table(rows)
      ) : (
        <div className="flex min-w-0 flex-col gap-3">
          {[...contents].map(([key, versions]) => (
            <details key={key} className="min-w-0 rounded-card border border-border">
              <summary className="cursor-pointer rounded-card px-4 py-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <span className="break-words font-medium">{versions[0]!.projectTitle}</span>
                <span className="ml-3 text-muted-foreground">
                  {versions.length} 个平台版本 · {versions.filter((r) => r.status === "published").length}{" "}
                  条已发布
                </span>
              </summary>
              {table(versions)}
            </details>
          ))}
        </div>
      )}
    </SectionCard>
  );
}
