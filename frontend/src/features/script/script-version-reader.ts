import type { client } from "@/lib/contract-client";
import type { ScriptViewModel } from "@/types/view-models";

interface VersionReader {
  listArtifactVersions(input: {
    params: { artifactId: string };
    query: { page: number; pageSize: number };
    body: undefined;
  }): Promise<unknown>;
}

export type ScriptVersion = Awaited<ReturnType<typeof client.createArtifactVersion>>;
export const VERSION_PAGE_SIZE = 100;

export async function readVersionPage(reader: VersionReader, artifactId: string, page: number) {
  const wire = await reader.listArtifactVersions({
    params: { artifactId }, query: { page, pageSize: VERSION_PAGE_SIZE }, body: undefined,
  });
  if (!Array.isArray(wire)) throw Error("版本列表暂时无法读取。");
  // 公共客户端的列表泛型为单项，运行时已按契约逐行校验。
  const rows = wire as ScriptVersion[];
  if (rows.some(row => !row.id || (row.artifactId && row.artifactId !== artifactId))) {
    throw Error("脚本版本不属于原保存目标。");
  }
  return rows;
}

/** 历史按新到旧分页。当前指针可能已经回滚，扫描时仅保留第一页和命中的那一版。 */
export async function readVersionWindow(reader: VersionReader, artifactId: string, versionId: unknown) {
  if (!versionId || typeof versionId !== "string") throw Error("当前脚本版本指针不可读取");
  const first = await readVersionPage(reader, artifactId, 1);
  if (!first.length) throw Error("当前脚本保存版本不存在");
  const highest = Math.max(...first.map(row => row.versionNumber));
  // 版本只追加，从 1 起递增。最多检查首次读取时已有的页，防止列表重复或持续增长。
  const lastPage = Math.ceil(highest / VERSION_PAGE_SIZE);
  let rows = first;
  for (let page = 1; ; page++) {
    const current = rows.find(row => row.id === versionId);
    if (current) return { current, rows: page === 1 ? first : [...first, current] };
    if (rows.length < VERSION_PAGE_SIZE || page >= lastPage || !Number.isSafeInteger(lastPage)) break;
    const next = await readVersionPage(reader, artifactId, page + 1);
    if (next[0] && next[0].versionNumber >= rows[0]!.versionNumber) break;
    rows = next;
  }
  throw Error("当前脚本版本指针不可读取，请刷新后重试。");
}

export async function readCurrentScriptVersion(
  reader: VersionReader & {
    getArtifact(input: {params: {artifactId: string}; query: undefined; body: undefined}): Promise<{currentVersionId?: unknown}>;
  },
  artifactId: string,
) {
  const artifact = await reader.getArtifact({ params: {artifactId}, query: undefined, body: undefined });
  return (await readVersionWindow(reader, artifactId, artifact.currentVersionId)).current;
}

export function toScriptVersionPreview(row: ScriptVersion): ScriptViewModel["versions"][number] {
  const summary = row.changeSummary?.trim() || "";
  const sections = row.contentData?.sections;
  const text = row.contentText?.trim() || (Array.isArray(sections) ? sections.map(section =>
    [section?.heading, section?.body].filter(value => typeof value === "string").join("\n")
  ).join("\n\n") : "");
  return {
    id: row.id,
    label: `脚本 · v${row.versionNumber}${summary ? ` · ${summary}` : ""}`,
    createdAt: row.createdAt ?? "",
    versionNumber: row.versionNumber,
    summary,
    previewText: text.replace(/\s+/g, " ").slice(0, 320),
  };
}
