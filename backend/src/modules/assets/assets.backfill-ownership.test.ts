import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { createDb, eq } from "@creatoros/backend";
import { ENDPOINTS, type RequestContext } from "@creatoros/contract";
import { assetFiles } from "./assets.db-schema";
import { createAssetRepository } from "./assets.repository";
import { createAssetsService } from "./assets.service";
import { createMockObjectStorage } from "./object-storage";

const now = "2026-12-26T00:00:00.000Z";
const deps = {
  now: () => now,
  nextId: () => {
    throw Error("不应创建新文件");
  },
};
const ctx: RequestContext = { userId: "u", groupId: "g1", requestId: "backfill", source: "user" };
const scope = { kind: "group", id: "g1" } as const;
const patch = { durationMs: 12345, width: 1280, height: 720, backfilledAt: now };
let opened: Awaited<ReturnType<typeof createDb>>;
let repo: ReturnType<typeof createAssetRepository>;
let changeBeforeWrite: string | undefined;

// 在真实 UPDATE 发给 PGlite 前插入确定性的竞争修改。事务内和原来的非事务调用均走真实 SQL。
function interceptWrite(driver: Pick<typeof opened.client, "query" | "exec">) {
  const execute = driver.query.bind(driver);
  driver.query = (async (...args: Parameters<typeof driver.query>) => {
    if (changeBeforeWrite && /update "asset_files" set/i.test(args[0])) {
      const change = changeBeforeWrite;
      changeBeforeWrite = undefined;
      await driver.exec(change);
    }
    return execute(...args);
  }) as typeof driver.query;
}

beforeAll(async () => {
  opened = await createDb();
  const { client } = opened;
  interceptWrite(client);
  const transaction = client.transaction.bind(client);
  client.transaction = (async (callback) =>
    transaction(async (tx) => {
      interceptWrite(tx);
      return callback(tx);
    })) as typeof client.transaction;
  repo = createAssetRepository(opened.db, deps);
  await client.exec(`
    insert into account_groups(id,user_id,name,created_at,updated_at)
    values ('g1','u','当前组','${now}','${now}'),('g2','u','来源组','${now}','${now}');
    insert into assets(id,user_id,group_id,account_id,current_file_id,asset_type,name,created_at,updated_at)
    values ('a','u','g2',null,'fa','video','共享视频','${now}','${now}'),
           ('z','u','g1',null,'fz','video','本组视频','${now}','${now}'),
           ('l','u',null,'acct','fl','video','兼容账号','${now}','${now}');
    insert into asset_files(id,asset_id,version_number,storage_key,mime_type,file_size,created_at)
    values ('fa','a',1,'shared','video/mp4',123,'${now}'), ('fz','z',1,'mine','video/mp4',123,'${now}'),
           ('f2','z',2,'next','video/mp4',123,'${now}'), ('fl','l',1,'legacy','video/mp4',123,'${now}');
    insert into resource_access_grants(id,user_id,target_group_id,resource_type,resource_id,origin_group_id,migration_id,created_at)
    values ('share','u','g1','asset','a','g2','m','${now}');
  `);
});

beforeEach(async () => {
  changeBeforeWrite = undefined;
  await opened.client.exec(`
    update account_groups set status='active';
    update assets set current_file_id='fz' where id='z';
    update asset_files set width=1920,height=1080,duration_ms=1000,media_metadata='{}';
    update asset_files set storage_key='mine',checksum='' where id='fz';
  `);
});
afterAll(async () => {
  await opened?.client.close();
});

async function file(id: string) {
  const [row] = await opened.db.select().from(assetFiles).where(eq(assetFiles.id, id));
  return row!;
}

it.each(["gallery", "list"] as const)(
  "%s 共享只读视频仍展示，仅对本组旧视频执行探测并写回",
  async (entry) => {
    const headObject = vi.fn(async () => ({
      mimeType: "video/mp4",
      fileSize: 123,
      checksum: "real",
      mediaMetadata: {},
      ...patch,
    }));
    const storage = {
      ...createMockObjectStorage({ nextKey: () => "unused" }),
      kind: "local-fs" as const,
      headObject,
    };
    const service = createAssetsService(repo, async () => storage, deps);
    const page =
      entry === "gallery"
        ? await service.gallery(ctx, ENDPOINTS.getAssetGallery.query.parse({}))
        : await service.listAssetPage(ctx, { limit: 20, cursor: null });
    expect(page.rows.map((row) => row.id)).toEqual(["a", "z"]);
    expect(page.files.get("fa")?.durationMs).toBe(1000);
    await vi.waitFor(async () => expect((await file("fz")).durationMs).toBe(12345));
    expect.soft((await file("fa")).durationMs).toBe(1000);
    expect(headObject).toHaveBeenCalledOnce();
    expect(headObject).toHaveBeenCalledWith("mine");
    expect(
      (await service.listAssetPage(ctx, { limit: 20, cursor: null })).files.get("fz")?.durationMs,
    ).toBe(12345);
  },
);

it("即使绕过候选筛选，仓储也不会把只读共享当成写权限", async () => {
  expect(await repo.backfillLegacyMediaMetadata("u", "a", "fa", patch, scope)).toBe(false);
  expect((await file("fa")).durationMs).toBe(1000);
});

it("探测返回前原组已归档，跳过写回，原有读取仍可用", async () => {
  await opened.client.exec("update account_groups set status='archived' where id='g1'");
  expect(await repo.backfillLegacyMediaMetadata("u", "z", "fz", patch, scope)).toBe(false);
  expect((await file("fz")).durationMs).toBe(1000);
  expect(await repo.getAsset("u", "z", scope)).toMatchObject({ id: "z" });
});

it("无初始账号组的兼容账号能修复自己的视频，修复不能覆盖有效值", async () => {
  expect(await repo.backfillLegacyMediaMetadata("u", "l", "fl", patch, "acct")).toBe(true);
  expect(await repo.backfillLegacyMediaMetadata("u", "l", "fl", { ...patch, width: 1600 }, "acct")).toBe(
    false,
  );
  expect(await file("fl")).toMatchObject({
    width: 1280,
    mediaMetadata: { legacyMediaProbeBackfilledAt: now },
  });
});

it("兼容账号已迁入新组时，不允许沿旧归属写入", async () => {
  await opened.client
    .exec(`insert into account_group_memberships(id,user_id,group_id,platform_account_id,joined_at)
    values('migration','u','g2','acct','${now}')`);
  try {
    expect(await repo.backfillLegacyMediaMetadata("u", "l", "fl", patch, "acct")).toBe(false);
    expect((await file("fl")).durationMs).toBe(1000);
  } finally {
    await opened.client.exec("delete from account_group_memberships where id='migration'");
  }
});

it.each([
  ["高度", "height=1440", { height: 1440 }],
  ["文件位置", "storage_key='replacement'", { storageKey: "replacement" }],
  ["校验值", "checksum='replacement'", { checksum: "replacement" }],
] as const)("视频探测完成前手动修正了%s，不覆盖该次修改", async (_field, change, expected) => {
  const storage = {
    ...createMockObjectStorage({ nextKey: () => "unused" }),
    kind: "local-fs" as const,
    async headObject() {
      await opened.client.exec(`update asset_files set ${change} where id='fz'`);
      return { mimeType: "video/mp4", fileSize: 123, checksum: "real", mediaMetadata: {}, ...patch };
    },
  };
  const write = vi.spyOn(repo, "backfillLegacyMediaMetadata");
  try {
    const service = createAssetsService(repo, async () => storage, deps);
    await service.gallery(ctx, ENDPOINTS.getAssetGallery.query.parse({}));
    await vi.waitFor(() => expect(write).toHaveBeenCalledOnce());
    await expect(write.mock.results[0]?.value).resolves.toBe(false);
    expect(await file("fz")).toMatchObject({ ...expected, durationMs: 1000 });
  } finally {
    write.mockRestore();
  }
});

it("实际更新前已切换现用文件，新旧文件均不改", async () => {
  changeBeforeWrite = "update assets set current_file_id='f2' where id='z'";
  expect(await repo.backfillLegacyMediaMetadata("u", "z", "fz", patch, scope)).toBe(false);
  expect(changeBeforeWrite).toBeUndefined();
  expect((await file("fz")).durationMs).toBe(1000);
  expect((await file("f2")).durationMs).toBe(1000);
});

it("实际更新前写入的其他元数据必须保留", async () => {
  changeBeforeWrite = `update asset_files set media_metadata='{"note":"保留"}' where id='fz'`;
  expect(await repo.backfillLegacyMediaMetadata("u", "z", "fz", patch, scope)).toBe(true);
  expect(changeBeforeWrite).toBeUndefined();
  expect((await file("fz")).mediaMetadata).toMatchObject({
    note: "保留",
    legacyMediaProbeBackfilledAt: now,
  });
});

it("并发探针先确认了真实 1 秒视频时不能再改值", async () => {
  changeBeforeWrite = `update asset_files set media_metadata='{"legacyMediaProbeBackfilledAt":"earlier"}' where id='fz'`;
  expect(await repo.backfillLegacyMediaMetadata("u", "z", "fz", patch, scope)).toBe(false);
  expect(changeBeforeWrite).toBeUndefined();
  expect(await file("fz")).toMatchObject({
    durationMs: 1000,
    mediaMetadata: { legacyMediaProbeBackfilledAt: "earlier" },
  });
});
