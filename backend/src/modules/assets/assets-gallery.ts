import { and, asc, count, desc, eq, inArray, or, sql, type SQL } from "drizzle-orm";
import { entityTags, materialLinks, projects, tags, type Db } from "@creatoros/backend";
import type { ENDPOINTS } from "@creatoros/contract";
import { workspaceFilter, type WorkspaceKey } from "../../workspace-scope";
import { assetFiles, assets } from "./assets.db-schema";

export type GalleryQuery = ReturnType<typeof ENDPOINTS.getAssetGallery.query.parse>;
type AssetType = NonNullable<GalleryQuery["type"]>;
type Label = { id: string; name: string };

/**
 * 与列表共用可见性门。整次读取在同一个数据库快照内完成，文件、标签和用料只随本页返回。
 * 不能用数据库默认排序规则替换 localeCompare，也不能用 LIKE 解释用户输入中的 % 和 _。
 */
export function readAssetGallery(
  db: Db,
  userId: string,
  workspace: WorkspaceKey,
  readable: SQL,
  query: GalleryQuery,
) {
  return db.transaction(
    async (tx) => {
      const folders = query.view === "byProject";
      const folderIndex = folders && !query.projectId && !query.unfiled;
      const scope = and(
        eq(assets.userId, userId),
        readable,
        eq(assets.status, query.view === "trash" ? "deleted" : "active"),
      );
      const linkScope = and(
        eq(materialLinks.userId, userId),
        workspaceFilter(materialLinks, workspace),
        eq(materialLinks.entityType, "asset"),
      );
      const paged = folders && query.projectList === "paged";
      const pageProjectsOnly = folders ? paged && !folderIndex : query.projectList === "used";
      const projectScope = and(eq(projects.userId, userId), workspaceFilter(projects, workspace));
      const projectTotal = paged && folderIndex
        ? (await tx.select({ total: count() }).from(projects).where(projectScope))[0]!.total
        : undefined;
      const { pageSize } = query;
      const clampPage = (n: number) => Math.min(query.page, Math.max(1, Math.ceil(n / pageSize)));
      const directory = tx.select({ id: projects.id, title: projects.title })
        .from(projects).where(projectScope).orderBy(asc(projects.createdAt), asc(projects.id));
      const options = pageProjectsOnly ? [] : projectTotal === undefined
        ? await directory
        : await directory.limit(pageSize).offset((clampPage(projectTotal) - 1) * pageSize);
      const labels = new Map<string, Label[]>();
      const labelOwner = and(eq(tags.id, entityTags.tagId), eq(tags.userId, userId));
      const labelScope = and(eq(entityTags.userId, userId), eq(entityTags.entityType, "asset"));
      async function readLabels(ids?: string[]) {
        if (ids?.length === 0) return;
        const rows = await tx
          .select({ entityId: entityTags.entityId, id: tags.id, name: tags.name })
          .from(entityTags)
          .innerJoin(tags, labelOwner)
          .innerJoin(assets, eq(assets.id, entityTags.entityId))
          .where(
            and(
              scope,
              labelScope,
              ids ? inArray(entityTags.entityId, ids) : undefined,
            ),
          )
          .orderBy(asc(entityTags.createdAt), asc(entityTags.id));
        for (const { entityId, id, name } of rows) {
          let group = labels.get(entityId);
          if (!group) labels.set(entityId, (group = []));
          group.push({ id, name });
        }
      }

      const needle = query.q.toLowerCase();
      const typeCounts = { image: 0, video: 0, audio: 0, document: 0, subtitle: 0 };
      let knownTotal: number | undefined;
      let matched: { id: string; createdAt: string }[];
      const firstPage = !folders && !query.itemId && !needle && query.page === 1;
      // SEMANTIC_BOUNDARY_ALLOW: 仅做字面匹配。汉字、十进制数字和标点不受大小写转换影响，
      // 且不会跨过字段间的空格。其它输入仍在 JS 对拼接后的全文做原有大小写处理。
      const literal = /^[\p{Unified_Ideograph}\p{Decimal_Number}\p{Punctuation}]+$/u.test(needle);
      if (firstPage || literal) {
        const totals = await tx
          .select({ type: assets.assetType, n: count() })
          .from(assets)
          .where(scope)
          .groupBy(assets.assetType);
        let eligible = 0;
        for (const { type, n } of totals) {
          if (Object.hasOwn(typeCounts, type)) typeCounts[type as AssetType] = n;
          if (!query.type || query.type === type) eligible += n;
        }
        if (firstPage) knownTotal = eligible;
        const search = literal
          ? or(
              sql`strpos(${assets.name}, ${needle}) > 0`,
              sql`strpos(${assets.description}, ${needle}) > 0`,
              inArray(
                assets.id,
                tx.select({ id: entityTags.entityId })
                  .from(entityTags)
                  .innerJoin(tags, labelOwner)
                  .where(and(labelScope, sql`strpos(${tags.name}, ${needle}) > 0`)),
              ),
            )
          : undefined;
        const filtered = and(scope, query.type ? eq(assets.assetType, query.type) : undefined, search);
        // 无搜索首屏按 UTC 时间戳原字符串取值。同时间的边界项全部留下，再按 ID 精排。
        // 搜索需要精确总数、跳页与定位，所以取回全部命中的键。
        const limit = firstPage
          ? sql`order by ${assets.createdAt} collate "C" desc fetch first ${pageSize} rows with ties`
          : sql``;
        matched = eligible
          ? (await tx.execute<{ id: string; createdAt: string }>(sql`
              select ${assets.id} as id, ${assets.createdAt} as "createdAt"
              from ${assets} where ${filtered} ${limit}
            `)).rows
          : [];
      } else {
        const keys = await tx
          .select({
            id: assets.id,
            type: assets.assetType,
            createdAt: assets.createdAt,
            ...(needle ? { name: assets.name, description: assets.description } : {}),
          })
          .from(assets)
          .where(scope);
        if (needle) await readLabels();
        matched = keys.filter((row) => {
          if (Object.hasOwn(typeCounts, row.type)) typeCounts[row.type as AssetType]++;
          if (query.type && query.type !== row.type) return false;
          if (!needle) return true;
          const names = labels.get(row.id)?.map((t) => t.name) ?? [];
          return [row.name, row.description, ...names].join(" ").toLowerCase().includes(needle);
        });
      }

      let candidates = matched;
      const counts = new Map<string, number>();
      let generalCount: number | undefined;
      if (folders) {
        // 通用素材必须排除挂在其它目录页的素材。只保留本页需要区分的项目，
        // 其余有权限的关联按素材合并。没有权限的项目不参与任何计数。
        const relevant = query.projectId ? [query.projectId] : options.map((p) => p.id);
        const projectKey = !paged ? materialLinks.projectId : relevant.length
          ? sql<string | null>`case when ${inArray(materialLinks.projectId, relevant)} then ${materialLinks.projectId} end`
          : sql<null>`null`;
        const ids = new Set(matched.map((a) => a.id));
        const linked = new Set<string>();
        const selected = new Set<string>();
        const pairs = ids.size
          ? await tx
              .selectDistinct({
                projectId: projectKey,
                assetId: materialLinks.entityId,
              })
              .from(materialLinks)
              .innerJoin(projects, and(eq(projects.id, materialLinks.projectId), projectScope))
              .where(linkScope)
          : [];
        for (const { projectId, assetId } of pairs) {
          if (!ids.has(assetId)) continue;
          if (projectId !== null) counts.set(projectId, (counts.get(projectId) ?? 0) + 1);
          linked.add(assetId);
          if (projectId === query.projectId) selected.add(assetId);
        }
        generalCount = matched.length - linked.size;
        if (!folderIndex)
          candidates = matched.filter((row) =>
            query.unfiled ? !linked.has(row.id) : selected.has(row.id),
          );
      }

      // 只有排序键和 ID 参与全局次序。深链接优先定位真实素材，失效链接由界面明确提示。
      const total = knownTotal ?? candidates.length;
      if (!folderIndex)
        candidates.sort((a, b) =>
          b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id) ||
          // 组合字符和预组字符可能同序，最终按原 ID 区分，不能依赖数据库返回顺序。
          (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
        );
      const index = !folderIndex && query.itemId ? candidates.findIndex((a) => a.id === query.itemId) : -1;
      const page = index >= 0 ? Math.floor(index / pageSize) + 1 : clampPage(projectTotal ?? total);
      const ids = folderIndex
        ? []
        : candidates.slice((page - 1) * pageSize, page * pageSize).map((a) => a.id);
      const records = ids.length
        ? await tx
            .select({ asset: assets, file: assetFiles })
            .from(assets)
            .leftJoin(
              assetFiles,
              and(eq(assets.currentFileId, assetFiles.id), eq(assets.id, assetFiles.assetId)),
            )
            .where(and(scope, inArray(assets.id, ids)))
        : [];
      const byId = new Map(records.map((r) => [r.asset.id, r]));
      const rows = ids.map((id) => byId.get(id)!.asset);
      const files = new Map(records.flatMap(({ file }) => (file ? [[file.id, file] as const] : [])));
      if (!needle || literal) await readLabels(ids);
      const links = ids.length
        ? await tx
            .select({
              link: {
                id: materialLinks.id,
                entityId: materialLinks.entityId,
                projectId: materialLinks.projectId,
                role: materialLinks.role,
                stage: materialLinks.stage,
                createdAt: materialLinks.createdAt,
              },
              title: projects.title,
            })
            .from(materialLinks)
            .innerJoin(projects, and(eq(projects.id, materialLinks.projectId), projectScope))
            .where(and(linkScope, inArray(materialLinks.entityId, ids)))
            .orderBy(desc(materialLinks.createdAt), desc(materialLinks.id))
        : [];
      const usage = links.map((row) => row.link);
      if (pageProjectsOnly) {
        const used = new Map(links.map(({ link, title }) => [link.projectId, title]));
        for (const [id, title] of used) options.push({ id, title });
      }
      return {
        rows,
        files,
        labels,
        meta: {
          total,
          page,
          pageSize,
          typeCounts,
          generalCount,
          ...(projectTotal === undefined ? {} : { projectTotal }),
          usage,
          projects: folders && !pageProjectsOnly ? options.map((p) => ({ ...p, count: counts.get(p.id) ?? 0 })) : options,
        },
      };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}
