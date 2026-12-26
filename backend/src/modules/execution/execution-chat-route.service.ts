import { isDeepStrictEqual } from "node:util";
import { and, eq, aiTasks, executionTasks, type Db } from "@creatoros/backend";
import type { RequestContext } from "@creatoros/contract";
import { chatWorkerInputSchema } from "@creatoros/contract/execution-worker";
import { workspaceFilter } from "../../workspace-scope";
import { chatInputDigest } from "../ai/chat-turn-submission.service";
import { ConflictError } from "./execution.errors";

type ChatOwner = { aiTaskId: string; executionTaskId: string };

/** 在同一数据库快照核对双向绑定和模型摘要，避免解析凭据时再按 ID 重读业务任务。 */
export async function readFrozenChatExecutionRuntime(db: Db, ctx: RequestContext, owner: ChatOwner) {
  const [row] = await db.select({
    payload: executionTasks.payload,
    inputData: aiTasks.inputData,
    runtimeData: aiTasks.runtimeData,
  }).from(executionTasks).innerJoin(aiTasks, and(
    eq(aiTasks.id, executionTasks.ownerId),
    eq(aiTasks.executionTaskId, executionTasks.id),
    eq(aiTasks.taskType, "copilot.assist"),
    eq(aiTasks.userId, ctx.userId),
    workspaceFilter(aiTasks, ctx),
  )).where(and(
    eq(executionTasks.id, owner.executionTaskId),
    eq(executionTasks.ownerId, owner.aiTaskId),
    eq(executionTasks.kind, "ai_task"),
    eq(executionTasks.ownerType, "ai_task"),
    eq(executionTasks.userId, ctx.userId),
    workspaceFilter(executionTasks, ctx),
  ));
  const payload = row?.payload as Record<string, unknown> | undefined;
  if (!row || payload?.aiTaskId !== owner.aiTaskId) throw new ConflictError("聊天冻结引擎归属不符");
  const input = chatWorkerInputSchema.parse(payload.modelInput);
  if (
    (row.inputData as { modelInputDigest?: string }).modelInputDigest !== chatInputDigest(input) ||
    input.userId !== ctx.userId ||
    (input.accountId ?? null) !== (ctx.accountId ?? null) ||
    (input.groupId ?? null) !== (ctx.groupId ?? null)
  ) throw new ConflictError("聊天冻结引擎归属不符");
  const runtime = (row.runtimeData ?? {}) as Record<string, unknown>;
  const route = payload.executionRoute as {schemaVersion?: unknown} | undefined;
  const businessRoute = runtime.executionRoute as {schemaVersion?: unknown} | undefined;
  // modelInputDigest 不含路由。先核对两份持久化 JSON，再由 readFrozenModelRoute 校验完整契约。
  if (input.modelRoutingVersion === 2 || route?.schemaVersion === 2 || businessRoute?.schemaVersion === 2) {
    if (
      route?.schemaVersion !== 2 ||
      (payload.chatModelMode !== "text" && payload.chatModelMode !== "vision") ||
      payload.chatModelMode !== runtime.chatModelMode ||
      !isDeepStrictEqual(route, businessRoute)
    ) throw new ConflictError("聊天根路由与原任务不符");
  }
  return { engine: input.executionEngine, runtime };
}

export async function readFrozenChatExecutionEngine(db: Db, ctx: RequestContext, owner: ChatOwner) {
  return (await readFrozenChatExecutionRuntime(db, ctx, owner)).engine;
}
