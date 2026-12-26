import { and, asc, desc, eq, inArray, type SQL } from "drizzle-orm";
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
      const pageProjectsOnly = !folders && query.projectList === "used";
      const projectScope = and(eq(projects.userId, userId), workspaceFilter(projects, workspace));
      const options = pageProjectsOnly
        ? []
        : await tx
            .select({ id: projects.id, title: projects.title })
            .from(projects)
            .where(projectScope)
            .orderBy(asc(projects.createdAt), asc(projects.id));
      const labels = new Map<string, Label[]>();
      async function readLabels(ids?: string[]) {
        if (ids?.length === 0) return;
        const rows = await tx
          .select({ entityId: entityTags.entityId, id: tags.id, name: tags.name })
          .from(entityTags)
          .innerJoin(tags, and(eq(tags.id, entityTags.tagId), eq(tags.userId, userId)))
          .innerJoin(assets, eq(assets.id, entityTags.entityId))
          .where(
            and(
              scope,
              eq(entityTags.userId, userId),
              eq(entityTags.entityType, "asset"),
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
      const typeCounts = { image: 0, video: 0, audio: 0, document: 0, subtitle: 0 };
      const matched = keys.filter((row) => {
        if (Object.hasOwn(typeCounts, row.type)) typeCounts[row.type as AssetType]++;
        if (query.type && query.type !== row.type) return false;
        if (!needle) return true;
        const names = labels.get(row.id)?.map((t) => t.name) ?? [];
        return [row.name, row.description, ...names].join(" ").toLowerCase().includes(needle);
      });

      let candidates = matched;
      const counts = new Map<string, number>();
      let generalCount: number | undefined;
      if (folders) {
        const visibleProjects = new Set(options.map((p) => p.id));
        const ids = new Set(matched.map((a) => a.id));
        const linked = new Set<string>();
        const selected = new Set<string>();
        const pairs = ids.size
          ? await tx
              .selectDistinct({
                projectId: materialLinks.projectId,
                assetId: materialLinks.entityId,
              })
              .from(materialLinks)
              .where(linkScope)
          : [];
        for (const { projectId, assetId } of pairs) {
          if (!visibleProjects.has(projectId) || !ids.has(assetId)) continue;
          counts.set(projectId, (counts.get(projectId) ?? 0) + 1);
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
      const total = candidates.length;
      const { pageSize } = query;
      if (!folderIndex)
        candidates.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
      const index = query.itemId ? candidates.findIndex((a) => a.id === query.itemId) : -1;
      const page =
        index >= 0
          ? Math.floor(index / pageSize) + 1
          : Math.min(query.page, Math.max(1, Math.ceil(total / pageSize)));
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
      if (!needle) await readLabels(ids);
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
          usage,
          projects: folders ? options.map((p) => ({ ...p, count: counts.get(p.id) ?? 0 })) : options,
        },
      };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}
