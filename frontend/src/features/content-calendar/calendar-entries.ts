import type { ContentCalendarEntryResource } from "@creatoros/backend/modules/content-calendar";

/** 服务端批量查询带 total，旧列表接口只返回行。并发改期或读取中断时保留已确认的记录。 */
export async function readCalendarEntries(
  limit: number,
  read: (page: { limit: number; offset: number }) => Promise<{
    rows: ContentCalendarEntryResource[];
    total?: number;
  }>,
) {
  const entries: ContentCalendarEntryResource[] = [];
  const ids = new Set<string>();
  let total: number | undefined;
  for (;;) {
    const page = await read({ limit, offset: entries.length }).catch(() => null);
    if (!page) break;
    total ??= page.total;
    const before = entries.length;
    for (const entry of page.rows) {
      if (ids.has(entry.id)) continue;
      ids.add(entry.id);
      entries.push(entry);
    }
    if (entries.length - before !== page.rows.length || page.total !== total) break;
    if (total === undefined ? page.rows.length < limit : entries.length === total) {
      return { entries, entriesIncomplete: false };
    }
    if (!page.rows.length || (total !== undefined && entries.length > total)) break;
  }
  return { entries, entriesIncomplete: true };
}
