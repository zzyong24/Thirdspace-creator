import {
  and, eq, sql, type Db,
  projects, knowledgeItems, knowledgeRevisions, assets, publications, publicationRevisions,
} from "../index";
import { buildCanonicalSearchDocuments, rebuildSearchIndexSystem } from "../modules/search";

/** 启动时只读取本用户的索引字段。父项与修订同语句读取，避免不同时间的指针和正文混用。 */
export async function rebuildOwnedSearchIndex(db: Db, userId: string, now: () => string) {
  // 仅空指针的旧知识条目沿用首版。按条目和版本号走已有索引，不读取其他修订的正文。
  const firstRevision = db.select({ id: knowledgeRevisions.id })
    .from(knowledgeRevisions)
    .where(eq(knowledgeRevisions.knowledgeItemId, knowledgeItems.id))
    .orderBy(knowledgeRevisions.revisionNumber, knowledgeRevisions.id)
    .limit(1);
  const targetRevision = sql<string>`coalesce(nullif(${knowledgeItems.currentRevisionId}, ''), ${firstRevision})`;

  const [projectRows, knowledgeRows, assetRows, publicationRows] = await Promise.all([
    db.select({
      id: projects.id, title: projects.title, brief: projects.brief, currentStage: projects.currentStage,
      progressPct: projects.progressPct, accountId: projects.accountId, groupId: projects.groupId,
    }).from(projects).where(eq(projects.userId, userId)),
    db.select({
      item: {
        id: knowledgeItems.id, title: knowledgeItems.title, currentRevisionId: knowledgeItems.currentRevisionId,
        accountId: knowledgeItems.accountId, groupId: knowledgeItems.groupId,
      },
      revision: {
        id: knowledgeRevisions.id, knowledgeItemId: knowledgeRevisions.knowledgeItemId, content: knowledgeRevisions.content,
      },
    }).from(knowledgeItems).leftJoin(knowledgeRevisions, and(
      eq(knowledgeRevisions.knowledgeItemId, knowledgeItems.id),
      eq(knowledgeRevisions.id, targetRevision),
    )).where(eq(knowledgeItems.userId, userId)),
    db.select({
      id: assets.id, name: assets.name, assetType: assets.assetType, accountId: assets.accountId, groupId: assets.groupId,
    }).from(assets).where(and(eq(assets.userId, userId), eq(assets.status, "active"))),
    db.select({
      publication: {
        id: publications.id, platform: publications.platform, currentRevisionId: publications.currentRevisionId,
        accountId: publications.accountId, groupId: publications.groupId,
      },
      revision: {
        id: publicationRevisions.id, userId: publicationRevisions.userId,
        publicationId: publicationRevisions.publicationId, title: publicationRevisions.title,
      },
    }).from(publications).leftJoin(publicationRevisions, and(
      eq(publicationRevisions.id, publications.currentRevisionId),
      eq(publicationRevisions.publicationId, publications.id),
      eq(publicationRevisions.userId, publications.userId),
    )).where(eq(publications.userId, userId)),
  ]);

  const rows = buildCanonicalSearchDocuments({
    user: { id: userId },
    projects: projectRows,
    knowledgeItems: knowledgeRows.map(row => row.item),
    knowledgeRevisions: knowledgeRows.flatMap(row => row.revision ? [row.revision] : []),
    assets: assetRows,
    publications: publicationRows.map(row => row.publication),
    publicationRevisions: publicationRows.flatMap(row => row.revision ? [row.revision] : []),
  }, now());
  await rebuildSearchIndexSystem(db, userId, rows);
}
