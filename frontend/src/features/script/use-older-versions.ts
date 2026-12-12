"use client";

import * as React from "react";
import { client } from "@/lib/contract-client";
import { readVersionPage, VERSION_PAGE_SIZE, type ScriptVersion } from "./script-version-reader";

/** 两处版本列表按页展开，切换项目、追加版本或恢复旧稿时重新对齐页码。 */
export function useOlderVersions(
  artifactId: string | undefined,
  currentId: string | null | undefined,
  versions: ReadonlyArray<{id: string; versionNumber?: number}>,
  reader: Parameters<typeof readVersionPage>[0] = client,
) {
  const highest = versions.reduce((max, row) => Math.max(max, row.versionNumber ?? 0), 0);
  const key = JSON.stringify([artifactId, currentId, highest]);
  const [state, setState] = React.useState({ key, rows: [] as ScriptVersion[], next: 2, error: "" });
  const [pending, startTransition] = React.useTransition();
  const active = state.key === key ? state : { key, rows: [], next: 2, error: "" };
  const hasMore = versions.length >= VERSION_PAGE_SIZE && versions.length + active.rows.length < highest
    && active.next <= Math.ceil(highest / VERSION_PAGE_SIZE);
  function loadMore() {
    if (!artifactId || pending || !hasMore) return;
    startTransition(async () => {
      try {
        const rows = await readVersionPage(reader, artifactId, active.next);
        const existing = new Set([...versions, ...active.rows].map(row => row.id));
        const additional = rows.filter(row => !existing.has(row.id));
        if (!additional.length) throw Error("历史已变化，请刷新后重试。");
        setState({ key, rows: [...active.rows, ...additional], next: active.next + 1, error: "" });
      } catch {
        setState({ ...active, error: "旧版本暂时无法读取，请重试。" });
      }
    });
  }
  return { rows: active.rows, hasMore, loadMore, pending, error: active.error };
}
