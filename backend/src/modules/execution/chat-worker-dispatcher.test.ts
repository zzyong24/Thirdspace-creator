import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { createDb, eq, executionTasks, OwnershipError, type Db } from "@creatoros/backend";
import type { ExecutionRef } from "@creatoros/contract/execution-worker";
import { z } from "zod";
import { createAiRepository } from "../ai/ai.repository";
import { createChatTurnSubmissionService, type ChatTurnAssembly } from "../ai/chat-turn-submission.service";
import { createChatWorkerDispatcher } from "./model-worker-dispatcher";
import { createExecutionCallLedgerService } from "./execution-call-ledger.service";
import { createPersistentTaskService } from "./persistent-task.service";
import type { WorkerSupervisorOptions, WorkerSupervisorPorts } from "./worker-supervisor";

const calls = vi.hoisted(() => ({
  start: vi.fn(async () => ["chat.research"]), cancel: vi.fn(),
  run: vi.fn(async (_ref: ExecutionRef, _ports: WorkerSupervisorPorts) => {}),
  sent: vi.fn(), validated: vi.fn(), reread: vi.fn(), stop: vi.fn(async () => {}),
}));
vi.mock("./execution-worker-call-ports.service", async importOriginal => {
  const actual = await importOriginal<typeof import("./execution-worker-call-ports.service")>();
  const create = actual.createExecutionWorkerCallPorts;
  return {...actual, createExecutionWorkerCallPorts: (...args: Parameters<typeof create>) => {
    const ports = create(...args);
    return {...ports, readTaskContext: async (...input: Parameters<typeof ports.readTaskContext>) => {
      calls.reread();
      return ports.readTaskContext(...input);
    }};
  }};
});
vi.mock("./worker-supervisor", () => ({createWorkerSupervisor: ({ports}: WorkerSupervisorOptions) => ({
  ...calls,
  async run(ref: ExecutionRef) {
    // 无需预检特定能力时，真实 supervisor 在 run 中才启动，再次准入后才发送。
    await calls.run(ref,ports);
    await ports.validate(ref,"admission");
    calls.sent(ref);
  },
})}));
vi.mock("./execution-chat-tool-ports.service", async importOriginal => {
  const actual = await importOriginal<typeof import("./execution-chat-tool-ports.service")>();
  const create = actual.createExecutionChatToolPorts;
  return {...actual, createExecutionChatToolPorts: (...args: Parameters<typeof create>) => {
    const ports = create(...args);
    return {...ports, validateTask: async (...input: Parameters<typeof ports.validateTask>) => {
      calls.validated();
      return ports.validateTask(...input);
    }};
  }};
});

let db: Db, close: () => Promise<void>, seq = 0;
beforeAll(async () => {
  const f = await createDb();
  db = f.db;
  close = () => f.client.close();
});
beforeEach(() => vi.clearAllMocks());
afterAll(async () => close?.());

const ctx = {userId:"dispatcher-test",accountId:"dispatcher-test",requestId:"test",source:"user" as const};
async function submit(tools: ChatTurnAssembly["tools"]) {
  const repo = createAiRepository(db, {userId:ctx.userId,accountId:ctx.accountId,now:()=>new Date().toISOString(),nextId:p=>p+"-"+ ++seq});
  const conversation = await repo.createConversation({title:"工具验证",scope:"global",projectId:null});
  const source = await repo.createMessage(conversation.id,{role:"user",content:"检查",attachments:[],modelMetadata:{}});
  return createChatTurnSubmissionService(db,{
    assemble:async()=>({capability:"copilot.assist",system:"目录",messages:[{role:"user",content:"检查"}],
      maxSteps:4,maxOutputTokens:128,tools}),
  }).submit(ctx,{conversationId:conversation.id,sourceMessageId:source.id});
}
const options = {
  entryPath:"unused",workerId:"test",modelConcurrency:1,budget:{maxCalls:5,maxTokens:10000,deadlineMs:30000},
  resolveModelCredential:async()=>{throw Error("测试禁止外部请求");},
};

it.each(["dynamic", "static", "missing"] as const)("目录 %s 在执行前校验一次，未装配的工具不能进入 Worker", async mode => {
  const {executionTaskId} = await submit(mode==="missing"
    ? [{name:"context.projects",version:"1",effect:"none",description:"项目",parameters:{type:"object"}}] : []);
  const resolveTools = vi.fn(async () => ({}));
  const dispatcher = createChatWorkerDispatcher(db,{
    ...options,
    ...(mode==="static" ? {tools:{}} : {resolveTools}),
  });
  try {
    await dispatcher.drainOnce();
    expect(resolveTools).toHaveBeenCalledTimes(mode==="static"?0:1);
    expect(calls.run).toHaveBeenCalledTimes(mode==="missing"?0:1);
    if (mode === "missing") expect(await createPersistentTaskService(db).get(ctx, executionTaskId)).toMatchObject({
      status:"failed", errorCode:"CHAT_WORKER_INPUT_UNAVAILABLE",
    });
    expect(calls.validated).toHaveBeenCalledOnce();
    // Worker 本身仍可读取输入，目录装配期间无需再通过此通用端口读取同一份载荷。
    expect(calls.reread).not.toHaveBeenCalled();
  } finally {
    await dispatcher.stop();
  }
});

it.each(["missing","invalid"] as const)("T-1507 目录装配后重验 %s 预算，补齐旧任务且拒绝损坏值", async mode => {
  const {executionTaskId} = await submit([]);
  const dispatcher = createChatWorkerDispatcher(db,{
    ...options,
    async resolveTools() {
      await db.update(executionTasks).set({
        executionBudget:mode==="missing"?null:{policy:"invalid"}, deadlineAt:null,
      }).where(eq(executionTasks.id,executionTaskId));
      return {};
    },
  });
  try {
    await dispatcher.drainOnce();
    expect(calls.sent).toHaveBeenCalledTimes(mode==="missing"?1:0);
    if(mode==="missing"){
      const [row]=await db.select().from(executionTasks).where(eq(executionTasks.id,executionTaskId));
      expect(row?.executionBudget).toMatchObject(options.budget);
      expect(row?.deadlineAt).toEqual(expect.any(String));
    }
    expect(calls.reread).not.toHaveBeenCalled();
  } finally { await dispatcher.stop(); }
});

function interruptStatusRead() {
  vi.spyOn(db, "select").mockImplementationOnce(() => { throw new Error("巡检读取临时失败"); });
}

it.each(["empty", "admission", "denied", "revoked", "started", "settled"] as const)("T-1507 装配期间巡检中断，仅无调用的读库故障按原租约恢复，场景 %s", async mode => {
  const {executionTaskId} = await submit([]);
  const tasks = createPersistentTaskService(db);
  const ledger = createExecutionCallLedgerService(db, options);
  let first!: ExecutionRef;
  const dispatcher = createChatWorkerDispatcher(db,{
    ...options,
    async resolveTools(_ctx, _input, ref, signal) {
      if (ref.attempt !== 1) return {};
      first = ref;
      if (mode === "started" || mode === "settled") {
        const call = await ledger.reserve(ref,{
          operationKey:"original", kind:"model", inputDigest:"sha256:"+"a".repeat(64), reservedTokens:128,
        });
        await ledger.start(ref, call.id);
        if (mode === "settled") await ledger.settle(ref, call.id, {status:"settled", usage:{totalTokens:12}});
      }
      // 解析器等待时只有控制巡检会读库；中断后迟到的目录不能下发。
      if (mode === "admission") vi.spyOn(db, "transaction").mockRejectedValueOnce(new Error("准入读库临时失败"));
      else if (mode === "denied") vi.spyOn(db, "transaction").mockRejectedValueOnce(new OwnershipError("工作区不可用"));
      else interruptStatusRead();
      if (mode === "revoked") vi.spyOn(db, "transaction").mockRejectedValueOnce(new OwnershipError("中断后准入资格已改变"));
      await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), {once:true}));
      return {};
    },
  });
  try {
    expect(await dispatcher.drainOnce()).toBe(1);
    expect(calls.cancel).toHaveBeenCalledWith(first);
    expect(calls.run).not.toHaveBeenCalled();
    expect(calls.sent).not.toHaveBeenCalled();
    const state = await tasks.get(ctx, executionTaskId);
    const recorded = await ledger.inspect(first);
    if (mode !== "empty" && mode !== "admission") {
      expect(state).toMatchObject(mode === "started"
        ? {runtimeStatus:"unknown_result", errorCode:"CHAT_WORKER_INPUT_UNAVAILABLE"}
        : {status:"failed", errorCode:"CHAT_WORKER_INPUT_UNAVAILABLE"});
      expect(recorded.calls.map(call => call.status)).toEqual(mode === "started" || mode === "settled" ? [mode] : []);
      if (mode === "settled") expect(recorded.spentTokens).toBe(12);
      expect(await dispatcher.drainOnce()).toBe(0);
      return;
    }
    expect(recorded.calls).toEqual([]);
    expect(state).toMatchObject({status:"running", attempt:1, errorCode:null, leaseOwner:options.workerId});
    expect(await dispatcher.drainOnce()).toBe(0);
    const recovery = createPersistentTaskService(db,{now:()=>state.leaseExpiresAt!});
    expect((await recovery.recoverExpiredLeases({taskId:executionTaskId})).requeued).toBe(1);
    expect(await dispatcher.drainOnce()).toBe(1);
    expect(calls.sent).toHaveBeenCalledOnce();
    expect(calls.sent).toHaveBeenCalledWith(expect.objectContaining({executionTaskId, attempt:2}));
    await expect(ledger.inspect(first)).rejects.toThrow("执行凭证已失效");
  } finally {
    vi.restoreAllMocks();
    await dispatcher.stop();
  }
});

it("T-1507 巡检中断期间 Worker 真实缺少能力仍按原错误收口", async () => {
  const research = {name:"material.gather",version:"1",execution:"worker.research",effect:"none"} as const;
  const {executionTaskId} = await submit([{...research,description:"研究",parameters:{type:"object"}}]);
  const dispatcher = createChatWorkerDispatcher(db, {
    ...options, tools:{[research.name]:{...research,parameters:z.object({}),approve:async()=>({status:"not-applicable" as const})}},
  });
  calls.start.mockImplementationOnce(async () => {
    interruptStatusRead();
    await vi.waitFor(()=>expect(calls.cancel).toHaveBeenCalled(), {timeout:3000});
    return [];
  });
  try {
    await dispatcher.drainOnce();
    expect(calls.sent).not.toHaveBeenCalled();
    expect(await createPersistentTaskService(db).get(ctx,executionTaskId)).toMatchObject({
      status:"failed", errorCode:"CHAT_WORKER_INPUT_UNAVAILABLE",
    });
  } finally {
    vi.restoreAllMocks();
    await dispatcher.stop();
  }
});

it.each(["transient","late","cancel","pause"] as const)("Worker 启动期间 %s 后，旧租约不能再下发任务", async mode => {
  const research = {name:"material.gather",version:"1",execution:"worker.research",effect:"none"} as const;
  const {executionTaskId} = await submit(mode==="late"?[]:[{...research,description:"研究",parameters:{type:"object"}}]);
  const tasks = createPersistentTaskService(db);
  const signals: AbortSignal[] = [];
  const dispatcher = createChatWorkerDispatcher(db,{
    ...options,
    async resolveTools(_ctx,_input,_ref,signal) {
      signals.push(signal);
      return {[research.name]:{...research,parameters:z.object({}),approve:async()=>({status:"not-applicable" as const})}};
    },
  });
  const command = (action:"cancel"|"pause"|"resume") =>
    tasks.command(ctx,{taskIds:[executionTaskId],command:action,idempotencyKey:executionTaskId+"-"+action});
  async function interruptStartup() {
    // 启动握手挂起期间只有巡检会读库。模拟一次故障，之后所有准入检查均可正常读库。
    if(mode==="transient"||mode==="late")interruptStatusRead();
    else await command(mode);
    await vi.waitFor(()=>expect(calls.cancel).toHaveBeenCalled(),{timeout:3000});
  }
  const settlementAllowed = vi.fn();
  if(mode==="late")calls.run.mockImplementationOnce(async (ref,ports) => {
    await interruptStartup();
    // 中断仅阻止新动作，同租约下已发生调用的结算检查仍可通过。
    await ports.validate(ref,"settlement");
    settlementAllowed();
  });
  else calls.start.mockImplementationOnce(async () => { await interruptStartup(); return ["chat.research"]; });
  try {
    await dispatcher.drainOnce();
    expect(calls.cancel).toHaveBeenCalledWith(expect.objectContaining({executionTaskId,attempt:1}));
    if(mode==="late")expect(settlementAllowed).toHaveBeenCalledOnce();
    else expect(calls.run).not.toHaveBeenCalled();
    expect(calls.sent).not.toHaveBeenCalled();
    expect(signals[0]?.aborted).toBe(true);
    const state = await tasks.get(ctx,executionTaskId);
    expect(state.status).toBe(mode==="pause"?"paused":mode==="cancel"?"cancelled":"running");
    if(mode!=="cancel"){
      if(mode==="pause")await command("resume");
      else {
        const recovery = createPersistentTaskService(db,{now:()=>state.leaseExpiresAt!});
        expect((await recovery.recoverExpiredLeases({taskId:executionTaskId})).requeued).toBe(1);
      }
      await dispatcher.drainOnce();
      expect(calls.sent).toHaveBeenCalledOnce();
      expect(calls.sent).toHaveBeenCalledWith(expect.objectContaining({executionTaskId,attempt:2}));
      expect(signals).toHaveLength(2);
      expect(signals[1]).not.toBe(signals[0]);
      expect(calls.validated).toHaveBeenCalledTimes(2);
    }
  } finally {
    vi.restoreAllMocks();
    await dispatcher.stop();
  }
});
