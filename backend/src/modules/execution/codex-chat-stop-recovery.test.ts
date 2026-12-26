import { afterAll, beforeAll, it, expect } from "vitest";
import { createDb, eq, executionCalls, type Db } from "@creatoros/backend";
import { CODEX_TURN_STOP_MESSAGES } from "@creatoros/contract/provider-error-detail";
import { createChatFixtureService } from "./chat-submission.fixture";
import { createChatTurnSubmissionService } from "../ai/chat-turn-submission.service";
import { createExternalChatTurnService } from "../ai/external-chat-turn.service";
import { freezeSelectedModelRoutes } from "../ai-runtime/capability-model-routing";
import { createPersistentTaskService } from "./persistent-task.service";
import { createExecutionCodexCallService } from "./execution-codex-call.service";
import { createExecutionWorkerOutcomeService } from "./execution-worker-outcome.service";

let db: Db, close: () => Promise<void>, seq = 0;
const nextId = (prefix: string) => prefix + "-stop-" + ++seq;
beforeAll(async () => {
  const connection = await createDb();
  db = connection.db;
  close = () => connection.client.close();
});
afterAll(async () => close?.());

async function original(errorCode: string) {
  const ctx = { userId: nextId("user"), accountId: nextId("account"), requestId: "test", source: "user" as const };
  const ai = createChatFixtureService({ db, now: () => new Date().toISOString(), nextId });
  const conversation = await ai.createConversation(ctx, {title:"限流", projectId:null, scope:"global"});
  const message = await ai.createMessage(ctx,conversation.id,{content:"你好"});
  const executionRoute = await freezeSelectedModelRoutes({
    choices: {text:"codex", vision:"codex", image:"self", video:"self", audio:"local", embed:"self"},
    revision:1, main:{mode:"text",capability:"copilot.assist"},
    read: async (_,source) => source==="codex"
      ? {status:"ready",identity:{protocolKind:"codex-app-server",runtimeVersion:"0.159.3",requestedModel:"fixture-text"}}
      : {status:"unavailable",reasonCode:"MODEL_NOT_CONFIGURED"},
  });
  const {executionTaskId: id} = await createChatTurnSubmissionService(db,{
    nextId,assemble: async()=>({capability:"copilot.assist",system:"测试",messages:[{role:"user",content:"你好"}],
      maxSteps:4,maxOutputTokens:64,tools:[],executionRoute,executionEngine:"codex",chatModelMode:"text"}),
  }).submit(ctx,{conversationId:conversation.id,sourceMessageId:message.id,executionEngine:"codex"});
  const tasks=createPersistentTaskService(db);
  const {lease}=(await tasks.claimTask({taskId:id,workerId:"first"}))!;
  const ref={executionTaskId:id,attempt:lease.attempt,fenceToken:lease.fenceToken};
  const external=createExternalChatTurnService(db,{budget:{maxCalls:48,maxTokens:1000000,deadlineMs:600000}});
  const {callId}=await external.reserve(ref,{});
  const threadId=nextId("thread"),turnId=nextId("turn");
  const start={callId,sessionId:threadId,protocolKind:"codex-app-server",protocolVersion:1};
  const native=createExecutionCodexCallService(db);
  await external.prepareThread(ref,start);
  await external.start(ref,start);
  await external.recordProviderTurn(ref,{callId,providerTurnId:turnId});
  await native.invoke(ref,"bindCodexCall",{callId,threadId,turnId});
  await external.settle(ref,{callId,status:"unknown"});
  await createExecutionWorkerOutcomeService(db).recordFailure(ref,{outcome:"unknown_result",errorCode});
  const calls=()=>db.select().from(executionCalls).where(eq(executionCalls.executionTaskId,id));
  return {id,ctx,calls};
}

it.each(Object.keys(CODEX_TURN_STOP_MESSAGES))("启动和指定任务自动核对都不重排已确认停止的回合 %s", async errorCode=>{
  const {id,ctx,calls}=await original(errorCode);
  const before=await calls();
  expect(before).toMatchObject([{kind:"external_agent",status:"unknown",startedAttempt:1}]);
  for(const scan of [{},{taskId:id}]){
    const tasks=createPersistentTaskService(db);
    await tasks.recoverExpiredLeases({...scan,includeSafeUnknownResults:true});
    expect(await tasks.get(ctx,id)).toMatchObject({runtimeStatus:"unknown_result",errorCode,attempt:1});
    expect(await tasks.claimTask({taskId:id,workerId:"auto"})).toBeNull();
    expect(await calls()).toEqual(before);
  }
  const tasks=createPersistentTaskService(db);
  await tasks.command(ctx,{taskIds:[id],command:"resume",idempotencyKey:nextId("explicit")});
  expect(await tasks.get(ctx,id)).toMatchObject({status:"queued"});
  expect(await calls()).toEqual(before);
  await tasks.command(ctx,{taskIds:[id],command:"cancel",idempotencyKey:nextId("cancel")});
  expect(await tasks.get(ctx,id)).toMatchObject({status:"cancelled"});
});
it("没有确认拒绝时原生调用仍可按原回合进行只读对账",async()=>{
  const {id,ctx,calls}=await original("CODEX_TURN_RESULT_UNKNOWN");
  const before=await calls();
  const tasks=createPersistentTaskService(db);
  await tasks.recoverExpiredLeases({includeSafeUnknownResults:true,taskId:id});
  expect(await tasks.get(ctx,id)).toMatchObject({status:"queued"});
  expect(await calls()).toEqual(before);
});
