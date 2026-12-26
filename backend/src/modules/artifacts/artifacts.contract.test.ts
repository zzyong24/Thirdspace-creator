import {projects,type Db as FixtureDb} from '@creatoros/backend';
async function seedOwnedProjects(db:FixtureDb){
 const rows=([["project-1", "user-1", "acct-1"]] as Array<[string,string,string]>).map(([id,userId,accountId])=>({id,userId,accountId,title:'真实测试父项目',brief:'',creationMode:'guided',status:'active',currentStage:'script',startedAt:new Date().toISOString(),createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()}));
 await db.insert(projects).values(rows).onConflictDoNothing();
}
import { describe, it, expect, beforeEach } from "vitest";
import { drizzle } from "drizzle-orm/pglite";
import { createDb, type Db } from "@creatoros/backend";
import {
  ENDPOINTS,
  ErrorCode,
  successEnvelope,
  listEnvelope,
  type Endpoint,
  type RequestContext,
  type Transport,
} from "@creatoros/contract";
import { createArtifactsService } from "./artifacts.service";
import { createArtifactsTransport } from "./artifacts.transport";
import {
  artifactResource,
  artifactVersionResource,
  artifactRelationResource,
} from "./artifacts.schema";

// Step 4 — drive each of the 8 ops through the transport against a real pglite db
// and assert the envelope `data` validates against the op's contract response DTO
// (foundation §5.4). Confirms currentVersionId/contentOutputId nullability,
// integer versionNumber, record contentData, enum coercion, and the list meta
// envelope (requestId + page/pageSize/total).

// [T-332 S2] strict 门下 ctx 必带号。
const ctx: RequestContext = {
  userId: "user-1",
  requestId: "req-1",
  source: "user",
  accountId: "acct-1",
};
const ep = (id: string, isList = false) =>
  ({ id, isList }) as unknown as Endpoint;

let db: Db;
let transport: Transport;
const statements: string[] = [];

beforeEach(async () => {
  const { client } = await createDb();
  statements.length = 0;
  db = drizzle(client, { logger: { logQuery(sql) { statements.push(sql); } } }) as Db;
  await seedOwnedProjects(db);
  let seq = 0;
  const service = createArtifactsService({
    db,
    now: () => "2026-06-21T04:00:00.000Z",
    nextId: (prefix: string) => `${prefix}-${++seq}`,
  });
  transport = createArtifactsTransport(() => service);
});

async function call(id: string, input: unknown, isList = false) {
  return transport.request(ep(id, isList), input as never, ctx);
}

async function makeArtifact(title = "脚本"): Promise<string> {
  const res = await call("artifacts.create", {
    params: { projectId: "project-1" },
    body: { title, artifactType: "master_script", stage: "script" },
  });
  return (res as { data: { id: string } }).data.id;
}

describe("artifacts.transport — contract conformance", () => {
  it("两窗口同时首存只建立一份稿件，后来的空稿不能抢占。未请求保护的旧调用仍可新建", async () => {
    const open = () => call("artifacts.create", {
      params: { projectId: "project-1" },
      body: { title: "分镜脚本", artifactType: "output_script", stage: "script", requireNoScript: true },
    });
    const results = await Promise.allSettled([open(), open()]);
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(results.find(result => result.status === "rejected")).toMatchObject({ reason: { code: ErrorCode.ConflictError } });
    expect(statements.filter(sql => /FROM "projects".*FOR UPDATE/i.test(sql)).length).toBeGreaterThanOrEqual(2);
    const list = () => call("artifacts.list", {params:{projectId:"project-1"},query:{page:1,pageSize:100}}, true);
    expect((await list() as {data:unknown[]}).data).toHaveLength(1);
    await makeArtifact("旧调用的新稿");
    expect((await list() as {data:unknown[]}).data).toHaveLength(2);
  });

  it("项目首存创建已提交但回包丢失，重新列举能找回唯一预留，AI 复用，正式保存仍受原版本保护", async () => {
    const params = { projectId: "project-1" };
    const body = { title: "首份脚本", artifactType: "output_script", stage: "script", requireNoScript: true };
    const lost = call("artifacts.create", { params, body }).then(() => { throw Error("连接中断"); });
    await expect(lost).rejects.toThrow("连接中断");
    const list = async () => listEnvelope(artifactResource).parse(await call(
      "artifacts.list", { params, query: { page: 1, pageSize: 200 } }, true,
    )).data;
    const rows = await list();
    expect(rows).toHaveLength(1);
    const initial = rows[0]!;
    expect(initial).toMatchObject({
      title: body.title, contentOutputId: null, currentVersionId: expect.any(String), currentVersionIsReserved: true,
    });
    const { createScriptDraftTargetService } = await import("./script-draft-target.service");
    const targets = createScriptDraftTargetService({
      now: () => new Date().toISOString(),
      nextId: () => { throw Error("已预留目标不能重复创建"); },
    });
    expect(await db.transaction(tx => targets.ensure(tx as unknown as Db, ctx, params.projectId))).toBe(initial.id);
    const save = (contentText: string) => call("artifacts.versions.create", {
      params: { artifactId: initial.id }, body: { contentText, expectedCurrentVersionId: initial.currentVersionId },
    });
    const saved = successEnvelope(artifactVersionResource).parse(await save("原窗口的本地稿")).data;
    expect(saved).toMatchObject({ versionNumber: 2, contentText: "原窗口的本地稿" });
    await expect(save("另一窗口的迟到写入")).rejects.toMatchObject({ code: ErrorCode.ConflictError });
    expect(await list()).toMatchObject([{ id: initial.id, currentVersionId: saved.id, currentVersionIsReserved: false }]);
  });

  it("首次保护只可预留项目分镜，普通新建的正式空稿不能被重新预留", async () => {
    const params = { projectId: "project-1" };
    const body = { title: "分镜脚本", artifactType: "output_script", stage: "script" };
    const guarded = (overrides = {}) => call("artifacts.create", {
      params, body: { ...body, ...overrides, requireNoScript: true },
    });
    await expect(guarded({ artifactType: "master_script" })).rejects.toMatchObject({ code: ErrorCode.ConflictError });
    await expect(guarded({ stage: "production" })).rejects.toMatchObject({ code: ErrorCode.ConflictError });
    const formal = successEnvelope(artifactResource).parse(await call("artifacts.create", { params, body })).data;
    expect(formal.currentVersionIsReserved).toBe(false);
    await expect(guarded()).rejects.toMatchObject({ code: ErrorCode.ConflictError });
    const got = await call("artifacts.get", { params: { artifactId: formal.id } });
    expect(successEnvelope(artifactResource).parse(got).data).toEqual(formal);
  });

  it("追加稿件时锁内仅读取历史最大版本号，不载入旧正文", async () => {
    const artifactId = await makeArtifact();
    statements.length = 0;
    await call("artifacts.versions.create", { params: { artifactId }, body: { contentText: "新稿" } });
    const select = statements.find(sql => sql.includes('from "artifact_versions"') && sql.includes('order by'));
    expect(select).toMatch(/select "version_number" from "artifact_versions".*desc limit/i);
    const lock = statements.findIndex(sql => sql.includes('from "artifacts"') && sql.includes("for update"));
    expect(lock).toBeGreaterThanOrEqual(0);
    expect(lock).toBeLessThan(statements.indexOf(select!));
  });

  it("旧版指针只载入指定正文，目录不带其他正文，拒绝跨稿件、跨账号及缺失版本", async () => {
    const artifactId = await makeArtifact();
    const params = { artifactId };
    const second = successEnvelope(artifactVersionResource).parse(await call(
      "artifacts.versions.create", { params, body: { contentText: "应当读到的旧稿", changeSummary: "更新" } },
    )).data;
    const third = successEnvelope(artifactVersionResource).parse(await call(
      "artifacts.versions.create", { params, body: { contentText: "此版正文不应出现在目录" } },
    )).data;
    await call("artifacts.restore", { params, body: { versionId: second.id, expectedCurrentVersionId: third.id } });
    const endpoint = ENDPOINTS.getArtifactVersion;
    const query = { includeIndex: true };
    const read = (id: string, versionId: string, accountId = ctx.accountId) => transport.request(
      endpoint, { params: { artifactId: id, versionId }, query, body: undefined }, { ...ctx, accountId },
    );
    const selected = successEnvelope(endpoint.response).parse(await read(artifactId, second.id));
    expect(selected.data).toMatchObject({ ...second, versionIndex: [
      { id: expect.any(String), versionNumber: 1 },
      { id: second.id, versionNumber: 2 },
      { id: third.id, versionNumber: 3 },
    ] });
    const preview = await call(endpoint.id, { params: { artifactId, versionId: third.id }, query: {} });
    expect(successEnvelope(endpoint.response).parse(preview).data).toEqual(third);
    expect(JSON.stringify(selected)).not.toContain("此版正文不应出现在目录");
    expect(endpoint.query.parse(query)).toEqual(query);
    await expect(read(await makeArtifact("另一稿"), second.id)).rejects.toMatchObject({code: ErrorCode.OwnershipError});
    await expect(read(artifactId, "不存在")).rejects.toMatchObject({code: ErrorCode.OwnershipError});
    await expect(read(artifactId, second.id, "acct-2")).rejects.toMatchObject({code: ErrorCode.OwnershipError});
    const oldRead = listEnvelope(artifactVersionResource).parse(await call("artifacts.versions.list", { params, query: { page: 1, pageSize: 1 } }, true));
    expect(oldRead.data).toHaveLength(3);
    expect(oldRead.data[2]).toEqual(third);
    const appended = successEnvelope(artifactVersionResource).parse(await call(
      "artifacts.versions.create", { params, body: { contentText: "恢复后新稿", expectedCurrentVersionId: second.id } },
    )).data;
    expect(appended.versionNumber).toBe(4);
    await expect(call("artifacts.versions.create", {params, body: { expectedCurrentVersionId: second.id }})).rejects.toMatchObject({code: ErrorCode.ConflictError});
    await expect(call("artifacts.restore", {params, body: { versionId: second.id, expectedCurrentVersionId: third.id }})).rejects.toMatchObject({code: ErrorCode.ConflictError});
    const current = successEnvelope(artifactResource).parse(await call("artifacts.get", {params}));
    expect(current.data.currentVersionId).toBe(appended.id);
  });
  it("artifacts.create / get → artifactResource", async () => {
    const created = await call("artifacts.create", {
      params: { projectId: "project-1" },
      body: { title: "主脚本", artifactType: "master_script", stage: "script" },
    });
    const parsed = successEnvelope(artifactResource).parse(created);
    expect(parsed.data.status).toBe("drafting");
    expect(parsed.data.currentVersionId).toBeTruthy();
    expect(parsed.data.contentOutputId).toBeNull();

    const got = await call("artifacts.get", {
      params: { artifactId: parsed.data.id },
    });
    expect(() => successEnvelope(artifactResource).parse(got)).not.toThrow();
  });

  it("artifacts.list → artifactResource[] + list meta", async () => {
    await makeArtifact("A1");
    const list = await call(
      "artifacts.list",
      { params: { projectId: "project-1" }, query: { page: 1, pageSize: 50 } },
      true,
    );
    const parsed = listEnvelope(artifactResource).parse(list);
    expect(parsed.data.length).toBe(1);
    expect(parsed.meta.total).toBe(1);
    expect(parsed.meta.requestId).toBe("req-1");
  });

  it("artifacts.versions.create / list → artifactVersionResource", async () => {
    const artifactId = await makeArtifact();
    const created = await call("artifacts.versions.create", {
      params: { artifactId },
      body: { contentText: "第二版", changeSummary: "edit" },
    });
    const parsed = successEnvelope(artifactVersionResource).parse(created);
    expect(parsed.data.versionNumber).toBe(2);
    expect(parsed.data.createdByType).toBe("user");

    const list = await call(
      "artifacts.versions.list",
      { params: { artifactId }, query: { page: 1, pageSize: 50 } },
      true,
    );
    const parsedList = listEnvelope(artifactVersionResource).parse(list);
    expect(parsedList.data.length).toBe(2);
  });

  it("artifacts.restore → artifactResource (selected immutable version becomes current)", async () => {
    const artifactId = await makeArtifact();
    const got = await call("artifacts.get", { params: { artifactId } });
    const v1Id = (got as { data: { currentVersionId: string } }).data
      .currentVersionId;
    await call("artifacts.versions.create", {
      params: { artifactId },
      body: { contentText: "第二版", changeSummary: "edit" },
    });
    const restored = await call("artifacts.restore", {
      params: { artifactId },
      body: { versionId: v1Id },
    });
    const parsed = successEnvelope(artifactResource).parse(restored);
    expect(parsed.data.currentVersionId).toBe(v1Id);
  });

  it("artifacts.scriptPatches.apply → artifactVersionResource", async () => {
    const artifactId = await makeArtifact();
    const source = await call("artifacts.versions.create", {
      params: { artifactId },
      body: {
        contentText: "原文一\n\n原文二",
        contentData: {
          sections: [
            { id: "section-1", body: "原文一" },
            { id: "section-2", body: "原文二" },
          ],
        },
        changeSummary: "结构化稿面",
      },
    });
    const sourceVersionId = (source as { data: { id: string } }).data.id;

    const patched = await call("artifacts.scriptPatches.apply", {
      params: { artifactId },
      body: {
        expectedVersionId: sourceVersionId,
        sectionId: "section-2",
        expectedOriginalText: "原文二",
        replacementText: "新原文二",
        changeSummary: "只改第二段",
      },
    });
    const parsed = successEnvelope(artifactVersionResource).parse(patched);
    expect(parsed.data.contentData?.sections).toEqual([
      { id: "section-1", body: "原文一" },
      { id: "section-2", body: "新原文二" },
    ]);
  });

  it("artifacts.relations.create → artifactRelationResource", async () => {
    const source = await makeArtifact("源");
    const target = await makeArtifact("目标");
    const rel = await call("artifacts.relations.create", {
      params: { artifactId: source },
      body: { targetArtifactId: target, relationType: "references" },
    });
    const parsed = successEnvelope(artifactRelationResource).parse(rel);
    expect(parsed.data.relationType).toBe("references");
    expect(parsed.data.sourceArtifactId).toBe(source);
  });
});

it('只读预留投影不可由公开create/version请求伪造，私有指针始终不外泄',async()=>{
 const {createScriptDraftTargetService}=await import('./script-draft-target.service');let seq=0;
 const reservedId=await db.transaction(tx=>createScriptDraftTargetService({now:()=>new Date().toISOString(),nextId:prefix=>`reserved-t1331-${prefix}-${++seq}`}).ensure(tx as unknown as Db,ctx,'project-1'));
 const reserved=(await call('artifacts.get',{params:{artifactId:reservedId}})) as {data:Record<string,unknown>};expect(reserved.data.currentVersionIsReserved).toBe(true);expect(reserved.data).not.toHaveProperty('scriptDraftReservationVersionId');
 const forged=(await call('artifacts.create',{params:{projectId:'project-1'},body:{title:'正式公开空稿',artifactType:'output_script',stage:'script',currentVersionIsReserved:true,scriptDraftReservationVersionId:reserved.data.currentVersionId}})) as {data:Record<string,unknown>};
 expect(forged.data.currentVersionIsReserved).toBe(false);expect(forged.data).not.toHaveProperty('scriptDraftReservationVersionId');
 await call('artifacts.versions.create',{params:{artifactId:reservedId},body:{contentText:'',currentVersionIsReserved:true,scriptDraftReservationVersionId:reserved.data.currentVersionId}});
 const confirmed=(await call('artifacts.get',{params:{artifactId:reservedId}})) as {data:Record<string,unknown>};expect(confirmed.data.currentVersionIsReserved).toBe(false);expect(confirmed.data).not.toHaveProperty('scriptDraftReservationVersionId');
 const {currentVersionIsReserved:ignored,...oldDto}=confirmed.data;expect(()=>artifactResource.parse(oldDto)).not.toThrow();
});
