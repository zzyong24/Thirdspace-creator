import { createHash } from "node:crypto";
import type { Db } from "@creatoros/backend";
import { executionBudgetSchema, workerTaskInputSchema, workerPortInputSchemas, type ExecutionRef } from "@creatoros/contract/execution-worker";
import { createExecutionLeaseService } from "./execution-lease.service";
import { createExecutionCallLedgerService } from "./execution-call-ledger.service";
import { ConflictError } from "./execution.errors";

/** 仅在租约已锁定任务后调用。连续预算允许没有截止时间，其他预算必须补齐旧值。 */
export function needsModelBudget(task: {executionBudget: unknown; deadlineAt: string | null}) {
  return task.executionBudget === null ||
    (executionBudgetSchema.parse(task.executionBudget).deadlineMs !== null && task.deadlineAt === null);
}

/** 后端模型调用端口。模型输入由后端预先固化到任务载荷，Worker 不能自报输入或预算。 */
export function createExecutionWorkerCallPorts(db: Db, deps: Parameters<typeof createExecutionCallLedgerService>[1]) {
  const leases = createExecutionLeaseService(db, deps);
  const ledger = createExecutionCallLedgerService(db, deps);
  // 同一个已验证、已加锁的任务决定模型输入、归属和路由模式。只将 input 交给 Worker。
  const readModelScope = async (ref: ExecutionRef) => {
    const {needsBudget, ...scope} = await leases.withLease(ref, "admission", async ({task,context}) => {
      if (task.kind !== "ai_task") throw new ConflictError("当前任务不是模型任务");
      const payload = task.payload as Record<string, unknown>;
      const input = workerTaskInputSchema.parse(payload.modelInput);
      // withLease 已检查持久期限，仍须校验预算结构。旧任务缺预算或有限期限时才由账本补齐。
      const needsBudget = (input.kind === "agentic.run" || input.kind === "chat.run") && needsModelBudget(task);
      return {input, context, aiTaskId:task.ownerId, chatModelMode:payload.chatModelMode, needsBudget};
    });
    if (needsBudget) await ledger.initializeBudget(ref);
    return scope;
  };
  const readTaskContext = async (ref: ExecutionRef) => (await readModelScope(ref)).input;
  return {
    initializeBudget: ledger.initializeBudget,
    readTaskContext,
    readModelScope,
    async reserveCall(ref: ExecutionRef, raw: unknown) {
      const request = workerPortInputSchemas.reserveCall.parse(raw);
      const input = await readTaskContext(ref);
      if (input.kind !== "model.generate" || request.operationKey !== input.operationKey || request.maxOutputTokens !== input.maxOutputTokens) {
        throw new ConflictError("调用请求与后端固化输入不符");
      }
      // 仅作为短文本请求的保守预算预留：UTF-8 字节数加协议余量；结算始终记录供应商真实用量。
      const reservedTokens = Buffer.byteLength(input.prompt) + Buffer.byteLength(input.system ?? "") + 1024 + input.maxOutputTokens;
      const inputDigest = `sha256:${createHash("sha256").update(JSON.stringify(input)).digest("hex")}`;
      const retryOfCallId = await leases.withLease(ref, "admission", async ({task}) => task.retryOfCallId);
      const call = await ledger.reserve(ref, {operationKey: input.operationKey, kind: "model", inputDigest, reservedTokens, ...(retryOfCallId ? {retryOfCallId} : {})});
      return {callId: call.id, status: call.status, ...(call.resultText ? {resultText: call.resultText} : {})};
    },
    async startCall(ref: ExecutionRef, raw: unknown) {
      const {callId} = workerPortInputSchemas.startCall.parse(raw);
      await leases.withLease(ref,"admission",async({task})=>{if((task.payload as {modelInput?:{kind?:string}}).modelInput?.kind==="asset.generate")throw new ConflictError("素材必须使用专用启动端口");});
      const call = await ledger.start(ref, callId, call => {if(call.kind!=="model" || call.parentCallId || call.accountingBasis!=="tokens")throw new ConflictError("通用模型端口只能启动根模型调用");});
      return {callId: call.id, status: call.status};
    },
    async settleCall(ref: ExecutionRef, raw: unknown) {
      const {callId, ...settlement} = workerPortInputSchemas.settleCall.parse(raw);
      await leases.withLease(ref,"settlement",async({task})=>{if((task.payload as {modelInput?:{kind?:string}}).modelInput?.kind==="asset.generate")throw new ConflictError("素材必须使用专用结算端口");});
      const call = await ledger.settle(ref, callId, settlement.status === "settled" ? {status:"settled", usage:settlement.usage, resultText:settlement.text} : settlement, call => {if(call.kind!=="model" || call.parentCallId || call.accountingBasis!=="tokens")throw new ConflictError("通用模型端口只能结算根模型调用");});
      return {callId: call.id, status: call.status};
    },
  };
}
