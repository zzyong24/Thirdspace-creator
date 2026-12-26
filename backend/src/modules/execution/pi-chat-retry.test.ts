import {describe,expect,it} from "vitest";
import {CHAT_MODEL_RETRY_PAUSED,CHAT_MODEL_RETRY_PAUSED_MESSAGE} from "@creatoros/contract/provider-error-detail";
import {piChatRetryPause} from "./pi-chat-retry";

const input={kind:"chat.run",executionEngine:"pi",operationKey:"chat:source",userId:"u",accountId:"a",groupId:"g"};
const task={id:"task",kind:"ai_task",ownerType:"ai_task",ownerId:"owner",attempt:8,
  userId:"u",accountId:"a",groupId:"g",payload:{aiTaskId:"owner",modelInput:input}};
const key=`${input.operationKey}/model/1`;
const call=(sequence:number,startedAttempt:number|null=sequence)=>({
  id:`call-${sequence}`,sequence,executionTaskId:task.id,kind:"model",operationKey:key,parentCallId:null,
  startedAttempt,status:"superseded",rejectionCode:null,providerJob:null,
});
const pause=(n:number)=>({status:"waiting_user",lastErrorCode:CHAT_MODEL_RETRY_PAUSED,
  lastErrorMessage:CHAT_MODEL_RETRY_PAUSED_MESSAGE,retryOfCallId:`call-${n}`});

describe("Pi 聊天同一步的持久失败计数",()=>{
  it("忽略空领和重放，按实际启动轮次计数，顺序不依赖调用方的查询方向",()=>{
    expect(piChatRetryPause(task,[call(1,1),call(2,1),call(3,7)])).toBeNull();
    const calls=Object.freeze([call(3,8),call(1,1),call(2,7)]);
    expect(piChatRetryPause(task,calls)).toEqual(pause(3));
  });

  it("同一轮主备合计一次，后续仅备用模型的失败继续累计",()=>{
    const main={...call(1),status:"rejected",rejectionCode:"CHAT_MODEL_RETRYABLE_REJECTION"};
    const fallback=(n:number)=>({...call(n,n-1),operationKey:`${key}/fallback/model/1`});
    expect(piChatRetryPause(task,[main,fallback(2),fallback(3)])).toBeNull();
    expect(piChatRetryPause(task,[main,fallback(2),fallback(3),fallback(4)])).toEqual(pause(4));
    expect(piChatRetryPause(task,[main,fallback(2),fallback(3),fallback(4),fallback(5)])).toEqual(pause(5));
  });

  it.each([
    {kind:"tool"},{parentCallId:"tool"},{startedAttempt:null},{startedAttempt:0},{startedAttempt:9},
    {status:"rejected"},{status:"rejected",rejectionCode:"STRUCTURED_PROTOCOL_UNSUPPORTED"},
    {operationKey:"other/model/1"},{operationKey:`${key}/fallback/model/2`},{operationKey:`${key}0`},
    {providerJob:{jobId:"external"}},{executionTaskId:"other"},
  ])("不把 %j 计为同一步的失败轮次",change=>{
    expect(piChatRetryPause(task,[call(1),{...call(2),...change},call(3)])).toBeNull();
  });

  it.each(["settled","reserved","unknown","started"])("物理尾已是 %s，不能重新挂到旧失败",status=>{
    expect(piChatRetryPause(task,[call(1),call(2),call(3),{...call(4),status}])).toBeNull();
  });

  it("未对账工具不能被三次模型失败改成等待继续",()=>{
    const pending={...call(1),kind:"tool",operationKey:"tool",status:"unknown"};
    expect(piChatRetryPause(task,[pending,call(2),call(3),call(4)])).toBeNull();
  });

  it.each([{kind:"model.generate"},{executionEngine:"codex"},{executionEngine:undefined},
    {userId:"other"},{accountId:"other"},{groupId:"other"},{operationKey:"other"}])("排除非 Pi 和归属不符的请求 %j",change=>{
    const payload={...task.payload,modelInput:{...input,...change}};
    expect(piChatRetryPause({...task,payload},[call(1),call(2),call(3)])).toBeNull();
  });
});
