import { describe, expect, it, vi } from "vitest";
import { createDb } from "@creatoros/backend";
import { createClient, ENDPOINTS, type RequestContext } from "@creatoros/contract";
import { createGlobalSearchQueryService } from "../query-services/query-services.service";
import { createQueryServicesTransport } from "../query-services/query-services.transport";
import { createSearchRepository } from "./search.repository";
import { createSearchService } from "./search.service";

const now = () => "2026-01-01T00:00:00.000Z";
const ctx: RequestContext = { userId: "user", accountId: "one", requestId: "lookup", source: "user" };

describe("全文检索的首屏、分面与翻页", () => {
  it("旧查询仍然可用，分页只接受正整数", () => {
    const schema = ENDPOINTS.getGlobalSearch.query;
    expect(schema.parse({ q: "正文" })).toEqual({ q: "正文" });
    expect(schema.parse({ q: "正文", page: 2 }).page).toBe(2);
    for (const page of [0, -1, 2.5]) expect(schema.safeParse({ q: "正文", page }).success).toBe(false);
  });

  it("同名正文命中按稳定顺序翻页，分面和历史保留全量，空页回到最后可读页", async () => {
    const { db, client } = await createDb();
    try {
      let seq = 0;
      const make = (accountId: string) =>
        createSearchRepository(db, {
          userId: ctx.userId,
          accountId,
          now,
          nextId: (kind) => kind + "-" + ++seq,
        });
      const repo = make("one");
      const doc = (id: string) => ({
        entityId: id,
        entityType: "knowledge",
        title: "同名",
        body: JSON.stringify({ tags: ["标签"], excerpt: "正文" }),
        searchText: "同名\n正文%_目标",
        embedding: [1, 2, 3],
      });
      for (let i = 22; i >= 0; i--) await repo.upsertDocument(doc("k" + String(i).padStart(2, "0")));
      await repo.upsertDocument({ ...doc("other"), searchText: "正文XX目标" });
      await make("two").upsertDocument(doc("outside"));
      const facets = vi.spyOn(repo, "facetMatches");
      const service = createSearchService(() => repo, { now });
      const transport = createQueryServicesTransport({
        dashboard: { getDashboard: vi.fn() },
        overview: { getProjectOverview: vi.fn() },
        search: createGlobalSearchQueryService({ search: service }),
      });
      const api = createClient(ENDPOINTS, transport, ctx);
      const q = "正文%_目标";
      const read = (page: number) =>
        api.getGlobalSearch({
          params: undefined,
          query: { q, type: "knowledge", page },
          body: undefined,
        });
      const first = await read(1);
      const second = await read(2);
      expect(second.knowledge).toHaveLength(3);
      expect([...first.knowledge, ...second.knowledge].map((item) => item.id)).toEqual(
        Array.from({ length: 23 }, (_, i) => "k" + String(i).padStart(2, "0")),
      );
      expect(second.pagination).toEqual({ page: 2, pageSize: 20 });
      expect(second.facets).toEqual({
        query: q,
        entityType: [{ value: "knowledge", count: 23 }],
        tag: [{ value: "标签", count: 23 }],
      });
      expect(second.resultTabs.find((t) => t.id === "knowledge")?.count).toBe(23);
      expect(facets).toHaveBeenCalledTimes(2);
      const projected = await facets.mock.results[0]!.value;
      expect(projected).toHaveLength(23);
      for (const row of projected)
        expect(Object.keys(row).sort()).toEqual(["body", "entityId", "entityType"]);
      expect((await repo.listHistory()).every((r) => r.resultCount === 23)).toBe(true);
      expect(second.history).toHaveLength(2);
      for (const id of ["k20", "k21", "k22"]) await repo.removeDocument("knowledge", id);
      const after = await read(2);
      expect(after.pagination?.page).toBe(1);
      expect(after.knowledge).toHaveLength(20);
      expect(after.facets?.tag).toEqual([{ value: "标签", count: 20 }]);
    } finally {
      await client.close();
    }
  });
});
