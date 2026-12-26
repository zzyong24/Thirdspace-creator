import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { aiTasks, createDb, eq, executionTasks, type Db } from "@creatoros/backend";
import { createExecutionRoute } from "@creatoros/contract/execution-worker";
import { freezeSelectedModelRoutes } from "../ai-runtime/capability-model-routing";
import { createAiRepository } from "../ai/ai.repository";
import { createChatTurnSubmissionService } from "../ai/chat-turn-submission.service";
import { readFrozenChatExecutionEngine, readFrozenChatExecutionRuntime } from "./execution-chat-route.service";

let db: Db, close: () => Promise<void>, seq = 0;
const now = () => new Date().toISOString();
const nextId = (prefix: string) => prefix + "-frozen-" + ++seq;
beforeAll(async () => {
  const f = await createDb();
  db = f.db;
  close = () => f.client.close();
});
afterAll(async () => close?.());

async function fixture(executionEngine: "pi" | "codex" = "pi", chatModelMode?: "text" | "vision") {
  const ctx = { userId: "fixture", accountId: nextId("account"), requestId: "test", source: "user" as const };
  const repo = createAiRepository(db, { now, nextId, userId: ctx.userId, accountId: ctx.accountId });
  const conversation = await repo.createConversation({ title: "运行环境", projectId: null, scope: "global" });
  const message = await repo.createMessage(conversation.id, {
    role: "user", content: "你好", attachments: [], modelMetadata: {},
  });
  const executionRoute = chatModelMode && await freezeSelectedModelRoutes({
    choices: {text:"codex", vision:"codex", image:"self", video:"self", audio:"local", embed:"self"},
    revision: 1, main: {mode:chatModelMode, capability:"copilot.assist"},
    read: async (entry, source) => source === "codex"
      ? {status:"ready", identity:{protocolKind:"codex-app-server", runtimeVersion:"0.159.3", requestedModel:`fixture-${entry.mode}`}}
      : {status:"unavailable", reasonCode:"MODEL_NOT_CONFIGURED"},
  });
  const submitted = await createChatTurnSubmissionService(db, {
    now, nextId, assemble: async () => ({
      capability: "copilot.assist", system: "测试", messages: [{ role: "user", content: message.content }],
      maxSteps: 4, maxOutputTokens: 64, tools: [], executionRoute, chatModelMode,
    }),
  }).submit(ctx, { conversationId: conversation.id, sourceMessageId: message.id, executionEngine });
  return { ctx, owner: { aiTaskId: submitted.taskId, executionTaskId: submitted.executionTaskId } };
}

it.each(["pi", "codex"] as const)("一次读取 %s 的原冻结引擎和业务运行数据，旧调用者仍只拿引擎", async engine => {
  const { ctx, owner } = await fixture(engine);
  const [task] = await db.select().from(aiTasks).where(eq(aiTasks.id, owner.aiTaskId));
  const spy = vi.spyOn(db, "select");
  try {
    expect(await readFrozenChatExecutionRuntime(db, ctx, owner)).toEqual({ engine, runtime: task!.runtimeData });
    expect(spy).toHaveBeenCalledOnce();
  } finally {
    spy.mockRestore();
  }
  expect(await readFrozenChatExecutionEngine(db, ctx, owner)).toBe(engine);
});

it.each(["text", "vision"] as const)("T-1507 单次读取一致的 V2 %s 路由", async mode => {
  const {ctx, owner} = await fixture("codex", mode);
  const select = vi.spyOn(db, "select");
  try {
    const result = await readFrozenChatExecutionRuntime(db, ctx, owner);
    expect(result).toMatchObject({engine:"codex", runtime:{
      chatModelMode:mode, executionRoute:{schemaVersion:2, routes:{
        [`${mode}:copilot.assist`]:{identity:{requestedModel:`fixture-${mode}`}},
      }},
    }});
    expect(select).toHaveBeenCalledOnce();
  } finally { select.mockRestore(); }
});

it.each(["业务缺失", "执行缺失", "业务降版", "两侧降版", "路由项变化", "模式变化", "模式缺失"] as const)(
  "T-1507 V2 %s 时凭据解析前拒绝，不能套用旧任务回退", async change => {
    const {ctx, owner} = await fixture("codex", "text");
    const [execution] = await db.select().from(executionTasks).where(eq(executionTasks.id, owner.executionTaskId));
    const [task] = await db.select().from(aiTasks).where(eq(aiTasks.id, owner.aiTaskId));
    const payload = execution!.payload as Record<string, unknown>;
    const runtime = task!.runtimeData as Record<string, unknown>;
    const legacy = createExecutionRoute("codex");
    if (change === "业务缺失") delete runtime.executionRoute;
    if (change === "执行缺失") delete payload.executionRoute;
    if (change === "业务降版" || change === "两侧降版") runtime.executionRoute = legacy;
    if (change === "两侧降版") payload.executionRoute = legacy;
    if (change === "路由项变化") {
      // 只改一项，保留原摘要值；不能只比较摘要字段。
      const route = runtime.executionRoute as {routes:Record<string, {identity:{requestedModel:string}}>};
      route.routes["text:copilot.assist"]!.identity.requestedModel = "other";
    }
    if (change === "模式变化") runtime.chatModelMode = "vision";
    if (change === "模式缺失") delete payload.chatModelMode;
    await db.update(executionTasks).set({payload}).where(eq(executionTasks.id, owner.executionTaskId));
    await db.update(aiTasks).set({runtimeData:runtime}).where(eq(aiTasks.id, owner.aiTaskId));
    const resolveCredential = vi.fn();
    await expect(readFrozenChatExecutionRuntime(db, ctx, owner).then(resolveCredential)).rejects.toThrow("聊天根路由与原任务不符");
    expect(resolveCredential).not.toHaveBeenCalled();
  },
);

it("读取凭据前拒绝跨用户、跨组、跨账号、替换绑定和被改动的模型输入", async () => {
  const { ctx, owner } = await fixture();
  const other = await fixture();
  for (const invalid of [{ ...ctx, userId: "other" }, { ...ctx, groupId: "other" }, other.ctx]) {
    await expect(readFrozenChatExecutionRuntime(db, invalid, owner)).rejects.toThrow();
  }
  await expect(readFrozenChatExecutionRuntime(db, ctx, { ...owner, executionTaskId: other.owner.executionTaskId })).rejects.toThrow();
  const [row] = await db.select().from(executionTasks).where(eq(executionTasks.id, owner.executionTaskId));
  const payload = row!.payload as {modelInput: Record<string, unknown>};
  await db.update(executionTasks).set({payload:{...payload, modelInput:{...payload.modelInput, system:"其他"}}})
    .where(eq(executionTasks.id, owner.executionTaskId));
  await expect(readFrozenChatExecutionRuntime(db, ctx, owner)).rejects.toThrow("归属");
});

it("兼容没有运行路由的原任务，执行类型不符时拒绝", async () => {
  const { ctx, owner } = await fixture();
  await db.update(aiTasks).set({runtimeData:{}}).where(eq(aiTasks.id, owner.aiTaskId));
  expect(await readFrozenChatExecutionRuntime(db, ctx, owner)).toEqual({ engine:"pi", runtime:{} });
  await db.update(executionTasks).set({ownerType:"project"}).where(eq(executionTasks.id, owner.executionTaskId));
  await expect(readFrozenChatExecutionRuntime(db, ctx, owner)).rejects.toThrow("归属");
});
