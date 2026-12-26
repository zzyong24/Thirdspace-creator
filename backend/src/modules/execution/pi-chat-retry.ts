import type {executionCalls,executionTasks} from "@creatoros/backend";
import {CHAT_MODEL_RETRY_PAUSED,CHAT_MODEL_RETRY_PAUSED_MESSAGE} from "@creatoros/contract/provider-error-detail";
import {chatFallbackParent,isChatModelOperation} from "./execution-chat-fallback.service";

type Task=Pick<typeof executionTasks.$inferSelect,
  "id"|"kind"|"ownerType"|"ownerId"|"userId"|"accountId"|"groupId"|"payload"|"attempt">;
type Call=Pick<typeof executionCalls.$inferSelect,
  "id"|"executionTaskId"|"sequence"|"kind"|"operationKey"|"parentCallId"|"startedAttempt"|"status"|"rejectionCode"|"providerJob">;
const failureLimit=3;

export function mayNeedPiRetryCheck(task:Task){
  if(task.kind!=="ai_task" || task.ownerType!=="ai_task" || task.attempt<failureLimit)return false;
  const input=(task.payload as {modelInput?:Record<string,unknown>}|null)?.modelInput;
  return input?.kind==="chat.run" && input.executionEngine==="pi";
}

function failedRound(call:Call,attempt:number){
  if(call.kind!=="model" || call.parentCallId!==null || call.providerJob!==null ||
    call.startedAttempt===null || call.startedAttempt<1 || call.startedAttempt>attempt)return null;
  return call.status==="superseded" || (call.status==="rejected" && call.rejectionCode==="CHAT_MODEL_RETRYABLE_REJECTION")
    ? call.startedAttempt : null;
}

/** 仅收紧已经获准的自动重试。调用方持有原任务锁，先核对副作用、预算和冷却时间。 */
export function piChatRetryPause(task:Task,calls:readonly Call[]){
  if(!mayNeedPiRetryCheck(task) || calls.length<failureLimit)return null;
  // 只读冻结身份，避免为了计数重新解析含图片的整段聊天输入。
  const payload=task.payload as {aiTaskId?:unknown;modelInput?:Record<string,unknown>}|null;
  const input=payload?.modelInput;
  if(payload?.aiTaskId!==task.ownerId || !input ||
    input.userId!==task.userId || input.accountId!==task.accountId || (input.groupId??null)!==task.groupId ||
    typeof input.operationKey!=="string" || !input.operationKey)return null;

  let tail:Call|undefined;
  for(const call of calls){
    if(call.executionTaskId!==task.id || call.status==="unknown" || call.status==="started")return null;
    if(!tail || call.sequence>tail.sequence)tail=call;
  }
  if(!tail || failedRound(tail,task.attempt)===null)return null;
  const root=input.operationKey;
  const key=chatFallbackParent(root,tail.operationKey)??tail.operationKey;
  if(!isChatModelOperation(root,key))return null;

  // SEMANTIC_BOUNDARY_ALLOW: 同一逻辑模型键按实际启动的租约轮次去重，主备同轮失败只计一次。
  const fallbackKey=`${key}/fallback/model/1`;
  const rounds=new Set<number>();
  for(const call of calls){
    if(call.operationKey!==key && call.operationKey!==fallbackKey)continue;
    const round=failedRound(call,task.attempt);
    if(round===null)continue;
    rounds.add(round);
    if(rounds.size>=failureLimit)return {
      status:"waiting_user",lastErrorCode:CHAT_MODEL_RETRY_PAUSED,
      lastErrorMessage:CHAT_MODEL_RETRY_PAUSED_MESSAGE,retryOfCallId:tail.id,
    } as const;
  }
  return null;
}
