import { createDb, projects } from "@creatoros/backend";
import { ENDPOINTS, type RequestContext } from "@creatoros/contract";
import { describe, expect, it, vi } from "vitest";
import { artifactVersions } from "./artifacts.db-schema";
import { OwnershipError } from "./artifacts.errors";
import { createArtifactsService, type ArtifactsService } from "./artifacts.service";
import { createArtifactsTransport } from "./artifacts.transport";

const ctx: RequestContext = { userId: "user", accountId: "account", requestId: "read", source: "user" };

describe("脚本历史分页", () => {
  it("只请求当前窗口，最新版本优先，空页保留总数", async () => {
    const rows = [1, 2, 3].map(versionNumber => ({
      id: "v" + versionNumber, artifactId: "script", versionNumber,
    }));
    const listVersions = vi.fn(async () => rows);
    const listVersionPage = vi.fn(async (_ctx: RequestContext, _id: string, page: number, size: number) => ({
      rows: [...rows].reverse().slice((page - 1) * size, page * size), total: rows.length,
    }));
    const transport = createArtifactsTransport(() => ({
      listVersions, listVersionPage,
    } as unknown as ArtifactsService));
    for (const page of [1, 2, 3, 4]) {
      const result = await transport.request(ENDPOINTS.listArtifactVersions,
        { params: {artifactId: "script"}, query: {page, pageSize: 1}, body: undefined }, ctx);
      expect(result).toMatchObject({
        data: page > 3 ? [] : [{ id: "v" + (4 - page) }],
        meta: {page, pageSize: 1, total: 3, requestId: "read"},
      });
      expect(listVersionPage).toHaveBeenLastCalledWith(ctx, "script", page, 1);
    }
    expect(listVersions).not.toHaveBeenCalled();
    expect(rows.map(row => row.id)).toEqual(["v1", "v2", "v3"]);
  });

  it("真实库的第 101 版和恢复的初稿跨页可读，保留全量内部顺序和稿件归属门", async () => {
    const { db, client } = await createDb();
    try {
      const now = () => "2026-12-09T12:00:00.000Z";
      let sequence = 0;
      const service = createArtifactsService({ db, now, nextId: prefix => prefix + "-" + (++sequence) });
      const transport = createArtifactsTransport(() => service);
      await db.insert(projects).values({
        id: "project", userId: ctx.userId, accountId: ctx.accountId, title: "长稿",
        brief: "", creationMode: "guided", status: "active", currentStage: "script",
        startedAt: now(), createdAt: now(), updatedAt: now(),
      });
      const script = await service.createArtifact(ctx, {
        projectId: "project", title: "脚本", artifactType: "output_script", stage: "script",
      });
      const [first] = await service.listVersions(ctx, script.id);
      await db.insert(artifactVersions).values(Array.from({ length: 99 }, (_, i) => ({
        ...first!, id: "history-" + (i + 2), versionNumber: i + 2, contentText: "稿件-" + (i + 2),
      })));
      const last = await service.createVersion(ctx, script.id, { contentText: "最后一稿" });
      expect(last.versionNumber).toBe(101);
      await service.restoreVersion(ctx, script.id, first!.id, last.id);
      const page = (p: number) => transport.request(ENDPOINTS.listArtifactVersions,
        { params: { artifactId: script.id }, query: { page: p, pageSize: 100 }, body: undefined }, ctx);
      const latest = await page(1) as { data: unknown[] };
      expect(latest.data).toHaveLength(100);
      expect(latest.data[0]).toMatchObject({ id: last.id, versionNumber: 101, contentText: "最后一稿" });
      expect(latest.data.at(-1)).toMatchObject({ versionNumber: 2 });
      expect(await page(2)).toMatchObject({ data: [{ id: first!.id, versionNumber: 1 }], meta: { total: 101 } });
      expect(await page(3)).toMatchObject({ data: [], meta: { total: 101 } });
      expect((await service.listVersions(ctx, script.id)).map(row => row.versionNumber)).toEqual(
        Array.from({ length: 101 }, (_, i) => i + 1),
      );
      for (const other of [{ ...ctx, userId: "other" }, { ...ctx, accountId: "other" }]) {
        await expect(service.listVersionPage(other, script.id, 1, 1)).rejects.toBeInstanceOf(OwnershipError);
      }
    } finally {
      await client.close();
    }
  });
});
