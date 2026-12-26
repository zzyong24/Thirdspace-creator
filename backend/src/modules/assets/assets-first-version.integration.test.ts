import { afterEach, beforeEach, expect, it } from "vitest";
import { createDb, eq } from "@creatoros/backend";
import { ENDPOINTS, type RequestContext } from "@creatoros/contract";
import { assets, assetFiles, assetUploads } from "./assets.db-schema";
import { createAssetRepository, type AssetRow } from "./assets.repository";
import { createAssetsService } from "./assets.service";
import { createAssetsTransport } from "./assets.transport";
import { createMockObjectStorage } from "./object-storage";

const now = "2026-12-26T00:00:00.000Z";
const group: RequestContext = { userId: "u", groupId: "g", source: "user", requestId: "req" };
const image = { assetType: "image", mimeType: "image/png", bytes: new Uint8Array([1, 2, 3]), name: "图片" };
let store: Awaited<ReturnType<typeof createDb>>;

beforeEach(async () => {
  store = await createDb();
  await store.client.exec(`
    INSERT INTO account_groups(id, user_id, name, created_at, updated_at)
    VALUES ('g', 'u', '甲', '${now}', '${now}'), ('h', 'u', '乙', '${now}', '${now}');
  `);
});
afterEach(async () => { await store?.client.close(); });

function setup(nextKey = () => "image.png") {
  let seq = 0;
  const storage = createMockObjectStorage({ nextKey });
  const indexed: AssetRow[] = [];
  const deps = {
    now: () => now,
    nextId: (prefix: string) => prefix + "-" + ++seq,
    onAssetChanged: async (_ctx: RequestContext, row: AssetRow) => { indexed.push(row); },
  };
  const repo = createAssetRepository(store.db, deps);
  const service = createAssetsService(repo, async () => storage, deps);
  const transport = createAssetsTransport(() => service);
  async function gallery(ctx: RequestContext) {
    const op = ENDPOINTS.getAssetGallery;
    const response = await transport.request(op, { query: op.query.parse({}) } as never, ctx);
    return op.response.parse((response as { data: unknown }).data);
  }
  return { service, storage, indexed, gallery };
}

it("首版文件写入冲突时，生成和待确认素材都不能留下空指针行或发出索引通知", async () => {
  const { service, indexed, gallery } = setup();
  const first = await service.createGeneratedAsset(group, image);
  // 同一存储键已属于首件素材。两个失败都发生在写入素材行之后的真实唯一约束上。
  const results = await Promise.allSettled([false, true].map(pending =>
    service.createGeneratedAsset(group, { ...image, name: "冲突", pending }),
  ));
  expect(results.map(result => result.status)).toEqual(["rejected", "rejected"]);
  expect(indexed).toEqual([first]);
  expect.soft(await store.db.select().from(assets)).toEqual([first]);
  expect(await store.db.select().from(assetFiles)).toMatchObject([{
    id: first.currentFileId, assetId: first.id, versionNumber: 1, fileSize: 3,
  }]);
  expect(await gallery(group)).toMatchObject({ total: 1, items: [{ id: first.id, currentFileId: first.currentFileId }] });
});

it("无账号组内的待确认首版与旧账号首版按原归属提交，确认可重放", async () => {
  const { service, gallery } = setup();
  const legacy: RequestContext = { ...group, groupId: undefined, accountId: "legacy" };
  const pending = await service.createGeneratedAsset(group, { ...image, pending: true, description: "  待确认  " });
  const old = await service.createGeneratedAsset(legacy, image);
  expect(pending).toMatchObject({ groupId: "g", accountId: null, description: "待确认", status: "pending" });
  expect(old).toMatchObject({ accountId: "legacy", status: "active" });
  expect((await gallery(group)).total).toBe(0);
  expect((await gallery(legacy)).items.map(row => row.id)).toEqual([old.id]);
  await expect(service.commitPendingAsset({ ...group, groupId: "h" }, pending.id)).rejects.toThrow();
  const published = await service.commitPendingAsset(group, pending.id);
  expect(await service.commitPendingAsset(group, pending.id)).toEqual(published);
  expect((await gallery(group)).items).toMatchObject([{ id: pending.id, currentFileId: pending.currentFileId, fileSize: 3 }]);
  expect(await store.db.select().from(assetFiles)).toHaveLength(2);
});

it.each([false, true])("上传只复用父素材匹配的当前文件，完成可重放（错指针=%s）", async (invalid) => {
  let key = 0;
  const { service, storage, gallery } = setup(() => "file-" + ++key);
  const head = storage.headObject.bind(storage);
  storage.headObject = async id => ({ ...(await head(id)), checksum: "same-bytes" });
  const deleted: string[] = [];
  storage.deleteObject = async id => { deleted.push(id); };
  const existing = await service.createGeneratedAsset(group, image);
  if (invalid) {
    const foreign = await service.createGeneratedAsset({ ...group, groupId: "h" }, image);
    await store.db.update(assets).set({ currentFileId: foreign.currentFileId }).where(eq(assets.id, existing.id));
  }
  const session = await service.createUpload(group, { assetType: "image", mimeType: "image/png", fileSize: 3 });
  const complete = () => service.completeUpload(group, session.uploadId, { name: "新图" });
  const result = await complete();
  expect(await complete()).toEqual(result);
  expect.soft(deleted).toEqual(invalid ? [] : [session.storageKey]);
  expect.soft(result.id).toBe(invalid ? session.assetId : existing.id);
  expect((await gallery(group)).items.find(item => item.id === result.id)?.fileSize).toBe(3);
});

it("生成探测期间组被归档，不写入素材或文件", async () => {
  const { service, storage, indexed } = setup();
  const head = storage.headObject.bind(storage);
  storage.headObject = async id => {
    const result = await head(id);
    await store.client.exec("UPDATE account_groups SET status='archived' WHERE id='g'");
    return result;
  };
  await expect(service.createGeneratedAsset(group, image)).rejects.toMatchObject({ name: "OwnershipError" });
  expect(await store.db.select().from(assets)).toHaveLength(0);
  expect(await store.db.select().from(assetFiles)).toHaveLength(0);
  expect(indexed).toHaveLength(0);
});

it("普通上传首次写文件失败时保留原会话，重试后只有一件素材和一个文件", async () => {
  const { service, indexed, gallery } = setup();
  const session = await service.createUpload(group, { assetType: "image", mimeType: "image/png", fileSize: 3 });
  const complete = () => service.completeUpload(group, session.uploadId, { name: image.name });
  await store.client.exec("ALTER TABLE asset_files ADD CONSTRAINT simulate_failure CHECK (file_size <> 3)");
  await expect(complete()).rejects.toThrow();
  expect(await store.db.select().from(assetUploads)).toMatchObject([{
    id: session.uploadId, status: "created", completedAssetFileId: null,
  }]);
  expect(indexed).toHaveLength(0);
  expect((await gallery(group)).total).toBe(0);
  await store.client.exec("ALTER TABLE asset_files DROP CONSTRAINT simulate_failure");
  const result = await complete();
  expect(await complete()).toEqual(result);
  expect((await gallery(group)).items).toMatchObject([{ id: session.assetId, currentFileId: result.currentFileId }]);
  expect(await store.db.select().from(assetFiles)).toMatchObject([{
    id: result.currentFileId, assetId: result.id, versionNumber: 1,
  }]);
});
