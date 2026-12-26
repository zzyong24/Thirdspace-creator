import { describe, it, expect, beforeEach, vi } from "vitest";
import { createDb, type Db, projects, contentOutputs, productions, exportRecords, eq } from "@creatoros/backend";
import { ENDPOINTS, createClient, type RequestContext } from "@creatoros/contract";
import { createProductionTransport } from "./production.transport";
import { createProjectRepository, createProjectsService } from "../projects";
import {
  createProductionService,
  type ProductionService,
  type ServiceDeps,
} from "./production.service";
import { ConflictError } from "./production.errors";

// Step 3 — service unit tests over a real pglite repo. The service threads
// ctx.userId into a user-scoped repo via repoFor(ctx) and enforces the SPEC §12
// state machines + the §11 completeExport cross-module fan-out:
//   1. status machine valid path: drafting→recording stamps startedAt; the rest
//      of the chain (recording→editing→rendering→ready) each succeed.
//   2. status machine invalid: a skip (drafting→editing) and a backward step
//      (editing→recording) each throw ConflictError.
//   3. requestExport yields a queued ExportRecord with resultAssetId null.
//   4. completeExport happy path: the stubbed peer seams each fire exactly once
//      with ctx; the returned DTO is ready with completedAt set.
//   5. completeExport idempotency: a second call does NOT re-fan-out and returns
//      the already-ready row.

const NOW = "2026-06-21T03:00:00.000Z";
const ctx: RequestContext = {
  userId: "user-a",
  requestId: "req-a",
  source: "user",
  accountId: "acct-a", // [T-332 S2] 父锚 strict 门
};

// [T-332 S2] 父锚种子:production 的读写都要经 content_output → project 的 strict 门,
// 测试先种宿主 project + content_output(带号),再操作 production。
async function seedOutput(
  db: Db,
  outputId: string,
  userId: string,
  accountId: string,
): Promise<void> {
  const projectId = `proj-of-${outputId}`;
  await db
    .insert(projects)
    .values({
      id: projectId,
      userId,
      accountId,
      title: "宿主项目",
      brief: "",
      briefDetail: {},
      contentCategory: "",
      source: "manual",
      platformRef: {},
      creationMode: "guided",
      status: "active",
      currentStage: "production",
      progressPct: 0,
      starred: false,
      startedAt: NOW,
      targetCompletedAt: null,
      completedAt: null,
      archivedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
    })
    .onConflictDoNothing();
  await db
    .insert(contentOutputs)
    .values({
      id: outputId,
      projectId,
      title: "宿主产出",
      contentType: "video",
      format: "",
      aspectRatio: "",
      targetDurationSeconds: 0,
      status: "drafting",
      contentRole: null,
      primaryAssetId: null,
      createdAt: NOW,
      updatedAt: NOW,
    })
    .onConflictDoNothing();
}


let db: Db;
let setPrimaryOutputAsset: ReturnType<typeof vi.fn>;
let searchIndexAsset: ReturnType<typeof vi.fn>;
let recordExportActivity: ReturnType<typeof vi.fn>;

function makeService(assertAssetOwned?: ServiceDeps["assertAssetOwned"]): ProductionService {
  let seq = 0;
  return createProductionService({
    db,
    assertAssetOwned,
    now: () => NOW,
    nextId: (prefix: string) => `${prefix}-${++seq}`,
    setPrimaryOutputAsset: setPrimaryOutputAsset as never,
    searchIndexAsset: searchIndexAsset as never,
    recordExportActivity: recordExportActivity as never,
  });
}

let service: ProductionService;

beforeEach(async () => {
  ({ db } = await createDb());
  setPrimaryOutputAsset = vi.fn(() => Promise.resolve());
  searchIndexAsset = vi.fn(() => Promise.resolve());
  recordExportActivity = vi.fn(() => Promise.resolve());
  service = makeService();
  await seedOutput(db, "output-1", "user-a", "acct-a"); // [T-332 S2] 父锚种子
});

describe("production.service — status machine (Step 3)", () => {
  it("drafting → recording stamps startedAt; the rest of the chain succeeds", async () => {
    await service.getProduction(ctx, "output-1"); // ensures a drafting row

    const recording = await service.updateProduction(ctx, "output-1", {
      status: "recording",
    });
    expect(recording.status).toBe("recording");
    expect(recording.startedAt).toBe(NOW);

    const editing = await service.updateProduction(ctx, "output-1", {
      status: "editing",
    });
    expect(editing.status).toBe("editing");
    const rendering = await service.updateProduction(ctx, "output-1", {
      status: "rendering",
    });
    expect(rendering.status).toBe("rendering");
    const ready = await service.updateProduction(ctx, "output-1", {
      status: "ready",
    });
    expect(ready.status).toBe("ready");
  });

  it("rejects a skip (drafting → editing) with ConflictError", async () => {
    await service.getProduction(ctx, "output-1");
    await expect(
      service.updateProduction(ctx, "output-1", { status: "editing" }),
    ).rejects.toBeInstanceOf(ConflictError);
  });

  it("rejects a backward step (editing → recording) with ConflictError", async () => {
    await service.getProduction(ctx, "output-1");
    await service.updateProduction(ctx, "output-1", { status: "recording" });
    await service.updateProduction(ctx, "output-1", { status: "editing" });
    await expect(
      service.updateProduction(ctx, "output-1", { status: "recording" }),
    ).rejects.toBeInstanceOf(ConflictError);
  });

  it("updates mode/config without a status change", async () => {
    await service.getProduction(ctx, "output-1");
    const updated = await service.updateProduction(ctx, "output-1", {
      productionMode: "screen_capture",
      recordingConfig: { overlay: true },
    });
    expect(updated.productionMode).toBe("screen_capture");
    expect(updated.recordingConfig).toEqual({ overlay: true });
    expect(updated.status).toBe("drafting"); // unchanged
  });

  it("原子确认剪辑方案只窄写 videoEditingPlan，并用 revision 拒绝旧页面覆盖", async () => {
    await service.getProduction(ctx, "output-1");
    await service.updateProduction(ctx, "output-1", {
      recordingConfig: { overlay: true, unrelated: { keep: 1 } },
    });
    const first = await service.confirmEditingPlan(ctx, "output-1", {
      expectedRevision: 0,
      plan: {
        sourceTaskId: "ai-task-1",
        confirmedAt: NOW,
        decisions: { scenes: [{ id: "s1" }] },
        renderProps: { meta: { title: "成片" } },
      },
    });
    expect(first.recordingConfig).toMatchObject({
      overlay: true,
      unrelated: { keep: 1 },
      videoEditingPlan: { revision: 1, sourceTaskId: "ai-task-1" },
    });
    await expect(
      service.confirmEditingPlan(ctx, "output-1", {
        expectedRevision: 0,
        plan: {
          sourceTaskId: "stale",
          confirmedAt: NOW,
          decisions: {},
          renderProps: {},
        },
      }),
    ).rejects.toBeInstanceOf(ConflictError);
  });

  it("[T-881] 原子移除当前分镜 B-roll，同时清掉渲染引用和失效导演方向并保留其他配置", async () => {
    await service.getProduction(ctx, "output-1");
    await service.updateProduction(ctx, "output-1", {
      recordingConfig: { overlay: true, unrelated: { keep: 1 } },
    });
    await service.confirmEditingPlan(ctx, "output-1", {
      expectedRevision: 0,
      plan: {
        sourceTaskId: "ai-task-1",
        sourceRenderTaskId: "exec-old",
        confirmedAt: NOW,
        excludedAssetIds: [],
        decisions: {
          scenes: [{ title: "开场" }],
          broll: [
            { assetId: "asset-remove", sceneIdx: 0, at: 0, durationSec: 2 },
            { assetId: "asset-keep", sceneIdx: 0, at: 2, durationSec: 2 },
          ],
          direction: { motionThesis: "旧方向", beatGraph: [{ subject: { kind: "broll", ref: "broll:asset-remove" } }] },
        },
        renderProps: {
          broll: [
            { file: "asset-remove", at: 0, durationSec: 2, label: "删" },
            { file: "asset-keep", at: 2, durationSec: 2, label: "留" },
          ],
          direction: { motionThesis: "旧方向", beatGraph: [{ subject: { kind: "broll", ref: "broll:asset-remove" } }] },
        },
        inventory: [
          { assetId: "asset-remove", label: "删" },
          { assetId: "asset-keep", label: "留" },
        ],
      },
    });

    const updated = await service.removeEditingPlanBroll(ctx, "output-1", {
      expectedRevision: 1,
      assetId: "asset-remove",
    });

    expect(updated.recordingConfig).toMatchObject({
      overlay: true,
      unrelated: { keep: 1 },
      videoEditingPlan: {
        revision: 2,
        sourceTaskId: "ai-task-1",
        sourceRenderTaskId: null,
        excludedAssetIds: ["asset-remove"],
        decisions: { broll: [{ assetId: "asset-keep" }] },
        renderProps: { broll: [{ file: "asset-keep" }] },
        inventory: [{ assetId: "asset-keep" }],
      },
    });
    const plan = (updated.recordingConfig as Record<string, unknown>)
      .videoEditingPlan as Record<string, unknown>;
    expect((plan.decisions as Record<string, unknown>).direction).toBeUndefined();
    expect((plan.renderProps as Record<string, unknown>).direction).toBeUndefined();

    await expect(
      service.removeEditingPlanBroll(ctx, "output-1", {
        expectedRevision: 1,
        assetId: "asset-keep",
      }),
    ).rejects.toBeInstanceOf(ConflictError);
  });
});

describe("production.service — export lifecycle (Step 3)", () => {
  it("requestExport yields a queued ExportRecord with resultAssetId null", async () => {
    const prod = await service.getProduction(ctx, "output-1");
    const exp = await service.requestExport(ctx, prod.id, {
      format: "mp4",
      resolution: "1080p",
      aspectRatio: "16:9",
    });
    expect(exp.status).toBe("queued");
    expect(exp).not.toHaveProperty("primaryLinkNeedsCheck");
    expect(exp.resultAssetId).toBeNull();
    expect(exp.bitrate).toBe(8_000_000);
    expect(exp.completedAt).toBeNull();
  });

  it("completeExport drives queued → ready and fans out to each peer once", async () => {
    const prod = await service.getProduction(ctx, "output-1");
    const exp = await service.requestExport(ctx, prod.id, {
      format: "mp4",
      resolution: "1080p",
      aspectRatio: "16:9",
    });
    const done = await service.completeExport(ctx, exp.id, {
      resultAssetId: "asset-result-1",
    });
    expect(done.status).toBe("ready");
    expect(done).not.toHaveProperty("primaryLinkNeedsCheck");
    expect(done.resultAssetId).toBe("asset-result-1");
    expect(done.completedAt).toBe(NOW);

    expect(setPrimaryOutputAsset).toHaveBeenCalledTimes(1);
    expect(setPrimaryOutputAsset).toHaveBeenCalledWith(ctx, {
      outputId: "output-1",
      assetId: "asset-result-1",
      expectedPrimaryAssetId: null,
    });
    expect(searchIndexAsset).toHaveBeenCalledTimes(1);
    expect(searchIndexAsset).toHaveBeenCalledWith(
      ctx,
      expect.objectContaining({ entityType: "asset", entityId: "asset-result-1" }),
    );
    expect(recordExportActivity).toHaveBeenCalledTimes(1);
  });

  it.each([null, "previous"])("首次导出挂接迟到时保留另一个窗口的新成片，原值 %s", async (initial) => {
    let seq = 0;
    const repo = createProjectRepository(db);
    const outputs = createProjectsService(repo, { now: () => NOW, nextId: prefix => prefix + "-link-" + ++seq });
    const outputId = "output-1";
    if (initial) await outputs.patchOutput(ctx, outputId, { primaryAssetId: initial });
    const production = await service.getProduction(ctx, outputId);
    const create = () => service.requestExport(ctx, production.id, { format: "mp4", resolution: "1080p", aspectRatio: "16:9" });
    const first = await create();
    const second = await create();
    // 首次导出已提交 ready，实际挂接尚未执行。这时另一窗口可合法完成另一份导出。
    let paused!: () => void, resume!: () => void;
    const waiting = new Promise<void>(resolve => { paused = resolve; });
    const release = new Promise<void>(resolve => { resume = resolve; });
    setPrimaryOutputAsset.mockImplementation(async (actor: RequestContext, input: {
      outputId: string; assetId: string; expectedPrimaryAssetId?: string | null;
    }) => {
      if (input.assetId === "first") { paused(); await release; }
      return outputs.patchOutput(actor, input.outputId, {
        primaryAssetId: input.assetId, expectedPrimaryAssetId: input.expectedPrimaryAssetId,
      });
    });
    const pending = service.completeExport(ctx, first.id, { resultAssetId: "first" });
    await waiting;
    try {
      const actor = { ...ctx, requestId: "second-window" };
      const replay = await service.completeExport(actor, first.id, { resultAssetId: "first" });
      expect(replay).toMatchObject({ status: "ready", primaryLinkNeedsCheck: true, resultAssetId: "first" });
      const newer = await service.completeExport(actor, second.id, { resultAssetId: "second" });
      expect(newer).not.toHaveProperty("primaryLinkNeedsCheck");
      expect((await outputs.getOutput(actor, outputId)).primaryAssetId).toBe("second");
    } finally {
      resume();
    }
    const receipt = await pending;
    expect((await outputs.getOutput(ctx, outputId)).primaryAssetId).toBe("second");
    expect(receipt).toMatchObject({ status: "ready", primaryLinkNeedsCheck: true, resultAssetId: "first" });
    expect(setPrimaryOutputAsset).toHaveBeenCalledTimes(2);
    expect(searchIndexAsset).toHaveBeenCalledTimes(2);
    expect(recordExportActivity).toHaveBeenCalledTimes(2);
    const activity = await repo.listActivity(ctx, "proj-of-output-1");
    expect(activity.filter(row => row.eventType === "output_primary_asset_set")).toHaveLength(initial ? 2 : 1);
  });

  it.each(["asset-result-2", "asset-result-1"])("并发完成同一导出只写入首份结果，迟到的 %s 不重复触发从属操作", async (lateAsset) => {
    const prod = await service.getProduction(ctx, "output-1");
    const exp = await service.requestExport(ctx, prod.id, {format:"mp4", resolution:"1080p", aspectRatio:"16:9"});
    // 两个独立服务都已读到 queued。在真实的素材归属检查处暂停一路，让另一路先提交。
    let checked!: () => void;
    let resume!: () => void;
    const checking = new Promise<void>(resolve => { checked = resolve; });
    const release = new Promise<void>(resolve => { resume = resolve; });
    const other = makeService(async () => {
      checked();
      await release;
    });
    const linkFails = lateAsset === "asset-result-2";
    if (linkFails) setPrimaryOutputAsset.mockRejectedValueOnce(new Error("主素材关联暂不可用"));
    const late = other.completeExport({...ctx, requestId:"late"}, exp.id, {resultAssetId:lateAsset});
    await checking;
    const first = await service.completeExport(ctx, exp.id, {resultAssetId:"asset-result-1"})
      .finally(resume);
    const second = await late;
    const replay = await service.completeExport(ctx, exp.id, {resultAssetId:"asset-result-3"});
    const stored = await db.select().from(exportRecords).where(eq(exportRecords.id, exp.id));
    expect(first).toMatchObject({status:"ready", resultAssetId:"asset-result-1", completedAt:NOW});
    expect({
      second:second.resultAssetId, replay:replay.resultAssetId, stored:stored[0]?.resultAssetId,
      primary:setPrimaryOutputAsset.mock.calls.length, index:searchIndexAsset.mock.calls.length,
      activity:recordExportActivity.mock.calls.length,
    }).toEqual({second:first.resultAssetId, replay:first.resultAssetId, stored:first.resultAssetId,
      primary:1, index:1, activity:1});
    if (linkFails) expect(first).toHaveProperty("primaryLinkNeedsCheck", true);
    else expect(first).not.toHaveProperty("primaryLinkNeedsCheck");
    expect(second).toEqual({...first, primaryLinkNeedsCheck:true});
    expect(replay).toEqual(second);
    expect(stored[0]).not.toHaveProperty("primaryLinkNeedsCheck");
    expect(recordExportActivity).toHaveBeenCalledWith(ctx, {
      outputId:"output-1", exportId:exp.id, resultAssetId:first.resultAssetId,
    });
  });

  it("主素材关联未接入时保留导出事实并提示核对，其余从属操作仍各执行一次", async () => {
    const prod = await service.getProduction(ctx, "output-1");
    const exp = await service.requestExport(ctx, prod.id, {format:"mp4", resolution:"1080p", aspectRatio:"16:9"});
    const missing = createProductionService({
      db, now: () => NOW, nextId: prefix => prefix + "-unused",
      searchIndexAsset: searchIndexAsset as never, recordExportActivity: recordExportActivity as never,
    });
    const first = await missing.completeExport(ctx, exp.id, {resultAssetId:"ready-asset"});
    const repeat = await service.completeExport(ctx, exp.id, {resultAssetId:"different-asset"});
    expect(first).toMatchObject({status:"ready", resultAssetId:"ready-asset", primaryLinkNeedsCheck:true});
    expect(repeat).toEqual(first);
    expect(setPrimaryOutputAsset).not.toHaveBeenCalled();
    expect(searchIndexAsset).toHaveBeenCalledOnce();
    expect(recordExportActivity).toHaveBeenCalledOnce();
  });

  it("主素材关联成功时索引或活动写失败不要求重复核对关联", async () => {
    const prod = await service.getProduction(ctx, "output-1");
    const exp = await service.requestExport(ctx, prod.id, {format:"mp4", resolution:"1080p", aspectRatio:"16:9"});
    searchIndexAsset.mockRejectedValueOnce(new Error("索引暂不可用"));
    recordExportActivity.mockRejectedValueOnce(new Error("活动暂不可用"));
    const result = await service.completeExport(ctx, exp.id, {resultAssetId:"ready-asset"});
    expect(result).toMatchObject({status:"ready", resultAssetId:"ready-asset"});
    expect(result).not.toHaveProperty("primaryLinkNeedsCheck");
    expect(setPrimaryOutputAsset).toHaveBeenCalledOnce();
    expect(searchIndexAsset).toHaveBeenCalledOnce();
    expect(recordExportActivity).toHaveBeenCalledOnce();
  });

  it("完成导出时锁前已变为失败，不能改写终态或执行从属操作", async () => {
    const prod = await service.getProduction(ctx, "output-1");
    const exp = await service.requestExport(ctx, prod.id, {format:"mp4", resolution:"1080p", aspectRatio:"16:9"});
    const delayed = makeService(async () => {
      await db.update(exportRecords).set({status:"failed"}).where(eq(exportRecords.id, exp.id));
    });
    await expect(delayed.completeExport(ctx, exp.id, {resultAssetId:"late"})).rejects.toBeInstanceOf(ConflictError);
    const [stored] = await db.select().from(exportRecords).where(eq(exportRecords.id, exp.id));
    expect(stored).toMatchObject({status:"failed", resultAssetId:null, completedAt:null});
    expect(setPrimaryOutputAsset).not.toHaveBeenCalled();
    expect(searchIndexAsset).not.toHaveBeenCalled();
    expect(recordExportActivity).not.toHaveBeenCalled();
  });

  it("完成导出时已从排队进入渲染仍可正常完成", async () => {
    const prod = await service.getProduction(ctx, "output-1");
    const exp = await service.requestExport(ctx, prod.id, {format:"mp4", resolution:"1080p", aspectRatio:"16:9"});
    const delayed = makeService(async () => {
      await db.update(exportRecords).set({status:"rendering"}).where(eq(exportRecords.id, exp.id));
    });
    await expect(delayed.completeExport(ctx, exp.id, {resultAssetId:"rendered"}))
      .resolves.toMatchObject({status:"ready", resultAssetId:"rendered"});
    expect(setPrimaryOutputAsset).toHaveBeenCalledOnce();
    expect(searchIndexAsset).toHaveBeenCalledOnce();
    expect(recordExportActivity).toHaveBeenCalledOnce();
  });

  it("completeExport is idempotent — a second call does not re-fan-out", async () => {
    const prod = await service.getProduction(ctx, "output-1");
    const exp = await service.requestExport(ctx, prod.id, {
      format: "mp4",
      resolution: "1080p",
      aspectRatio: "16:9",
    });
    await service.completeExport(ctx, exp.id, { resultAssetId: "asset-result-1" });
    const second = await service.completeExport(ctx, exp.id, {
      resultAssetId: "asset-result-2",
    });
    // second call returns the already-ready row (original asset id stays).
    expect(second.status).toBe("ready");
    expect(second.resultAssetId).toBe("asset-result-1");
    expect(second).toHaveProperty("primaryLinkNeedsCheck", true);
    // fan-out ran ONCE total across both calls.
    expect(setPrimaryOutputAsset).toHaveBeenCalledTimes(1);
    expect(searchIndexAsset).toHaveBeenCalledTimes(1);
    expect(recordExportActivity).toHaveBeenCalledTimes(1);
  });
});

// ── [T-366b] 素材包统一导出(exportMaterials 服务层胶水) ────────────────────────

describe("production.service — exportMaterials (T-366b)", () => {
  const enc = new TextEncoder();

  function makeWiring() {
    const storeDownloadArtifact = vi.fn(
      async (_c: RequestContext, _input: { name: string; bytes: Uint8Array }) => ({
        url: "http://localhost/blob/zip?token=t",
        fileName: "素材包.zip",
      }),
    );
    const wiring = {
      resolveProjectIdByOutput: vi.fn(async (_c: RequestContext, outputId: string) =>
        outputId === "output-1" ? "proj-of-output-1" : null,
      ),
      storeDownloadArtifact,
      ports: {
        listMaterialAssets: vi.fn(async () => [
          { assetId: "a-clip", role: "clip" },
        ]),
        getAssetName: vi.fn(async () => "粗剪.mp4"),
        getAssetBytes: vi.fn(async () => ({ bytes: enc.encode("clip-bytes") })),
        getScriptText: vi.fn(async () => "口播稿全文"),
        getVideoDecisions: vi.fn(async () => null),
        getProjectTitle: vi.fn(async () => "宿主项目"),
      },
    };
    return { wiring, storeDownloadArtifact };
  }

  it("估算按当前工作区先核对项目，只读元数据；缺少估算端口仍允许旧导出", async () => {
    const { wiring, storeDownloadArtifact } = makeWiring();
    await expect(makeServiceWithWiring(wiring).estimateMaterials(ctx, "p")).rejects.toThrow();
    const listAssetMetadata = vi.fn(async () => [
      { assetId: "a-clip", name: "片段", mimeType: "video/mp4", fileSize: 8 },
    ]);
    const svc = makeServiceWithWiring({ ...wiring, ports: { ...wiring.ports, listAssetMetadata } });
    const transport = createProductionTransport(() => svc);
    const input = { params: { projectId: "p" }, query: undefined, body: undefined };
    await expect(createClient(ENDPOINTS, transport).estimateProductionMaterials(input)).rejects.toThrow();
    const client = createClient(ENDPOINTS, transport, ctx);
    expect(await client.estimateProductionMaterials(input)).toEqual({ fileCount: 1, totalBytes: 8, missingCount: 0, excludedCount: 0 });
    wiring.ports.listMaterialAssets.mockRejectedValueOnce(new Error("项目不可见"));
    await expect(client.estimateProductionMaterials(input)).rejects.toThrow("项目不可见");
    expect(listAssetMetadata).toHaveBeenCalledTimes(1);
    expect(wiring.ports.listMaterialAssets).toHaveBeenCalledWith(ctx, "p");
    expect(listAssetMetadata).toHaveBeenCalledWith(ctx, ["a-clip"]);
    expect(wiring.ports.getAssetBytes).not.toHaveBeenCalled();
    expect(storeDownloadArtifact).not.toHaveBeenCalled();
  });

  function makeServiceWithWiring(wiring: unknown): ProductionService {
    let seq = 0;
    return createProductionService({
      db,
      now: () => NOW,
      nextId: (prefix: string) => `${prefix}-${++seq}`,
      materialExport: wiring as never,
    });
  }

  it("聚合 → zip 只落一次性对象 → 签名下载 URL，不创建普通素材", async () => {
    const { wiring, storeDownloadArtifact } = makeWiring();
    const svc = makeServiceWithWiring(wiring);
    const prod = await svc.getProduction(ctx, "output-1");
    const res = await svc.exportMaterials(ctx, prod.id);
    expect(res.assetId).toBeNull();
    expect(res.downloadUrl).toContain("token=t");
    expect(res.hasDecisions).toBe(false); // 没跑四决策 → 诚实 false
    // 素材 + 口播稿 + readme + manifest = 4 个文件。
    expect(res.fileCount).toBe(4);
    const stored = storeDownloadArtifact.mock.calls[0]![1];
    expect(stored.name).toMatch(/^素材包-宿主项目-\d{8}\.zip$/);
    expect(stored.bytes.length).toBe(res.totalBytes);
  });

  it("连续导出两次都返回一次性下载，不产生可回流的 assetId", async () => {
    const { wiring, storeDownloadArtifact } = makeWiring();
    const svc = makeServiceWithWiring(wiring);
    const prod = await svc.getProduction(ctx, "output-1");
    const first = await svc.exportMaterials(ctx, prod.id);
    const second = await svc.exportMaterials(ctx, prod.id);
    expect(first.assetId).toBeNull();
    expect(second.assetId).toBeNull();
    expect(storeDownloadArtifact).toHaveBeenCalledTimes(2);
  });

  it("未接线 materialExport → UnsupportedOperationError(诚实拒,不静默空包)", async () => {
    const prod = await service.getProduction(ctx, "output-1");
    await expect(service.exportMaterials(ctx, prod.id)).rejects.toThrow(
      /not implemented/,
    );
  });

  it("output → 项目反查失败 → 404 语义(OwnershipError),不硬造空包", async () => {
    const { wiring } = makeWiring();
    wiring.resolveProjectIdByOutput = vi.fn(async () => null);
    const svc = makeServiceWithWiring(wiring);
    const prod = await svc.getProduction(ctx, "output-1");
    await expect(svc.exportMaterials(ctx, prod.id)).rejects.toMatchObject({
      name: "OwnershipError",
    });
  });

  it("跨用户 productionId → OwnershipError(所有权门在聚合之前)", async () => {
    const { wiring } = makeWiring();
    const svc = makeServiceWithWiring(wiring);
    await expect(
      svc.exportMaterials(ctx, "production-of-someone-else"),
    ).rejects.toMatchObject({ name: "OwnershipError" });
    expect(wiring.ports.listMaterialAssets).not.toHaveBeenCalled();
  });
});


describe("T-915 制作候选只读入口", () => {
  it("缺制作记录时返回空且不创建；原页面初始化仍创建", async () => {
    expect(await service.readProduction(ctx, "output-1")).toBeNull();
    expect(await db.select().from(productions)).toHaveLength(0);
    const created = await service.getProduction(ctx, "output-1");
    expect(await service.readProduction(ctx, "output-1")).toEqual(created);
    expect(await db.select().from(productions)).toHaveLength(1);
  });
  it("先校验输出归属，不把跨账号和删除输出伪装为空", async () => {
    await expect(service.readProduction({ ...ctx, accountId: "other" }, "output-1")).rejects.toThrow();
    await expect(service.readProduction(ctx, "missing")).rejects.toThrow();
    expect(await db.select().from(productions)).toHaveLength(0);
  });
});
