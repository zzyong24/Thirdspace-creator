import { describe, it, expect, beforeEach } from "vitest";
import {
  createDb,
  type Db,
  UnsupportedOperationError,
} from "@creatoros/backend";
import {
  ENDPOINTS,
  listEnvelope,
  successEnvelope,
  type Endpoint,
  type RequestContext,
  type Transport,
} from "@creatoros/contract";
import {
  createProjectRepository,
  type ProjectRepository,
} from "./projects.repository";
import { createProjectsService } from "./projects.service";
import { createProjectsTransport } from "./projects.transport";
import {
  projectResource,
  projectStageResource,
  contentOutputResource,
  taskResource,
  projectActivityResource,
} from "./projects.schema";

// Drive each of the 17 ops through the transport with a valid input and assert
// the envelope `data` validates against the op's contract response DTO
// (per-item for isList). A returning call == DTO conformance (foundation §5.4).

const NOW = "2026-06-13T02:00:00.000Z";
const ctx: RequestContext = { userId: "user-1", requestId: "req-1", source: "user", accountId: "acct-1" };
const ep = (id: string, isList = false) => ({ id, isList }) as unknown as Endpoint;

function deterministicDeps() {
  const counters = new Map<string, number>();
  return {
    now: () => NOW,
    nextId: (prefix: string) => {
      const n = (counters.get(prefix) ?? 0) + 1;
      counters.set(prefix, n);
      return `${prefix}-c-${n}`;
    },
  };
}

let db: Db;
let repo: ProjectRepository;
let transport: Transport;
let service: ReturnType<typeof createProjectsService>;

beforeEach(async () => {
  ({ db } = await createDb());
  repo = createProjectRepository(db);
  service = createProjectsService(repo, deterministicDeps());
  transport = createProjectsTransport(() => ({ service, repo }));
});

async function call(id: string, input: unknown, isList = false) {
  return transport.request(ep(id, isList), input as never, ctx);
}

describe("projects.transport — 17-op contract conformance", () => {
  it("projects.create / list / get → ProjectResource", async () => {
    const created = await call("projects.create", {
      body: { title: "深度解析", brief: "拆解", targetPlatforms: ["bilibili"] },
    });
    expect(() =>
      successEnvelope(projectResource).parse(created),
    ).not.toThrow();
    const projectId = (created as { data: { id: string } }).data.id;

    const list = await call(
      "projects.list",
      { query: { page: 1, pageSize: 50 } },
      true,
    );
    const parsedList = listEnvelope(projectResource).parse(list);
    expect(parsedList.data.length).toBe(1);

    const got = await call("projects.get", { params: { projectId } });
    expect(() => successEnvelope(projectResource).parse(got)).not.toThrow();
  });

  it("projects.get 保留内容雷达创作依据，不能在 row→DTO 映射时丢掉改写稿", async () => {
    const evidence = {
      sourceReferences: [
        {
          kind: "original_video" as const,
          platform: "douyin",
          label: "原视频",
          url: "https://www.douyin.com/video/1",
          intelligenceItemId: "intelligence-item-1",
        },
      ],
      decomposition: {
        hook: "来源钩子",
        structureSteps: ["第一步", "第二步"],
        coreClaims: ["来源主张"],
        reusablePattern: "可复用结构",
        factRisks: ["事实待核验"],
      },
      strategy: {
        keep: ["保留结构"],
        replace: ["替换案例"],
        add: ["加入本账号经验"],
        avoid: ["避免照搬"],
      },
      adaptedDraftSeed: {
        contentText: "这是已经在内容雷达生成并确认的完整改写稿。",
        generatedFromTranscriptHash: "sha256:source",
        strategyHash: "sha256:strategy",
        templateVersion: "intelligence-topic-draft-v1",
      },
    };
    const created = await service.createProject(ctx, {
      title: "雷达项目",
      briefDetail: {
        orientation: "portrait",
        targetPlatforms: ["douyin"],
        contentRadarEvidence: evidence,
      },
    });
    const projectId = created.id;
    const publicCreated = successEnvelope(projectResource).parse(await call("projects.create", {
      body: { title: "客户端不能伪造来源", briefDetail: { contentRadarEvidence: evidence } },
    }));
    expect(publicCreated.data.briefDetail.contentRadarEvidence).toBeUndefined();
    await call("projects.patch", {
      params: { projectId },
      body: { briefDetail: { orientation: "portrait", contentRadarEvidence: { ...evidence, adaptedDraftSeed: { ...evidence.adaptedDraftSeed, contentText: "伪造正文" } } } },
    });

    const got = successEnvelope(projectResource).parse(
      await call("projects.get", { params: { projectId } }),
    );

    expect(got.data.briefDetail.orientation).toBe("portrait");
    expect(got.data.briefDetail.contentRadarEvidence).toEqual(evidence);
  });

  it("projects.patch / archive / stage.transition → ProjectResource", async () => {
    const created = await call("projects.create", { body: { title: "T" } });
    const projectId = (created as { data: { id: string } }).data.id;

    const patched = await call("projects.patch", {
      params: { projectId },
      body: { title: "改名", starred: true },
    });
    expect(() => successEnvelope(projectResource).parse(patched)).not.toThrow();

    const transitioned = await call("projects.stage.transition", {
      params: { projectId, stage: "research" },
      body: {},
    });
    expect(() =>
      successEnvelope(projectResource).parse(transitioned),
    ).not.toThrow();

    const archived = await call("projects.archive", { params: { projectId } });
    expect(() => successEnvelope(projectResource).parse(archived)).not.toThrow();
  });

  it("历史回补主成片时保留另一窗口刚选择的作品，条件与修改在同一事务校验",async()=>{
    const project=await service.createProject(ctx,{title:"并发恢复"});
    const {id:outputId}=await service.createOutput(ctx,project.id,{title:"人工成片"});
    const params={outputId};
    const body=ENDPOINTS.patchOutput.body!.parse({primaryAssetId:"older",expectedPrimaryAssetId:null});
    await call("outputs.patch",{params,body:{primaryAssetId:"newer"}});
    await expect(call("outputs.patch",{params,body})).rejects.toMatchObject({code:"ConflictError"});
    await expect(call("outputs.patch",{params,body:{...body,primaryAssetId:"newer"}}))
      .resolves.toMatchObject({data:{primaryAssetId:"newer"}});
    await expect(call("outputs.patch",{params,body:{...body,primaryAssetId:"newer",title:"不应生效"}}))
      .rejects.toMatchObject({code:"ConflictError"});
    const read=await call("outputs.get",{params});
    expect(read).toMatchObject({data:{title:"人工成片",primaryAssetId:"newer"}});
    const swap=ENDPOINTS.patchOutput.body!.parse({...body,expectedPrimaryAssetId:"newer"});
    await expect(call("outputs.patch",{params,body:swap})).resolves.toMatchObject({data:{primaryAssetId:"older"}});
  });

  it("outputs: create / list / get / patch / stage.transition → ContentOutputResource", async () => {
    const created = await call("projects.create", { body: { title: "T" } });
    const projectId = (created as { data: { id: string } }).data.id;

    const out = await call("projects.outputs.create", {
      params: { projectId },
      body: { title: "主视频", contentRole: "conversion" },
    });
    expect(() => successEnvelope(contentOutputResource).parse(out)).not.toThrow();
    const outputId = (out as { data: { id: string } }).data.id;

    const list = await call(
      "projects.outputs.list",
      { params: { projectId } },
      true,
    );
    const parsed = listEnvelope(contentOutputResource).parse(list);
    expect(parsed.data.length).toBe(1);
    expect(parsed.data[0]!.contentRole).toBe("conversion");

    const got = await call("outputs.get", { params: { outputId } });
    expect(() => successEnvelope(contentOutputResource).parse(got)).not.toThrow();

    const patched = await call("outputs.patch", {
      params: { outputId },
      body: { title: "改", primaryAssetId: null },
    });
    expect(() =>
      successEnvelope(contentOutputResource).parse(patched),
    ).not.toThrow();

    const transitioned = await call("outputs.stage.transition", {
      params: { outputId, stage: "script" },
      body: {},
    });
    expect(() =>
      successEnvelope(contentOutputResource).parse(transitioned),
    ).not.toThrow();
  });

  it("tasks: list / create / patch → TaskResource", async () => {
    const created = await call("projects.create", { body: { title: "T" } });
    const projectId = (created as { data: { id: string } }).data.id;

    const task = await call("projects.tasks.create", {
      params: { projectId },
      body: { title: "写大纲", stage: "script" },
    });
    expect(() => successEnvelope(taskResource).parse(task)).not.toThrow();
    const taskId = (task as { data: { id: string } }).data.id;

    const list = await call(
      "projects.tasks.list",
      { params: { projectId } },
      true,
    );
    const parsed = listEnvelope(taskResource).parse(list);
    expect(parsed.data.length).toBe(1);

    const patched = await call("tasks.patch", {
      params: { taskId },
      body: { status: "done" },
    });
    expect(() => successEnvelope(taskResource).parse(patched)).not.toThrow();
  });

  it("projects.activity.list → ProjectActivityResource[]", async () => {
    const created = await call("projects.create", { body: { title: "T" } });
    const projectId = (created as { data: { id: string } }).data.id;

    const list = await call(
      "projects.activity.list",
      { params: { projectId } },
      true,
    );
    const parsed = listEnvelope(projectActivityResource).parse(list);
    expect(parsed.data.length).toBeGreaterThanOrEqual(1);
    expect(parsed.data[0]!.eventType).toBe("project_created");
  });

  it("projects.stages.list → ProjectStageResource[]", async () => {
    const created = await call("projects.create", { body: { title: "T" } });
    const projectId = (created as { data: { id: string } }).data.id;

    const list = await call(
      "projects.stages.list",
      { params: { projectId } },
      true,
    );
    const parsed = listEnvelope(projectStageResource).parse(list);
    // createProject seeds the 7-stage pipeline (brief + 6, 立项 Brief 地基).
    expect(parsed.data.length).toBe(7);
  });

  it("covers all 17 op ids + unknown → UnsupportedOperationError", async () => {
    const ids = Object.values(ENDPOINTS)
      .filter((e) =>
        [
          "projects.list",
          "projects.create",
          "projects.get",
          "projects.patch",
          "projects.archive",
          // T-102 物理删除(additive)。
          "projects.delete",
          "projects.stage.transition",
          "projects.outputs.create",
          "projects.outputs.list",
          "projects.stages.list",
          "outputs.get",
          "outputs.patch",
          "outputs.stage.transition",
          "projects.tasks.list",
          "projects.tasks.create",
          "tasks.patch",
          "projects.activity.list",
        ].includes(e.id),
      )
      .map((e) => e.id);
    expect(ids).toHaveLength(17);

    await expect(
      transport.request(ep("projects.nope"), {} as never, ctx),
    ).rejects.toBeInstanceOf(UnsupportedOperationError);
  });

  // T-102 物理删除:删除返回删除前的 ProjectResource 快照,且删后 get → 404(OwnershipError)。
  it("projects.delete → ProjectResource + 删后 get 404", async () => {
    const created = await call("projects.create", { body: { title: "待删" } });
    const projectId = (created as { data: { id: string } }).data.id;

    const deleted = await call("projects.delete", { params: { projectId } });
    expect(() => successEnvelope(projectResource).parse(deleted)).not.toThrow();
    expect((deleted as { data: { id: string } }).data.id).toBe(projectId);

    // 删后再读该项目 → OwnershipError(404,不泄露存在性)。
    await expect(
      call("projects.get", { params: { projectId } }),
    ).rejects.toMatchObject({ name: "OwnershipError" });
  });
});
