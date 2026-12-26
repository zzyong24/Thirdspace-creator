import { beforeAll, afterAll, it, expect, vi } from "vitest";
import { ENDPOINTS, type RequestContext } from "@creatoros/contract";
import { createDb } from "@creatoros/backend";
import { createAssetRepository } from "./assets.repository";
import { createAssetsService } from "./assets.service";
import { createAssetsTransport } from "./assets.transport";
import { createMockObjectStorage } from "./object-storage";

const now = "2026-01-01T01:00:00.000Z";
const ctx: RequestContext = { userId: "u", groupId: "g1", requestId: "req", source: "user" };
let db: Awaited<ReturnType<typeof createDb>>;
let service: ReturnType<typeof createAssetsService>;
const storage = createMockObjectStorage({ nextKey: () => "key" });

beforeAll(async () => {
  db = await createDb();
  const deps = { now: () => now, nextId: (prefix: string) => prefix + "-test" };
  service = createAssetsService(createAssetRepository(db.db, deps), async () => storage, deps);
  await db.client.exec(`
    insert into account_groups(id,user_id,name,created_at,updated_at) values
      ('g1','u','目标','${now}','${now}'),('g2','u','来源','${now}','${now}');
    insert into assets(id,user_id,group_id,asset_type,name,description,created_at,updated_at)
      select 'a'||lpad(i::text,3,'0'),'u','g1','image','图片'||i,'描述','${now}','${now}' from generate_series(1,24) i;
    insert into assets(id,user_id,group_id,asset_type,name,status,created_at,updated_at) values
      ('last','u','g2','document','共享文档','active','${now}','${now}'),
      ('revoked','u','g2','video','已撤回','active','${now}','${now}'),
      ('other','v','g1','image','其他用户','active','${now}','${now}'),
      ('trash','u','g1','audio','回收','deleted','${now}','${now}');
    insert into resource_access_grants(id,user_id,target_group_id,resource_type,resource_id,origin_group_id,migration_id,created_at,revoked_at) values
      ('grant1','u','g1','asset','last','g2','m','${now}',null),
      ('grant2','u','g1','asset','revoked','g2','m','${now}','${now}');
    update assets set current_file_id='f'||id;
    insert into asset_files(id,asset_id,version_number,storage_key,mime_type,file_size,created_at)
      select current_file_id,id,1,current_file_id,'image/png',420,created_at from assets;
    update assets set current_file_id='fother' where id='a005';
    insert into projects(id,user_id,group_id,title,creation_mode,status,current_stage,started_at,created_at,updated_at)
      select p,'u',case when p='private' then 'g2' else 'g1' end,p,'manual','active','research','${now}','${now}','${now}'
      from unnest(array['p1','p2','empty','private']) p;
    insert into material_links(id,user_id,group_id,project_id,entity_type,entity_id,created_at) values
      ('l1','u','g1','p1','asset','last','${now}'),('l2','u','g1','p2','asset','last','${now}'),
      ('l3','u','g1','p2','asset','a002','${now}'),('l4','u','g2','private','asset','revoked','${now}');
    insert into tags(id,user_id,name,created_at,updated_at) values
      ('t1','u','MARK_10%','${now}','${now}'),('t2','u','蓝色','${now}','${now}'),('t3','v','别人的标签','${now}','${now}');
    insert into entity_tags(id,user_id,tag_id,entity_type,entity_id,created_at) values
      ('e2','u','t2','asset','last','${now}'),('e1','u','t1','asset','last','${now}'),('e3','v','t3','asset','last','${now}');
  `);
});
afterAll(async () => {
  await db?.client.close();
});

async function read(query: Record<string, unknown> = {}, scope = ctx) {
  const op = ENDPOINTS.getAssetGallery;
  const transport = createAssetsTransport(() => service);
  const response = await transport.request(op, { query: op.query.parse(query) } as never, scope);
  return op.response.parse((response as { data: unknown }).data);
}

it("文件批读与所属素材使用同一可读范围，保留有效共享、历史版和回收项", async () => {
  await db.client.exec(`
    insert into asset_files(id,asset_id,version_number,storage_key,mime_type,file_size,created_at)
      values ('history','a001',2,'history','image/png',420,'${now}');
  `);
  const visible = await service.listFilesByIds(ctx, ["fa001", "flast", "ftrash", "frevoked", "fother", "history"]);
  expect(visible.map(file => file.id).sort()).toEqual(["fa001", "flast", "ftrash", "history"]);
  const owner = await service.listFilesByIds({ ...ctx, groupId: "g2" }, ["flast", "frevoked", "fa001"]);
  expect(owner.map(file => file.id).sort()).toEqual(["flast", "frevoked"]);
  expect(await service.listFilesByIds(ctx, [])).toEqual([]);
});

it("旧库缺文件素材不拖垮同页、搜索和旧列表，不借用其他文件", async () => {
  const group = { ...ctx, userId: "legacy", groupId: "legacy-g" };
  await db.client.exec(`
    insert into account_groups(id,user_id,name,created_at,updated_at) values
      ('legacy-g','legacy','历史','${now}','${now}');
    insert into assets(id,user_id,group_id,asset_type,name,current_file_id,created_at,updated_at) values
      ('legacy-1','legacy','legacy-g','image','遗留',null,'${now}','${now}'),
      ('legacy-2','legacy','legacy-g','image','正常','legacy-file','${now}','${now}');
    insert into asset_files(id,asset_id,version_number,storage_key,mime_type,file_size,created_at) values
      ('legacy-file','legacy-2',1,'legacy-file','image/png',422,'${now}');
  `);
  const missing = { id: "legacy-1", currentFileId: "", fileSize: null, mimeType: null, sourceUrl: null };
  const gallery = await read({ projectList: "used" }, group);
  expect(gallery.total).toBe(2);
  expect(gallery.items).toMatchObject([missing, { id: "legacy-2", fileSize: 422 }]);
  expect((await read({ q: "遗留" }, group)).items).toMatchObject([missing]);
  const list = ENDPOINTS.listAssets;
  const result = await createAssetsTransport(() => service)
    .request(list, { query: list.query.parse({}) } as never, group);
  const rows = list.response.array().parse((result as { data: unknown }).data);
  expect(rows).toHaveLength(2);
  expect(rows.find(row => row.id === "legacy-1")).toMatchObject(missing);
});

it("等价 Unicode 写法也有唯一稳定次序，跨首屏、次页和直达不会重漏", async () => {
  const group = { ...ctx, userId: "accent-user", groupId: "accent-g" };
  const decomposed = "e\u0301";
  const single = "\u00e9";
  await db.client.exec(`
    insert into account_groups(id,user_id,name,created_at,updated_at) values
      ('accent-g','accent-user','同音','${now}','${now}');
    insert into assets(id,user_id,group_id,asset_type,name,current_file_id,created_at,updated_at)
      select k,'accent-user','accent-g','image','同一时间','file-'||k,
        case when k like 'older-%' then '2025-01-01T01:00:00Z' else '${now}' end, '${now}'
      from unnest(array['older-2','older-4','${decomposed}','${single}','older-3','older-0','older-1']) as k;
    insert into asset_files(id,asset_id,version_number,storage_key,mime_type,file_size,created_at)
      select current_file_id,id,1,current_file_id,'image/png',422,created_at from assets where user_id='accent-user';
  `);
  const filter = { projectList: "used", pageSize: 1 };
  const first = await read(filter, group);
  const second = await read({ ...filter, page: 2 }, group);
  expect([first.items[0]?.id, second.items[0]?.id]).toEqual([decomposed, single]);
  expect((await read({ ...filter, itemId: decomposed }, group)).page).toBe(1);
  expect((await read({ ...filter, itemId: single }, group)).page).toBe(2);
});

it("首屏只读取本页排序键及同时间的边界项，分类计数、大小写次序和授权不变", async () => {
  const group = { ...ctx, userId: "first-owner", groupId: "first-group" };
  await db.client.exec(`
    insert into account_groups(id,user_id,name,created_at,updated_at) values
      ('first-group','first-owner','首屏','${now}','${now}');
    insert into assets(id,user_id,group_id,asset_type,name,created_at,updated_at)
      select 'old-'||i,'first-owner','first-group','image','旧图','${now}','${now}' from generate_series(1,100) i;
    insert into assets(id,user_id,group_id,asset_type,name,created_at,updated_at)
      select id,'first-owner','first-group','image','同一时刻','2026-01-01T01:00:01.500Z','${now}'
      from unnest(array['q-A','q-a','q_4','q9','q.3','齐']) id;
    insert into assets(id,user_id,group_id,asset_type,name,created_at,updated_at) values
      ('new','first-owner','first-group','image','最新','2026-01-01T01:00:01Z','${now}'),
      ('doc','first-owner','first-group','document','资料','2026-01-02T01:00:01Z','${now}');
    update assets set current_file_id='nfile'||id where user_id='first-owner';
    insert into asset_files(id,asset_id,version_number,storage_key,mime_type,file_size,created_at)
      select current_file_id,id,1,current_file_id,'image/png',420,created_at from assets where user_id='first-owner';
  `);
  const transaction = db.client.transaction.bind(db.client);
  const returned: number[] = [];
  const calls = vi.spyOn(db.client, "transaction").mockImplementation((callback) =>
    transaction(async (tx) => {
      const query = tx.query.bind(tx);
      tx.query = async <T>(...args: Parameters<typeof query>) => {
        const result = await query<T>(...args);
        returned.push(result.rows.length);
        return result;
      };
      return callback(tx);
    }),
  );
  try {
    const first = await read({ projectList: "used", type: "image", pageSize: 3 }, group);
    const tied = ["q-A", "q-a", "q_4", "q9", "q.3", "齐"].sort((a, b) => a.localeCompare(b));
    expect(first).toMatchObject({ total: 107, typeCounts: { image: 107, document: 1 } });
    expect(first.items.map((a) => a.id)).toEqual(["new", ...tied.slice(0, 2)]);
    expect(Math.max(...returned)).toBeLessThanOrEqual(7);
    returned.length = 0;
    const hit = await read({ projectList: "used", q: "最新", pageSize: 3 }, group);
    expect(hit).toMatchObject({ total: 1, typeCounts: { image: 107, document: 1 } });
    expect(hit.items.map((a) => a.id)).toEqual(["new"]);
    expect(Math.max(...returned)).toBeLessThanOrEqual(2);
    expect(
      (await read({ projectList: "used", type: "image", pageSize: 3, page: 2 }, group)).items.map(
        (a) => a.id,
      ),
    ).toEqual(tied.slice(2, 5));
    expect((await read({ projectList: "used", type: "video", pageSize: 3 }, group)).total).toBe(0);
    expect((await read({ projectList: "used", pageSize: 3 }, group)).items.map((a) => a.id)).toEqual([
      "doc",
      "new",
      tied[0],
    ]);
    expect(
      (await read({ projectList: "used", itemId: "old-1", pageSize: 3 }, group)).page,
    ).toBeGreaterThan(1);
  } finally {
    calls.mockRestore();
  }
});

it("普通画廊可以只投影本页用到的项目，保留文件夹中的空项目和完整计数", async () => {
  const first = await read({ projectList: "used" });
  expect(first.projects).toEqual([{ id: "p2", title: "p2" }]);
  expect(first.usage.map((l) => l.id)).toEqual(["l3"]);
  const empty = await read({ projectList: "used", q: "找不到的项目" });
  expect(empty.projects).toEqual([]);
  const folders = await read({ view: "byProject", projectList: "used" });
  expect(Object.fromEntries(folders.projects.map((p) => [p.id, p.count]))).toEqual({
    empty: 0,
    p1: 1,
    p2: 2,
  });
});

it("目录按授权项目数翻页，空目录与通用素材不按素材总数或关联重复分页", async () => {
  const q = { view: "byProject", projectList: "paged", pageSize: 2 };
  const page = await read(q);
  expect(page).toMatchObject({
    page: 1,
    projectTotal: 3,
    total: 25,
    generalCount: 23,
    items: [],
    projects: [
      { id: "empty", count: 0 },
      { id: "p1", count: 1 },
    ],
  });
  expect(await read({ ...q, page: 999, q: "mark_10%" })).toMatchObject({
    page: 2,
    projectTotal: 3,
    total: 1,
    generalCount: 0,
    projects: [{ id: "p2", count: 1 }],
  });
  const detail = await read({ ...q, projectId: "p2", page: 2, pageSize: 1 });
  expect(detail).toMatchObject({ total: 2, page: 2, items: [{ id: "last" }] });
  expect(detail.projects.map((p) => p.id).sort()).toEqual(["p1", "p2"]);
  expect(await read({ ...q, projectId: "private" })).toMatchObject({
    total: 0,
    projects: [],
    items: [],
  });
  expect(await read({ ...q, unfiled: true, type: "image", page: 11 })).toMatchObject({
    page: 11,
    total: 23,
    generalCount: 23,
    projects: [],
  });
  expect(await read({ ...q, page: 2, q: "不存在" })).toMatchObject({
    projectTotal: 3,
    total: 0,
    generalCount: 0,
    projects: [{ id: "p2", count: 0 }],
  });
});

it("旧列表和详情的错误文件指针不能带入其他素材的摘要与文本", async () => {
  const transport = createAssetsTransport(() => service);
  const { data: rows } = (await transport.request(
    ENDPOINTS.listAssets,
    { query: { page: 1, pageSize: 24 } } as never,
    ctx,
  )) as { data: { id: string }[] };
  const { data: item } = (await transport.request(
    ENDPOINTS.getAsset,
    { params: { assetId: "a005" } } as never,
    ctx,
  )) as { data: unknown };
  for (const row of [item, rows.find((r) => r.id === "a005")]) {
    expect(row).toMatchObject({
      id: "a005",
      fileSize: null,
      mimeType: null,
      extractedText: null,
      materialSummary: null,
    });
  }
});

it("在授权全集中统计、定位和分页，过滤撤销与异主，文件须匹配素材", async () => {
  const first = await read();
  expect(first.total).toBe(25);
  expect(first.items).toHaveLength(24);
  expect(first.items.map((a) => a.id)).toEqual(
    Array.from({ length: 24 }, (_, i) => "a" + String(i + 1).padStart(3, "0")),
  );
  expect(first.items[4]?.fileSize).toBeNull();
  expect(first.items[0]?.fileSize).toBe(420);
  expect(first.usage.map((l) => l.id)).toEqual(["l3"]);
  expect(first.typeCounts).toMatchObject({ image: 24, document: 1, audio: 0 });
  expect(first.projects.map((p) => p.id).sort()).toEqual(["empty", "p1", "p2"]);
  const selected = await read({ itemId: "last" });
  expect(selected.page).toBe(2);
  expect(selected.items.map((a) => a.id)).toEqual(["last"]);
  expect(selected.usage.map((l) => l.id)).toEqual(["l2", "l1"]);
  expect((await read({ page: 99 })).items).toEqual(selected.items);
  expect((await read({ view: "trash" })).items.map((a) => a.id)).toEqual(["trash"]);
  expect((await read({}, { ...ctx, groupId: "g2" })).total).toBe(2);
});
it("保留字面搜索、跨字段空格、授权标签次序和过滤前计数", async () => {
  const found = await read({ q: " mark_10% 蓝色 ", type: "document" });
  expect(found.items.map((a) => a.id)).toEqual(["last"]);
  expect(found.items[0]?.tags?.map((t) => t.name)).toEqual(["MARK_10%", "蓝色"]);
  expect(found.typeCounts.image).toBe(24);
  expect((await read({ q: "图片1 描述" })).items.map((a) => a.id)).toEqual(["a001"]);
  expect((await read({ q: "mark%" })).total).toBe(0);
  expect((await read({ q: "别人" })).total).toBe(0);
  expect((await read({ q: "描述" })).total).toBe(24);
  expect((await read({ q: "图片1" })).total).toBe(11);
  expect((await read({ q: "_10%" })).items.map((a) => a.id)).toEqual(["last"]);
  expect((await read({ q: "蓝色" })).items[0]?.tags?.map((t) => t.name)).toEqual(["MARK_10%", "蓝色"]);
  expect((await read({ q: "蓝色", view: "byProject", projectId: "p2" })).total).toBe(1);
  expect((await read({ q: "已撤回" })).total).toBe(0);
  expect((await read({ q: "蓝色", type: "image" })).total).toBe(0);
});
it("先按项目去重关联，再分页，保留空项目、通用素材和一件多用", async () => {
  const folders = await read({ view: "byProject" });
  expect(folders.items).toHaveLength(0);
  expect(Object.fromEntries(folders.projects.map((p) => [p.id, p.count]))).toEqual({
    p1: 1,
    p2: 2,
    empty: 0,
  });
  expect(folders.generalCount).toBe(23);
  expect((await read({ view: "byProject", projectId: "p1" })).items.map((a) => a.id)).toEqual(["last"]);
  expect(
    (await read({ view: "byProject", projectId: "p2", pageSize: 1, page: 2 })).items.map((a) => a.id),
  ).toEqual(["last"]);
  expect((await read({ view: "byProject", projectId: "private" })).total).toBe(0);
  expect((await read({ view: "byProject", unfiled: true })).total).toBe(23);
});
it("估算仅读取有权的现用文件元数据，不拿正文和跨项目文件", async () => {
  const get = vi.spyOn(storage, "getObject");
  try {
    const rows = await service.listAssetMetadata(ctx, [
      "a001",
      "a001",
      "a005",
      "last",
      "revoked",
      "other",
      "trash",
    ]);
    expect(rows.map((a) => a.assetId).sort()).toEqual(["a001", "last"]);
    expect(rows[0]).toMatchObject({ mimeType: "image/png", fileSize: 420 });
    expect(get).not.toHaveBeenCalled();
  } finally {
    get.mockRestore();
  }
});
it("素材包只读取仍可用的关联文件，保留已归档文件但跳过回收项", async () => {
  const get = vi.spyOn(storage, "getObject").mockResolvedValue(new Uint8Array([2, 4, 6]));
  try {
    await db.client.exec("UPDATE assets SET status='archived' WHERE id='a003'");
    const trash = await service.getAssetBytes(ctx, "trash", { forMaterialExport: true });
    expect(trash).toBeNull();
    expect(get).not.toHaveBeenCalled();
    const rows = await service.listAssetMetadata(ctx, ["a003", "trash", "revoked", "other", "a005"]);
    expect(rows.map((a) => a.assetId)).toEqual(["a003"]);
    expect(
      (await service.getAssetBytes(ctx, "a003", { forMaterialExport: true }))?.bytes.byteLength,
    ).toBe(3);
    // 回收站预览等非导出功能仍可访问本人有权的文件。
    expect((await service.getAssetBytes(ctx, "trash"))?.bytes.byteLength).toBe(3);
    expect(get).toHaveBeenCalledTimes(2);
  } finally {
    get.mockRestore();
    await db.client.exec("UPDATE assets SET status='active' WHERE id='a003'");
  }
});
