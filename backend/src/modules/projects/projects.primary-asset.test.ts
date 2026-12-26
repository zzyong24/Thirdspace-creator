import { expect, it } from "vitest";
import { createDb } from "../../db";
import { createPageReadRevisionReader } from "../../application/page-read-revision";
import { createProjectRepository } from "./projects.repository";
import { createProjectsService } from "./projects.service";
import type { RequestContext } from "@creatoros/contract";

it("同一资产并发恢复只提交一次，混合更新不丢标题，写活动异常整体回滚", async () => {
  const { db, client } = await createDb();
  try {
    const ctx: RequestContext = { userId: "u", accountId: "a", requestId: "r", source: "user" };
    let seq = 0,
      duplicate = "";
    const repo = createProjectRepository(db);
    const service = createProjectsService(repo, {
      now: () => new Date(1700000000000 + ++seq).toISOString(),
      nextId: (p) => duplicate || p + ++seq,
    });
    const project = await service.createProject(ctx, { title: "恢复" });
    const output = await service.createOutput(ctx, project.id, { title: "成片" });
    const readVersion = createPageReadRevisionReader(db);
    const activity = async () =>
      (await repo.listActivity(ctx, project.id)).filter(
        (a) => a.eventType === "output_primary_asset_set",
      );
    const restricted = createProjectsService(repo, {
      now: () => new Date().toISOString(),
      nextId: (p) => p,
      assertPrimaryAssetOwned: async () => {
        throw Error("素材无权");
      },
    });
    const restore = () => service.patchOutput(ctx, output.id, { primaryAssetId: "clip" });
    const start = Number(await readVersion());
    await expect(restricted.patchOutput(ctx, output.id, { primaryAssetId: "outside" })).rejects.toThrow(
      "素材无权",
    );
    const [a, b, c] = await Promise.all([restore(), restore(), restore()]);
    expect([a.updatedAt, b.updatedAt, c.updatedAt]).toEqual([a.updatedAt, a.updatedAt, a.updatedAt]);
    expect(await activity()).toHaveLength(1);
    expect(Number(await readVersion())).toBe(start + 1);
    await expect(
      service.patchOutput({ ...ctx, accountId: "other" }, output.id, { primaryAssetId: "clip" }),
    ).rejects.toThrow();
    expect(
      (await service.patchOutput(ctx, output.id, { title: "改名", primaryAssetId: "clip" })).title,
    ).toBe("改名");
    expect(await activity()).toHaveLength(1);
    duplicate = (await activity())[0]!.id;
    await expect(
      service.patchOutput(ctx, output.id, { title: "中断", primaryAssetId: "clip2" }),
    ).rejects.toThrow();
    expect(await repo.getOutput(ctx, output.id)).toMatchObject({
      primaryAssetId: "clip",
      title: "改名",
    });
    expect(Number(await readVersion())).toBe(start + 2);
    duplicate = "";
    await service.patchOutput(ctx, output.id, { primaryAssetId: null });
    await service.patchOutput(ctx, output.id, { primaryAssetId: null });
    expect(Number(await readVersion())).toBe(start + 3);
    expect(await activity()).toHaveLength(2);
  } finally {
    await client.close();
  }
}, 30000);
