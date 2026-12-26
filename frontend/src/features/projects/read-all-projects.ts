import "server-only";

type ListInput = { params: undefined; query: { page: number; pageSize: number }; body: undefined };

export interface ProjectListReader {
  listProjects(input: ListInput): Promise<unknown>;
  listProjectsWithMeta?(input: ListInput): Promise<{
    data: readonly { id: string }[];
    meta?: { total?: number };
  }>;
}

const PAGE_SIZE = 100;
const MAX_PAGES = 1_000;

/** 同一请求身份下按首次出现顺序收齐项目。旧服务可一次返回全部，不能依赖回填的 pageSize。 */
export async function readAllProjects<Project extends { id: string }>(client: ProjectListReader): Promise<Project[]> {
  const projects = new Map<string, Project>();
  let total: number | undefined;
  for (let page = 1; page <= MAX_PAGES; page++) {
    const input = { params: undefined, query: { page, pageSize: PAGE_SIZE }, body: undefined };
    const { data, meta } = client.listProjectsWithMeta
      ? await client.listProjectsWithMeta(input)
      : { data: await client.listProjects(input), meta: undefined };
    if (!Array.isArray(data)) throw Error("项目列表读取失败，请稍后重试。");
    if (meta?.total !== undefined) {
      if (!Number.isSafeInteger(meta.total) || meta.total < 0 || (total !== undefined && meta.total !== total))
        throw Error("项目总数已变化，请刷新后重试。");
      total = meta.total;
    }
    const before = projects.size;
    for (const row of data as readonly Project[]) {
      if (!projects.has(row.id)) projects.set(row.id, row);
    }
    if (total === undefined) {
      // 无总数时，只有刚好满页才需要继续；旧全量接口重复满页时有界收尾。
      if (projects.size === before || data.length !== PAGE_SIZE) return [...projects.values()];
    } else {
      if (projects.size === total) return [...projects.values()];
      // 不能拿已知不完整的列表判断旧标题唯一，也不能循环请求无进展的页。
      if (projects.size === before || projects.size > total) throw Error("项目列表不完整，请刷新后重试。");
    }
  }
  throw Error(`分页超过保护上限(${MAX_PAGES} 页)，已停止读取`);
}
