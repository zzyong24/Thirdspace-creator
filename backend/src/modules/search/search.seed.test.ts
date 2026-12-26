import { expect, it } from "vitest";
import { createDb, eq } from "@creatoros/backend";
import { searchDocuments } from "./search.db-schema";
import type { SearchDocumentRow } from "./search.repository";
import { rebuildSearchIndexSystem } from "./search.seed";

function document(id: string, userId = "u"): SearchDocumentRow {
  return {
    id, userId, accountId: null, groupId: "g1", entityType: "asset", entityId: id,
    title: "素材 " + id, body: "{}", searchText: "素材 " + id, embedding: [],
    indexedAt: "2026-12-26T00:00:00.000Z",
  };
}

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
