import { expect, it } from "vitest";
import { createDb, eq } from "@creatoros/backend";
import { searchDocuments } from "./search.db-schema";
import type { SearchDocumentRow } from "./search.repository";
import { buildCanonicalSearchDocuments, rebuildSearchIndexSystem } from "./search.seed";

function document(id: string, userId = "u"): SearchDocumentRow {
  return {
    id, userId, accountId: null, groupId: "g1", entityType: "asset", entityId: id,
    title: "素材 " + id, body: "{}", searchText: "素材 " + id, embedding: [],
    indexedAt: "2026-12-26T00:00:00.000Z",
  };
}

it("知识只取本条指定修订，显式失效指针不回退旧正文，空指针保留首条兼容", () => {
  const knowledgeItems = ["live", "legacy", "wrong", "lost"].map((id, i) => ({
    id, title: "资料", groupId: "g1", accountId: null, currentRevisionId: ["r2", "", "r2", "gone"][i]!,
  }));
  const knowledgeRevisions = [
    { id: "r1", knowledgeItemId: "live", content: "旧内容" },
    { id: "r2", knowledgeItemId: "live", content: "Current 全文" },
    { id: "r3", knowledgeItemId: "live", content: "后续草稿" },
    { id: "r4", knowledgeItemId: "legacy", content: "旧库首条" },
    { id: "r5", knowledgeItemId: "legacy", content: "旧库次条" },
    { id: "r6", knowledgeItemId: "wrong", content: "另条旧版" },
    { id: "r7", knowledgeItemId: "lost", content: "丢失前一版" },
  ];
  const rows = buildCanonicalSearchDocuments({
    user: { id: "u" }, projects: [], knowledgeItems, knowledgeRevisions, assets: [], publications: [], publicationRevisions: [],
  }, "2026-12-26T00:00:00.000Z");
  expect(rows.map(row => row.searchText)).toEqual(["资料\ncurrent 全文", "资料\n旧库首条", "资料", "资料"]);
  expect(rows.map(row => JSON.parse(row.body).excerpt)).toEqual(["Current 全文", "旧库首条", "", ""]);
});

it("发布修订拒绝已知的其他父项和其他用户，兼容早期仅含标题的投影", () => {
  const publications = ["live", "legacy", "wrong", "owner", "blank"].map((id, i) => ({
    id, platform: "douyin", groupId: "g1", accountId: "acc", currentRevisionId: ["r1", "r2", "r1", "r3", null][i]!,
  }));
  const publicationRevisions = [
    { id: "r1", title: "对应标题", userId: "u", publicationId: "live" },
    { id: "r2", title: "旧标题" },
    { id: "r3", title: "不可见", userId: "another", publicationId: "owner" },
  ];
  const rows = buildCanonicalSearchDocuments({
    user: { id: "u" }, projects: [], knowledgeItems: [], knowledgeRevisions: [], assets: [], publications, publicationRevisions,
  }, "2026-12-26T00:00:00.000Z");
  expect(rows.map(row => row.title)).toEqual(["对应标题", "旧标题", "douyin 内容", "douyin 内容", "douyin 内容"]);
});

it("知识和发布投影只线性读取修订键，不为每条实体重新扫描全部修订", () => {
  const n = 500;
  let reads = 0;
  const items = Array.from({ length: n }, (_, i) => ({
    id: String(i), title: "标题", platform: "douyin", currentRevisionId: "r" + i, groupId: "g1", accountId: "a",
  }));
  const revisions = items.map(item => ({
    get id() { reads++; return item.currentRevisionId; },
    get knowledgeItemId() { reads++; return item.id; },
    title: "作品" + item.id, content: "内容" + item.id, publicationId: item.id, userId: "u",
  }));
  const rows = buildCanonicalSearchDocuments({
    user: { id: "u" }, projects: [], knowledgeItems: items, knowledgeRevisions: revisions, assets: [],
    publications: items, publicationRevisions: revisions,
  }, "2026-12-26T00:00:00.000Z");
  expect(rows).toHaveLength(2 * n);
  expect(rows.at(-1)?.title).toBe("作品499");
  expect(reads).toBeLessThanOrEqual(8 * n);
});

it("两万条素材重建保留账号与组归属，空库重建只清本用户", async () => {
  const { db, client } = await createDb();
  try {
    const foreign = document("other", "other-user");
    await db.insert(searchDocuments).values([foreign, document("stale")]);
    const owned = Array.from({ length: 20_000 }, (_, i) => ({
      ...document(String(i).padStart(5, "0")),
      ...((i % 2) ? { accountId: "legacy", groupId: null } : { groupId: "g1" }),
    }));
    await rebuildSearchIndexSystem(db, "u", [...owned, document("outside", "other-user")]);
    const rows = await db.select().from(searchDocuments).where(eq(searchDocuments.userId, "u")).orderBy(searchDocuments.id);
    expect(rows).toHaveLength(owned.length);
    expect(rows.every((row, i) => row.id === owned[i]!.id && row.accountId === owned[i]!.accountId &&
      row.groupId === owned[i]!.groupId && row.title === owned[i]!.title && row.entityId === owned[i]!.entityId)).toBe(true);
    await rebuildSearchIndexSystem(db, "u", []);
    expect(await db.select().from(searchDocuments)).toEqual([{ ...foreign, embeddingIdentity: null }]);
  } finally {
    await client.close();
  }
});

it("重建末批主键冲突时整单回滚，保留旧索引并允许重试", async () => {
  const { db, client } = await createDb();
  try {
    const old = document("stale");
    await db.insert(searchDocuments).values(old);
    const rows = Array.from({ length: 1001 }, (_, i) => document("new-" + i));
    await expect(rebuildSearchIndexSystem(db, "u", [...rows, rows[0]!])).rejects.toThrow();
    expect(await db.select().from(searchDocuments)).toEqual([{ ...old, embeddingIdentity: null }]);
    await rebuildSearchIndexSystem(db, "u", [rows[0]!]);
    expect(await db.select().from(searchDocuments)).toEqual([{ ...rows[0], embeddingIdentity: null }]);
  } finally {
    await client.close();
  }
});
