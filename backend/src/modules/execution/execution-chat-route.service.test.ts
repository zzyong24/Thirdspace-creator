import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { aiTasks, createDb, eq, executionTasks, type Db } from "@creatoros/backend";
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

async function fixture(executionEngine: "pi" | "codex" = "pi") {
  const ctx = { userId: "fixture", accountId: nextId("account"), requestId: "test", source: "user" as const };
  const repo = createAiRepository(db, { now, nextId, userId: ctx.userId, accountId: ctx.accountId });
  const conversation = await repo.createConversation({ title: "运行环境", projectId: null, scope: "global" });
  const message = await repo.createMessage(conversation.id, {
    role: "user", content: "你好", attachments: [], modelMetadata: {},
  });
  const submitted = await createChatTurnSubmissionService(db, {
    now, nextId, assemble: async () => ({
      capability: "copilot.assist", system: "测试", messages: [{ role: "user", content: message.content }],
      maxSteps: 4, maxOutputTokens: 64, tools: [],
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
