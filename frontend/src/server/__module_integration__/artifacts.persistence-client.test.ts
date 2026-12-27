import { describe, it, expect, beforeEach } from "vitest";
import { ENDPOINTS, listEnvelope, successEnvelope, type Endpoint, type RequestContext } from "@creatoros/contract";
import {
  compositeTransport,
  getChatRuntime,
  __resetPersistenceForTests,
} from "@/server/persistence-client";
import { canonicalDataset } from "@/fixtures/canonical";
import { ARTIFACT_OP_IDS } from "@creatoros/backend/modules/artifacts";

// Step 4/5 — the artifacts ops are registered into the composite (PERSISTED_OPS)
// and a versions.create round-trips through compositeTransport against the seeded
// pglite store. Proves the module is wired into the SAME store server reads + the
// /api/v1 route share (foundation §1 registry) — this is the FE save path.

const ep = (id: string, isList = false) =>
  ({ id, isList }) as unknown as Endpoint;
// [T-332 S2] strict 账号门:per-account op(projects/artifacts)必须带 ctx.accountId
// (未选号 → AccountRequiredError,SPEC §4.2)。测试号按 userId 派生;composite 层 ctx
// 是可信输入,无需真建账号行。
const ctx = (userId: string, accountId = `acct-of-${userId}`): RequestContext => ({
  userId,
  requestId: "req-test",
  source: "user",
  accountId,
});

// [T-050] canonical demo 项目/artifact 种子已退役 → 每个用例前自建
// project + master_script artifact(走真实 create ops,与 FE 保存路径同链)。
let PROJECT_ID = "";
let SCRIPT_ARTIFACT_ID = "";

beforeEach(async () => {
  __resetPersistenceForTests();
  const owner = ctx(canonicalDataset.user.id);
  const project = (await compositeTransport.request(
    ep("projects.create"),
    {
      params: undefined,
      query: undefined,
      body: { title: "artifacts 集成测试项目", brief: "" },
    } as never,
    owner,
  )) as { data: { id: string } };
  PROJECT_ID = project.data.id;
  const artifact = (await compositeTransport.request(
    ep("artifacts.create"),
    {
      params: { projectId: PROJECT_ID },
      query: undefined,
      body: { title: "口播稿", artifactType: "master_script", stage: "script" },
    } as never,
    owner,
  )) as { data: { id: string } };
  SCRIPT_ARTIFACT_ID = artifact.data.id;
  // createArtifact 已自动建立空白 v1；再建立一版真实稿面，供版本切换和局部改稿使用。
  await compositeTransport.request(
    ep("artifacts.versions.create"),
    {
      params: { artifactId: SCRIPT_ARTIFACT_ID },
      query: undefined,
      body: { contentText: "初稿正文", changeSummary: "初稿" },
    } as never,
    owner,
  );
});

describe("artifacts ops registered in the composite transport", () => {
  it("稿件接口完整注册到持久层，缺少身份时逐项拒绝", async () => {
    // A persisted op called with NO ctx throws AuthenticationError; a mock op
    // would resolve. Use that to assert each id is routed to the real transport.
    for (const id of ARTIFACT_OP_IDS) {
      await expect(
        compositeTransport.request(ep(id), {} as never),
      ).rejects.toMatchObject({ name: "AuthenticationError" });
    }
    expect(ARTIFACT_OP_IDS).toEqual([
      "artifacts.list", "artifacts.create", "artifacts.get", "artifacts.versions.create",
      "artifacts.scriptPatches.apply", "artifacts.versions.list", "artifacts.versions.get",
      "artifacts.restore", "artifacts.relations.create",
    ]);
  });

  it("指定版本只带一份正文，轻量目录和正文均受稿件归属保护", async () => {
    const owner = ctx(canonicalDataset.user.id);
    const artifactId = SCRIPT_ARTIFACT_ID;
    const list = ENDPOINTS.listArtifactVersions;
    const { data: versions } = listEnvelope(list.response).parse(
      await compositeTransport.request(list, {
        params: { artifactId }, query: { page: 1, pageSize: 50 }, body: undefined,
      }, owner),
    );
    expect(versions.map((v) => v.versionNumber)).toEqual([1, 2]);
    const versionId = versions[1]!.id;
    const endpoint = ENDPOINTS.getArtifactVersion;
    const input = { params: { artifactId, versionId }, query: { includeIndex: true }, body: undefined };
    const raw = await compositeTransport.request(endpoint, input, owner);
    const { data } = successEnvelope(endpoint.response).parse(raw);
    expect(data).toMatchObject({ id: versionId, artifactId, contentText: "初稿正文", versionNumber: 2 });
    // 直接核对传输原文，避免响应解析剔除多余字段后掩盖整个历史正文被带回的问题。
    expect(raw).toHaveProperty("data.versionIndex", versions.map(({ id, versionNumber, createdAt, changeSummary }) =>
      ({ id, versionNumber, createdAt, changeSummary }),
    ));
    for (const viewer of [ctx("user-intruder"), ctx("user-intruder", owner.accountId!)]) {
      await expect(compositeTransport.request(endpoint, input, viewer))
        .rejects.toMatchObject({ name: "OwnershipError" });
    }
  });

  it("artifacts.list returns the seeded artifacts for the owner (user-scoped)", async () => {
    const res = (await compositeTransport.request(
      ep("artifacts.list", true),
      {
        params: { projectId: PROJECT_ID },
        query: { page: 1, pageSize: 50 },
        body: undefined,
      } as never,
      ctx(canonicalDataset.user.id),
    )) as { data: Array<{ id: string; projectId: string }> };
    expect(res.data.length).toBeGreaterThan(0);
    for (const row of res.data) {
      expect(row.projectId).toBe(PROJECT_ID);
    }
  });

  it("artifacts.versions.create round-trips: the new version is the current one + listable", async () => {
    const owner = ctx(canonicalDataset.user.id);
    const created = (await compositeTransport.request(
      ep("artifacts.versions.create"),
      {
        params: { artifactId: SCRIPT_ARTIFACT_ID },
        query: undefined,
        body: { contentText: "保存的新版本", changeSummary: "FE 保存" },
      } as never,
      owner,
    )) as { data: { id: string; versionNumber: number } };
    expect(created.data.id).toBeTruthy();

    const got = (await compositeTransport.request(
      ep("artifacts.get"),
      { params: { artifactId: SCRIPT_ARTIFACT_ID }, query: undefined, body: undefined } as never,
      owner,
    )) as { data: { currentVersionId: string } };
    expect(got.data.currentVersionId).toBe(created.data.id);

    const list = (await compositeTransport.request(
      ep("artifacts.versions.list", true),
      {
        params: { artifactId: SCRIPT_ARTIFACT_ID },
        query: { page: 1, pageSize: 50 },
        body: undefined,
      } as never,
      owner,
    )) as { data: Array<{ id: string }> };
    expect(list.data.some((r) => r.id === created.data.id)).toBe(true);
  });

  it("artifacts.restore round-trips: restoring re-points to the selected immutable version", async () => {
    const owner = ctx(canonicalDataset.user.id);
    const versionsBefore = (await compositeTransport.request(
      ep("artifacts.versions.list", true),
      {
        params: { artifactId: SCRIPT_ARTIFACT_ID },
        query: { page: 1, pageSize: 50 },
        body: undefined,
      } as never,
      owner,
    )) as { data: Array<{ id: string }> };
    const oldVersionId = versionsBefore.data[0]!.id;

    const restored = (await compositeTransport.request(
      ep("artifacts.restore"),
      {
        params: { artifactId: SCRIPT_ARTIFACT_ID },
        query: undefined,
        body: { versionId: oldVersionId },
      } as never,
      owner,
    )) as { data: { currentVersionId: string } };
    expect(restored.data.currentVersionId).toBe(oldVersionId);

    const versionsAfter = (await compositeTransport.request(
      ep("artifacts.versions.list", true),
      {
        params: { artifactId: SCRIPT_ARTIFACT_ID },
        query: { page: 1, pageSize: 50 },
        body: undefined,
      } as never,
      owner,
    )) as { data: Array<{ id: string }> };
    expect(versionsAfter.data).toHaveLength(versionsBefore.data.length);
  });

  it("[T-816] context readers 跟随 currentVersionId，而不是把最大版本当当前稿", async () => {
    const owner = ctx(canonicalDataset.user.id);
    const older = (await compositeTransport.request(
      ep("artifacts.versions.create"),
      {
        params: { artifactId: SCRIPT_ARTIFACT_ID },
        query: undefined,
        body: {
          contentText: "旧正文快照",
          contentData: {
            sections: [{ id: "stable-1", heading: "旧版", body: "旧正文" }],
          },
          changeSummary: "旧版",
        },
      } as never,
      owner,
    )) as { data: { id: string; versionNumber: number } };
    await compositeTransport.request(
      ep("artifacts.versions.create"),
      {
        params: { artifactId: SCRIPT_ARTIFACT_ID },
        query: undefined,
        body: {
          contentText: "最大版本正文",
          contentData: {
            sections: [{ id: "stable-1", heading: "新版", body: "最大版本正文" }],
          },
          changeSummary: "新版",
        },
      } as never,
      owner,
    );
    await compositeTransport.request(
      ep("artifacts.restore"),
      {
        params: { artifactId: SCRIPT_ARTIFACT_ID },
        query: undefined,
        body: { versionId: older.data.id },
      } as never,
      owner,
    );

    const runtime = await getChatRuntime();
    const index = await runtime.contextReaders.listProjectArtifacts?.(owner, {
      projectId: PROJECT_ID,
    });
    const text = await runtime.contextReaders.getArtifactText?.(owner, {
      projectId: PROJECT_ID,
      artifactType: "master_script",
    });
    expect(index?.items.find((item) => item.artifactType === "master_script"))
      .toMatchObject({ currentVersion: older.data.versionNumber });
    expect(text).toMatchObject({
      currentVersionId: older.data.id,
      versionNumber: older.data.versionNumber,
      truthPriority: "current_confirmed_script",
      fullText: "旧版\n旧正文",
      sections: [{ sectionRef: "stable-1", body: "旧正文" }],
    });
    expect(text?.contentHash).toMatch(/^[a-f0-9]{64}$/);
  });

  it("artifacts.scriptPatches.apply round-trips through the deterministic write command", async () => {
    const owner = ctx(canonicalDataset.user.id);
    const source = (await compositeTransport.request(
      ep("artifacts.versions.create"),
      {
        params: { artifactId: SCRIPT_ARTIFACT_ID },
        query: undefined,
        body: {
          contentText: "第一段\n\n第二段",
          contentData: {
            sections: [
              { id: "section-1", body: "第一段" },
              { id: "section-2", body: "第二段" },
            ],
          },
          changeSummary: "结构化脚本",
        },
      } as never,
      owner,
    )) as { data: { id: string } };

    const patched = (await compositeTransport.request(
      ep("artifacts.scriptPatches.apply"),
      {
        params: { artifactId: SCRIPT_ARTIFACT_ID },
        query: undefined,
        body: {
          expectedVersionId: source.data.id,
          sectionId: "section-2",
          expectedOriginalText: "第二段",
          replacementText: "只改第二段",
          changeSummary: "局部改稿",
        },
      } as never,
      owner,
    )) as { data: { id: string; contentData: { sections: Array<{ body: string }> } } };

    expect(patched.data.contentData.sections.map((section) => section.body)).toEqual([
      "第一段",
      "只改第二段",
    ]);
  });

  it("[T-732] 当前 AI 整稿没有历史 section id 时仍能按第 2 段重绑", async () => {
    const owner = ctx(canonicalDataset.user.id);
    const current = (await compositeTransport.request(
      ep("artifacts.versions.create"),
      {
        params: { artifactId: SCRIPT_ARTIFACT_ID },
        query: undefined,
        body: {
          contentText: "第一段\n\n第二段",
          contentData: {
            sections: [
              { heading: "第一段", body: "正文一" },
              { heading: "第二段", body: "正文二" },
            ],
          },
          changeSummary: "历史 AI 整稿",
        },
      } as never,
      owner,
    )) as { data: { id: string } };

    const runtime = await getChatRuntime();
    await expect(
      runtime.resolveCurrentScriptSelection?.(owner, {
        artifactId: SCRIPT_ARTIFACT_ID,
        versionId: current.data.id,
        sectionId: "script-saved-1",
        sectionIndex: 1,
        excerpt: "正文二",
      }),
    ).resolves.toEqual({
      artifactId: SCRIPT_ARTIFACT_ID,
      versionId: current.data.id,
      sectionId: "script-saved-1",
      originalText: "正文二",
      matchStrategy: "id",
    });
  });
});
