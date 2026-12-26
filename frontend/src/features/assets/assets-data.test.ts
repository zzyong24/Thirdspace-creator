/**
 * Unit tests for the Assets Center READ-side assembly (GAP-AST-1).
 *
 * Locks the 读侧做真 contract of `buildAssetsViewModelReal`:
 *   - gallery summaries come from REAL `assets.list` rows,
 *   - 用料历史 (usageHistory) is the REAL `materialLinks.list` asset edges,
 *     paginated once for the gallery, title resolved from projects.list,
 *   - [T-115] 存储 used/total come from REAL `settings.storage.get` (与设置页同源);
 *     a getStorage read failure degrades honestly (used 0 / no 分母), NOT to a
 *     fixture 50GB cap,
 *   - a usage-history read failure contributes no usage rows (never throws),
 *   - a SUCCESSFUL-but-empty assets read returns the honest empty VM (NOT seed),
 *   - an outright assets-read FAILURE returns the error tri-state (state:"error",
 *     empty placeholder VM) — it does NOT fabricate the whole fixture VM.
 *
 * The contract client is injected (a hand-rolled fake) so the test never touches
 * the real in-process backend. The server composition root is mocked so importing
 * the helper does not boot pglite.
 */

import { describe, expect, it, vi } from "vitest";

// The helper imports the server composition root for its default client param;
// mock it so importing the module does not boot pglite (every test injects a
// fake client, so the default is never actually called).
const session = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session.server", () => ({ resolveSession: session }));
vi.mock("@/lib/contract-client.server", () => ({ client: {}, createServerClient: () => fakeClient({}) }));

import { buildAssetsViewModelReal, readAssetsPageData } from "./assets-data";
import type { AssetsDataClient } from "./assets-data";
import AssetsRoutePage from "@/app/(creator)/assets/page";

// A canonical asset id that exists in the fixture asset_files so the summary
// resolves a real fileSize (so the 弱真 storage sum is non-zero).
import { canonicalDataset } from "@/fixtures/canonical";

const firstFile = canonicalDataset.assetFiles[0]!;
const firstAsset =
  canonicalDataset.assets.find((a) => a.currentFileId === firstFile.id) ??
  canonicalDataset.assets[0]!;

interface FakeData {
  readonly assets?:
    | ReadonlyArray<{
        id: string;
        currentFileId: string;
        assetType: "image" | "video" | "audio" | "document" | "subtitle";
        name: string;
        description: string;
        updatedAt: string;
      }>
    | "throw";
  readonly projects?: ReadonlyArray<{ id: string; title: string }> | "throw";
  readonly trashedAssets?: FakeData["assets"];
  readonly usageReadFailure?: boolean;
  // 按素材组织的测试关联数据；批量接口返回同一组边。
  readonly usage?: Record<
    string,
    | ReadonlyArray<{
        id: string;
        projectId: string;
        entityType: "knowledge" | "asset";
        entityId: string;
        role: string;
        stage: string;
        createdAt: string;
      }>
  >;
  // [T-115] settings.storage.get 真值; "throw" simulates a failed read (→ honest
  // degrade). Omit to leave getStorage unimplemented (also → throw → degrade).
  readonly storage?:
    | { usedBytes: number; totalBytes: number }
    | "throw";
}

it("画廊读取按 URL 条件直达，不重读全库或用料，保留完整统计",async()=>{
  const client=fakeClient({assets:"throw",storage:"throw"});
  const list=vi.spyOn(client,"listAssets");
  const usage=vi.spyOn(client,"listMaterialLinks");
  const gallery=client.getAssetGallery=vi.fn().mockResolvedValue({
    items:[{id:"selected",name:"选中",assetType:"document",description:"正文",tags:[],fileSize:22}],
    projects:[{id:"p",title:"分镜",count:1}],usage:[{id:"l",entityId:"selected",projectId:"p",role:"reference",stage:"script",createdAt:"2026-01-01T03:01:00Z"}],
    total:1,pageSize:12,page:1,typeCounts:{image:100,video:0,audio:0,document:1,subtitle:0},
  });
  const result=await buildAssetsViewModelReal(client,{view:"byProject",project:"p",type:"document",q:" 标记 ",item:"selected",pageSize:"12"});
  expect(gallery).toHaveBeenCalledExactlyOnceWith({params:undefined,body:undefined,query:{
    view:"byProject",projectList:"paged",type:"document",projectId:"p",unfiled:false,q:"标记",page:1,pageSize:12,itemId:"selected",
  }});
  expect(result.state).toBe("ready");
  expect(result.viewModel.usageHistory[0]?.projectTitle).toBe("分镜");
  expect(result.viewModel.assets[0]?.name).toBe("选中");
  expect(result.pageInfo?.typeCounts.image).toBe(100);
  expect(list).not.toHaveBeenCalled();
  expect(usage).not.toHaveBeenCalled();
});

it("存储统计未完成时，首屏已能显示本页素材，展开的存储卡继续返回真实用量",async()=>{
  const client=fakeClient({assets:"throw"});
  let release!:()=>void;
  const pending=new Promise<{usedBytes:number;totalBytes:number}>(resolve=>{
    release=()=>resolve({usedBytes:123456,totalBytes:4000000});
  });
  const storage=client.getStorage=vi.fn(()=>pending);
  const gallery=client.getAssetGallery=vi.fn().mockResolvedValue({
    items:[firstAsset],projects:[],usage:[],total:1,pageSize:24,page:1,
    typeCounts:{image:1,video:0,audio:0,document:0,subtitle:0},
  });
  const result=await readAssetsPageData(client,{});
  expect(result.viewModel.assets[0]?.id).toBe(firstAsset.id);
  expect(gallery).toHaveBeenCalledWith(expect.objectContaining({query:expect.objectContaining({projectList:"used"})}));
  expect(storage).toHaveBeenCalledOnce();
  release();
  expect(await result.viewModel.storage).toMatchObject({usedBytes:123456,totalBytes:4000000});
});

it("切组失权或网络失败后不启动全量读取，不返回旧项目与旧素材",async()=>{
  const client=fakeClient({assets:[firstAsset]});
  client.getAssetGallery=vi.fn().mockRejectedValue(Object.assign(Error("Not found"),{code:"OwnershipError"}));
  const list=vi.spyOn(client,"listAssets");
  const result=await buildAssetsViewModelReal(client,{});
  expect(result).toMatchObject({state:"error",projects:[],viewModel:{assets:[],usageHistory:[]}});
  expect(list).not.toHaveBeenCalled();
});

it.each(["byProject","trash"])("打开旧版 %s 时读取失败，不能把已关联素材列入通用素材或冒充空回收站",async view=>{
  const client=fakeClient({assets:[firstAsset],usageReadFailure:true,trashedAssets:"throw"});
  expect(await buildAssetsViewModelReal(client,{view})).toMatchObject({state:"error",viewModel:{assets:[]}});
});
it("旧版分页严格服从每次100条的上限，保留第101条",async()=>{
  const client=fakeClient({assets:Array.from({length:101},(_,i)=>({...firstAsset,id:"a"+i}))});
  const original=client.listAssets;
  client.listAssets=input=>{
    if(input.query.pageSize>100) throw new Error("受限");
    return original(input);
  };
  expect((await buildAssetsViewModelReal(client,{})).viewModel.assets).toHaveLength(101);
});

it.each([
  {view: "all", fullPages: 1000, tail: 0},
  {view: "trash", fullPages: 1999, tail: 1},
  {view: "all", fullPages: 2000, tail: 0},
])("旧素材读取 $view 在 $fullPages 个满页之后保留原容量和终止保护", async ({view, fullPages, tail}) => {
  const client = fakeClient({});
  // 模拟重叠页，每页只增加一条，走真实去重和终止判断，不在测试进程常驻二十万份正文。
  const common = Array.from({length: 99}, (_, i) => ({...firstAsset, id: "common-" + i}));
  let calls = 0;
  client.listAssets = async ({query}) => {
    if ((query.status === "deleted") !== (view === "trash")) return [];
    calls++;
    if (query.pageSize !== 100) throw new Error("旧接口每页最多 100 条");
    const row = {...firstAsset, id: "page-" + query.page};
    return query.page <= fullPages ? [...common, row] : tail ? [row] : [];
  };
  const result = await buildAssetsViewModelReal(client, {view, pageSize: "201"});
  if (fullPages === 2000) {
    expect(calls).toBe(2000);
    expect(result.state).toBe("error");
    expect(result.viewModel.assets).toEqual([]);
    return;
  }
  expect(result.state).toBe("ready");
  expect(calls).toBe(fullPages + 1);
  const rows = view === "trash" ? result.viewModel.trashedAssets : result.viewModel.assets;
  expect(rows).toHaveLength(common.length + fullPages + tail);
  expect(rows?.[0]?.id).toBe("common-0");
  expect(rows?.at(-1)?.id).toBe("page-" + (fullPages + tail));
});

function fakeClient(data: FakeData): AssetsDataClient {
  return {
    async listAssets({ query }) {
      const source =
        query.status === "deleted" ? data.trashedAssets : data.assets;
      if (source === "throw") throw new Error("assets read failed");
      const rows = source ?? [];
      const start = (query.page - 1) * query.pageSize;
      return rows.slice(start, start + query.pageSize);
    },
    async listProjects({ query }) {
      if (data.projects === "throw") throw new Error("projects read failed");
      const rows = data.projects ?? [];
      const start = (query.page - 1) * query.pageSize;
      return rows.slice(start, start + query.pageSize);
    },
    async listMaterialLinks({ query }) {
      if (data.usageReadFailure) throw new Error("usage read failed");
      const rows = Object.values(data.usage ?? {}).flat();
      const start = (query.page - 1) * query.pageSize;
      return rows.slice(start, start + query.pageSize);
    },
    async listAssetUsage({ params }) {
      const rows = data.usage?.[params.assetId];
      if (data.usageReadFailure) throw new Error("usage read failed");
      return rows ?? [];
    },
    async getStorage() {
      if (data.storage === undefined || data.storage === "throw") {
        throw new Error("storage read failed");
      }
      return data.storage;
    },
  };
}

it("同账号切视图保留搜索和上传组件，切组才整体重置", async () => {
  const page = async (groupId:string,search:Record<string,string>) => {
    session.mockResolvedValue({ctx:{userId:"u",groupId}});
    return AssetsRoutePage({searchParams:Promise.resolve(search)});
  };
  const all = await page("a",{});
  const folder = await page("a",{view:"byProject",project:"work",page:"2"});
  expect(folder.key).toBe(all.key);
  expect((await page("b",{})).key).not.toBe(all.key);
});

describe("buildAssetsViewModelReal (GAP-AST-1 读侧做真)", () => {
  it("[T-987] 1000 条素材批量读取全部关联，禁止逐素材查询风暴", async () => {
    const assets = Array.from({ length: 1000 }, (_, index) => ({
      id: `asset-${index}`, currentFileId: firstFile.id, assetType: "image" as const,
      name: `素材 ${index}`, description: "", updatedAt: "2026-06-01T00:00:00Z",
    }));
    const links = Array.from({ length: 201 }, (_, index) => ({
      id: `link-${index}`, entityId: `asset-${index}`, entityType: "asset",
      projectId: "proj-ok", role: "clip", stage: "production",
      createdAt: "2026-06-05T00:00:00Z",
    }));
    const rows = [...links,
      { ...links[0]!, id: "knowledge-link", entityType: "knowledge" },
      { ...links[0]!, id: "other-account-asset", entityId: "not-in-gallery" },
    ];
    const client = fakeClient({ assets, projects: [{ id: "proj-ok", title: "项目" }] });
    const perAsset = vi.spyOn(client, "listAssetUsage");
    const batch = vi.spyOn(client, "listMaterialLinks").mockImplementation(async ({ query }) =>
      rows.slice((query.page - 1) * query.pageSize, query.page * query.pageSize));
    const { state, viewModel } = await buildAssetsViewModelReal(client);
    expect(state).toBe("ready");
    expect(viewModel.assets).toHaveLength(1000);
    expect(viewModel.usageHistory).toHaveLength(201);
    expect(viewModel.usageHistory.at(-1)).toMatchObject({ id: "link-200", projectTitle: "项目" });
    expect(batch).toHaveBeenCalledTimes(3);
    expect(perAsset).not.toHaveBeenCalled();
  });

  it("[T-987] 空素材库不扫描关联", async () => {
    const client = fakeClient({ assets: [] });
    const batch = vi.spyOn(client, "listMaterialLinks");
    await buildAssetsViewModelReal(client);
    expect(batch).not.toHaveBeenCalled();
  });

  it("超过 200 条素材和 100 个项目时完整分页加载", async () => {
    const assets = Array.from({ length: 205 }, (_, index) => ({
      id: `asset-page-${index}`,
      currentFileId: firstFile.id,
      assetType: "image" as const,
      name: `素材 ${index}`,
      description: "",
      updatedAt: `2026-06-01T00:00:${String(index % 60).padStart(2, "0")}.000Z`,
    }));
    const projects = Array.from({ length: 105 }, (_, index) => ({
      id: `project-page-${index}`,
      title: `项目 ${index}`,
    }));
    const trashedAssets = Array.from({ length: 203 }, (_, index) => ({
      ...assets[index % assets.length]!,
      id: `trashed-page-${index}`,
      name: `回收站素材 ${index}`,
    }));
    const result = await buildAssetsViewModelReal(
      fakeClient({ assets, trashedAssets, projects }),
    );
    expect(result.viewModel.assets).toHaveLength(205);
    expect(result.viewModel.trashedAssets).toHaveLength(203);
    expect(result.projects).toHaveLength(105);
  });

  it("分页接口重复返回同一页时按 ID 无新增退出，不死循环", async () => {
    let activeCalls = 0;
    const repeated = Array.from({ length: 200 }, (_, index) => ({
      id: `asset-repeat-${index}`,
      currentFileId: firstFile.id,
      assetType: "image" as const,
      name: `重复页 ${index}`,
      description: "",
      updatedAt: "2026-06-01T00:00:00.000Z",
    }));
    const client = fakeClient({ assets: repeated });
    const result = await buildAssetsViewModelReal({
      ...client,
      async listAssets(input) {
        if (input.query.status === "deleted") return [];
        activeCalls += 1;
        return repeated;
      },
    });
    expect(result.viewModel.assets).toHaveLength(200);
    expect(activeCalls).toBe(2);
  });
  it("maps REAL assets.list rows to gallery summaries", async () => {
    const { viewModel } = await buildAssetsViewModelReal(
      fakeClient({
        assets: [
          {
            id: firstAsset.id,
            currentFileId: firstFile.id,
            assetType: "image",
            name: "真实素材",
            description: "desc",
            updatedAt: "2026-06-01T00:00:00.000Z",
          },
        ],
        projects: [],
      }),
    );
    expect(viewModel.assets).toHaveLength(1);
    expect(viewModel.assets[0]!.name).toBe("真实素材");
  });

  it("assembles 用料历史 from materialLinks.list edges (title resolved from projects)", async () => {
    const { viewModel } = await buildAssetsViewModelReal(
      fakeClient({
        assets: [
          {
            id: firstAsset.id,
            currentFileId: firstFile.id,
            assetType: "image",
            name: "素材甲",
            description: "d",
            updatedAt: "2026-06-01T00:00:00.000Z",
          },
        ],
        projects: [{ id: "proj-1", title: "项目甲" }],
        usage: {
          [firstAsset.id]: [
            {
              id: "link-asset-1",
              projectId: "proj-1",
              entityType: "asset",
              entityId: firstAsset.id,
              role: "clip",
              stage: "production",
              createdAt: "2026-06-10T00:00:00.000Z",
            },
          ],
        },
      }),
    );
    expect(viewModel.usageHistory).toHaveLength(1);
    const row = viewModel.usageHistory[0]!;
    expect(row.assetId).toBe(firstAsset.id);
    expect(row.projectTitle).toBe("项目甲");
    expect(row.dateLabel).toBe("2026-06-10");
  });

  it("[T-115] storage used/total come from settings.storage.get (真实源, 不再自算 Σ)", async () => {
    // Real disk: 已用 0.1 GB / 494.4 GB(用户实录真值)。这两个值必须直接来自 getStorage,
    // 与设置页完全一致 —— NOT the 弱真 Σ of read rows, NOT the fixture 50GB cap.
    const usedBytes = 107_374_182; // ~0.1 GiB
    const totalBytes = 530_000_000_000; // ~494 GiB 磁盘容量
    const { viewModel } = await buildAssetsViewModelReal(
      fakeClient({
        assets: [
          {
            id: firstAsset.id,
            currentFileId: firstFile.id,
            assetType: "image",
            name: "n",
            description: "d",
            updatedAt: "2026-06-01T00:00:00.000Z",
          },
        ],
        projects: [],
        storage: { usedBytes, totalBytes },
      }),
    );
    expect(viewModel.storage.usedBytes).toBe(usedBytes);
    expect(viewModel.storage.totalBytes).toBe(totalBytes);
    // 真实磁盘容量 → totalLabel 有值(带分母),不再是 fixture "50 GB"。
    expect(viewModel.storage.totalLabel).not.toBe("");
    expect(viewModel.storage.totalLabel).not.toBe("50 GB");
    // used ≠ Σ read rows' fileSizeBytes(证明不是前端自算)。
    expect(viewModel.storage.usedBytes).not.toBe(firstFile.fileSize);
  });

  it("[T-115] a getStorage read failure degrades honestly (used 0 / no 分母, 不回退 50GB cap)", async () => {
    const { viewModel } = await buildAssetsViewModelReal(
      fakeClient({
        assets: [
          {
            id: firstAsset.id,
            currentFileId: firstFile.id,
            assetType: "image",
            name: "n",
            description: "d",
            updatedAt: "2026-06-01T00:00:00.000Z",
          },
        ],
        projects: [],
        storage: "throw",
      }),
    );
    expect(viewModel.storage.usedBytes).toBe(0);
    expect(viewModel.storage.totalBytes).toBe(0);
    // 诚实降级:无分母 label,绝不回退 fixture 50GB 假 cap。
    expect(viewModel.storage.totalLabel).toBe("");
  });

  it("[T-115] totalBytes 0 (磁盘容量未知) → totalLabel 空串, 只显已用不摆假分母", async () => {
    const { viewModel } = await buildAssetsViewModelReal(
      fakeClient({
        assets: [],
        projects: [],
        storage: { usedBytes: 5_000_000, totalBytes: 0 },
      }),
    );
    expect(viewModel.storage.usedBytes).toBe(5_000_000);
    expect(viewModel.storage.totalBytes).toBe(0);
    expect(viewModel.storage.totalLabel).toBe("");
  });

  it("a usage-history read failure contributes no usage rows (never throws)", async () => {
    const { viewModel } = await buildAssetsViewModelReal(
      fakeClient({
        usageReadFailure: true,
        assets: [
          {
            id: firstAsset.id,
            currentFileId: firstFile.id,
            assetType: "image",
            name: "OK 素材",
            description: "d",
            updatedAt: "2026-06-01T00:00:00.000Z",
          },
          {
            id: "asset-bad",
            currentFileId: firstFile.id,
            assetType: "image",
            name: "BAD 素材",
            description: "d",
            updatedAt: "2026-06-01T00:00:00.000Z",
          },
        ],
        projects: [{ id: "proj-ok", title: "OK" }],
        usage: {
          [firstAsset.id]: [
            {
              id: "l1",
              projectId: "proj-ok",
              entityType: "asset",
              entityId: firstAsset.id,
              role: "clip",
              stage: "production",
              createdAt: "2026-06-05T00:00:00.000Z",
            },
          ],
        },
      }),
    );
    expect(viewModel.assets).toHaveLength(2);
    expect(viewModel.usageHistory).toEqual([]);
  });

  it("returns honest EMPTY (not seed) when the assets read succeeds with no rows", async () => {
    const { state, viewModel, projects } = await buildAssetsViewModelReal(
      fakeClient({ assets: [], projects: [] }),
    );
    // A fresh empty account reads its OWN emptiness, NOT user-zyongzhu's seed.
    expect(state).toBe("ready");
    expect(viewModel.assets).toEqual([]);
    expect(viewModel.usageHistory).toEqual([]);
    expect(viewModel.storage.usedBytes).toBe(0);
    expect(projects).toEqual([]);
  });

  it("returns the ERROR tri-state (no fabricated fixture VM) when the assets read throws", async () => {
    const { state, error, viewModel, projects } = await buildAssetsViewModelReal(
      fakeClient({ assets: "throw" }),
    );
    // Honest error: NO fabricated gallery rows, an error payload for the page.
    expect(state).toBe("error");
    expect(error?.code).toBe("assets_read_failed");
    expect(viewModel.assets).toEqual([]);
    expect(viewModel.usageHistory).toEqual([]);
    expect(projects).toEqual([]);
  });
});


it.each([undefined,null,[],[{id:'real-tag',name:'真实中文标签'}]])('T1341 真实DTO标签不被同ID canonical污染，null/旧缺省是unknown：%j',async tags=>{
 const row={id:firstAsset.id,currentFileId:firstFile.id,assetType:'image' as const,name:'真正公口资源',description:'',updatedAt:'2026-10-17T00:00:00Z',...(tags===undefined?{}:{tags})};
 const result=await buildAssetsViewModelReal(fakeClient({assets:[row]}));expect(result.state).toBe('ready');const asset=result.viewModel.assets[0]!;
 expect(asset.tags).toEqual(tags?.map(t=>t.name)??[]);expect(asset.tagsReadState).toBe(Array.isArray(tags)?'known':'unavailable');
},180000);
