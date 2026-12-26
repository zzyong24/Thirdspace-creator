import type { client } from "@/lib/contract-client";

type Version = Awaited<ReturnType<typeof client.getArtifactVersion>>;
type Entry = NonNullable<Version["versionIndex"]>[number];

export interface ScriptVersionReader {
  getArtifactVersion?(input: {
    params: { artifactId: string; versionId: string };
    query: { includeIndex?: boolean };
    body: undefined;
  }): Promise<unknown>;
  listArtifactVersions(input: {
    params: { artifactId: string };
    query: { page: number; pageSize: number };
    body: undefined;
  }): Promise<unknown>;
}

// 只有旧服务明确不认识该操作时才兼容旧协议。归属、指针或网络失败不能扩大读取范围。
function unsupportedOperation(error: unknown) {
  const failure = error as { status?: number; code?: string | null; message?: string } | null;
  return (
    failure?.status === 404 &&
    failure.code === null &&
    failure.message?.endsWith("unknown operation: artifacts.versions.get")
  );
}

export async function readScriptVersion(
  reader: ScriptVersionReader,
  artifactId: string,
  versionId: string,
  includeIndex = false,
): Promise<{ current: Version; rows: (Entry | Version)[] }> {
  if (!versionId) throw Error("当前脚本版本指针不可读取");
  if (reader.getArtifactVersion) {
    try {
      const current = (await reader.getArtifactVersion({
        params: { artifactId, versionId },
        query: includeIndex ? { includeIndex: true } : {},
        body: undefined,
      })) as Version;
      if (current?.id !== versionId || current.artifactId !== artifactId)
        throw Error("脚本版本不属于原保存目标。");
      if (!includeIndex) return { current, rows: [current] };
      if (!current.versionIndex?.some((row) => row.id === versionId))
        throw Error("当前脚本版本目录尚未同步。");
      return {
        current,
        rows: current.versionIndex.map((row) => (row.id === versionId ? current : row)),
      };
    } catch (error) {
      if (!unsupportedOperation(error)) throw error;
    }
  }

  // 老版本接口可能忽略分页直接返回全量，也可能真正分页。用 ID 去重，避免重复取同一页。
  const seen = new Map<string, Version>();
  for (let page = 1; ; page++) {
    const result = await reader.listArtifactVersions({
      params: { artifactId },
      query: { page, pageSize: 100 },
      body: undefined,
    });
    const rows = (Array.isArray(result) ? result : []) as Version[];
    const before = seen.size;
    for (const row of rows) {
      if (row.artifactId !== undefined && row.artifactId !== artifactId)
        throw Error("脚本版本不属于原保存目标。");
      seen.set(row.id, row);
    }
    if (seen.size === before || rows.length !== 100 || (!includeIndex && seen.has(versionId))) break;
  }
  const current = seen.get(versionId);
  if (!current)
    throw Error("当前脚本版本指针不可读取，原脚本指定版本尚未读回，请保留输入并恢复原回执。");
  return { current, rows: Array.from(seen.values()) };
}

export function scriptPreviewText(row: { contentText?: unknown; contentData?: unknown }): string {
  const text = typeof row.contentText === "string" ? row.contentText.trim() : "";
  const sections = (row.contentData as { sections?: unknown } | undefined)?.sections;
  const body =
    text ||
    (Array.isArray(sections)
      ? sections
          .map((section) => {
            const heading = typeof section?.heading === "string" ? section.heading : "";
            const content = typeof section?.body === "string" ? section.body : "";
            return heading || content ? [heading || "脚本段落", content].filter(Boolean).join(" ") : "";
          })
          .filter(Boolean)
          .join(" ")
      : "");
  return body.replace(/\s+/g, " ").slice(0, 320);
}
