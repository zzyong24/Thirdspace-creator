import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { createDb, type Db } from "@creatoros/backend";
import { createAiRepository } from "../ai/ai.repository";
import { createChatTurnSubmissionService } from "../ai/chat-turn-submission.service";
import { createChatWorkerDispatcher } from "./model-worker-dispatcher";

const calls = vi.hoisted(() => ({
  run: vi.fn(async () => {}), validated: vi.fn(), stop: vi.fn(async () => {}),
}));
vi.mock("./worker-supervisor", () => ({createWorkerSupervisor: () => calls}));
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

it.each(["dynamic", "static", "missing"] as const)("目录 %s 在执行前校验一次，未装配的工具不能进入 Worker", async mode => {
  const ctx = {userId:"dispatcher-test",accountId:"dispatcher-test",requestId:"test",source:"user" as const};
  const repo = createAiRepository(db, {userId:ctx.userId,accountId:ctx.accountId,now:()=>new Date().toISOString(),nextId:p=>p+"-"+ ++seq});
  const conversation = await repo.createConversation({title:"工具验证",scope:"global",projectId:null});
  const source = await repo.createMessage(conversation.id,{role:"user",content:"检查",attachments:[],modelMetadata:{}});
  await createChatTurnSubmissionService(db,{
    assemble:async()=>({capability:"copilot.assist",system:"目录",messages:[{role:"user",content:"检查"}],
      maxSteps:4,maxOutputTokens:128,tools:mode==="missing"
        ? [{name:"context.projects",version:"1",effect:"none",description:"项目",parameters:{type:"object"}}] : []}),
  }).submit(ctx,{conversationId:conversation.id,sourceMessageId:source.id});
  const resolveTools = vi.fn(async () => ({}));
  const dispatcher = createChatWorkerDispatcher(db,{
    entryPath:"unused",workerId:"test",modelConcurrency:1,budget:{maxCalls:5,maxTokens:10000,deadlineMs:30000},
    resolveModelCredential:async()=>{throw Error("测试禁止外部请求");},
    ...(mode==="static" ? {tools:{}} : {resolveTools}),
  });
  try {
    await dispatcher.drainOnce();
    expect(resolveTools).toHaveBeenCalledTimes(mode==="static"?0:1);
    expect(calls.run).toHaveBeenCalledTimes(mode==="missing"?0:1);
    expect(calls.validated).toHaveBeenCalledOnce();
  } finally {
    await dispatcher.stop();
  }
});
