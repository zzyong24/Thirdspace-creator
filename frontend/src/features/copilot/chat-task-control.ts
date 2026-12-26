import {ENDPOINTS} from "@creatoros/contract";

/** 一次聊天请求绑定一个持久任务；短暂断线与用户明确停止使用不同控制路径。 */
export function createChatTaskControl(){
 type Turn={response:Promise<Response>;headers:Headers;taskId?:string;cancelKey:string;controller:AbortController;headersReady:boolean;stopping?:boolean};
 type OriginalTask={executionTaskId:string;conversationId:string;sourceMessageId:string};
 let active:Turn|undefined;
 let currentTaskId:string|undefined;
 let originalTask:OriginalTask|undefined;
 // 仅用于按业务任务读取状态。观察协议仍只接受原会话、源消息和执行任务三项。
 let originalBusinessTaskId:string|undefined;
 let clientSourceId:string|undefined;
 let observationReleased=false;
 let stopOutcome:"waiting_stopped"|"cancel_requested"|undefined;
 return {
  get executionTaskId(){return active?.taskId??(observationReleased?undefined:currentTaskId);},
  get originalTask(){return originalTask?{...originalTask}:null;},
  get originalBusinessTaskId(){return originalBusinessTaskId??null;},
  get observingHistory(){return Boolean(originalTask && !active && !observationReleased);},
  observeHistory(receipt:OriginalTask){
   if(active || originalTask || currentTaskId || stopOutcome) return false;
   if(![receipt.conversationId,receipt.sourceMessageId,receipt.executionTaskId].every(
    id=>typeof id==="string" && id.trim() && id.length<=160,
   ))return false;
   originalTask={...receipt};
   observationReleased=false;
   return true;
  },
  get stopOutcome(){return stopOutcome;},
  get waitingForHeaders(){return !!active&&!active.headersReady;},
  get turnKey(){return active?.cancelKey;},
  release(){active?.controller.abort();active=undefined;currentTaskId=undefined;originalTask=undefined;originalBusinessTaskId=undefined;clientSourceId=undefined;observationReleased=true;stopOutcome=undefined;},
  async fetch(input:RequestInfo,init?:RequestInit){
   // 新用户消息开启新的执行轮，不能把上一轮任务回执错绑到本轮；regenerate 属于同轮重连，
   // 即使本次 HTTP 失败也保留之前已收到的真实任务 id。
   let wire:Record<string,unknown>|undefined;
   if(typeof init?.body==="string"){try{wire=JSON.parse(init.body);}catch{/* 普通非法请求仍由服务端拒绝。 */}}
   const trigger=wire?.trigger;
   const messages:unknown[]=Array.isArray(wire?.messages)?wire.messages:[];
   const source=messages.findLast((message):message is {role:"user";id?:unknown}=>
    typeof message==="object" && message!==null && "role" in message && message.role==="user");
   if(trigger==="submit-message"){currentTaskId=undefined;originalTask=undefined;originalBusinessTaskId=undefined;clientSourceId=typeof source?.id==="string"?source.id:undefined;}
   if(trigger==="regenerate-message"&&(active?.stopping||observationReleased))throw new DOMException("已停止原轮观察","AbortError");
   if(trigger==="regenerate-message"&&originalTask){
    if(!wire||wire.conversationId!==originalTask.conversationId||!source||typeof source.id!=="string"||!source.id||![clientSourceId,originalTask.sourceMessageId].includes(source.id))throw new Error("CHAT_RESULT_UNCONFIRMED: 原轮回执不匹配");
    const {recoveryIntent,...body}=wire;
    // 刷新后首次重连不发送原消息、附件、工具或新的生成参数，只发服务端能核对的三项身份。
    if(!active && recoveryIntent==="resume")throw new Error("CHAT_RESULT_UNCONFIRMED: 自动观察无权继续执行");
    init={...init,body:JSON.stringify({...(active?body:{}),originalTask:{...originalTask,intent:recoveryIntent==="resume"?"resume":"observe"}})};
   }else if(trigger==="regenerate-message"||wire?.recoveryIntent==="resume")throw new Error("CHAT_RESULT_UNCONFIRMED: 缺少原轮完整回执，请核对历史记录或任务中心；原请求未重复提交。");
   const controller=new AbortController();
   const signal=init?.signal?AbortSignal.any([init.signal,controller.signal]):controller.signal;
   const turn:Turn={response:Promise.resolve().then(()=>fetch(input,{...init,signal})),headers:new Headers(init?.headers),cancelKey:crypto.randomUUID(),controller,headersReady:false};
   active=turn;observationReleased=false;stopOutcome=undefined;
   const response=await turn.response;
   if(active!==turn||controller.signal.aborted)throw new DOMException("原请求观察已结束，提交结果请核对原任务","AbortError");
   turn.headersReady=true;
   turn.taskId=response.headers.get("x-execution-task-id")??undefined;
   if(active===turn&&turn.taskId){
    currentTaskId=turn.taskId;
    const conversationId=response.headers.get("x-conversation-id"),sourceMessageId=response.headers.get("x-source-message-id");
    if(conversationId&&sourceMessageId){
     originalTask={executionTaskId:turn.taskId,conversationId,sourceMessageId};
     originalBusinessTaskId=response.headers.get("x-ai-task-id")||undefined;
    }
   }
   return response;
  },
  currentTaskId(){return currentTaskId??null;},
  async cancel(){
   const turn=active;if(!turn)return false;
   turn.stopping=true;
   // 无回执时只停止本轮HTTP观察；服务端提交结果未知，不能猜任务ID或发重复取消。
   if(!turn.headersReady){
    active=undefined;observationReleased=true;stopOutcome="waiting_stopped";turn.controller.abort();return true;
   }
   const response=await turn.response;
   const taskId=turn.taskId??response.headers.get("x-execution-task-id")??currentTaskId;
   if(!taskId){if(!response.ok)return false;throw new Error("CHAT_TASK_RECEIPT_MISSING");}
   const endpoint=ENDPOINTS.commandExecutionTasks;
   const body=endpoint.body!.parse({taskIds:[taskId],command:"cancel",idempotencyKey:`chat-stop:${turn.cancelKey}`});
   const headers=new Headers(turn.headers);headers.set("content-type","application/json");
   const result=await fetch("/api/v1/dispatch",{method:"POST",headers,credentials:"same-origin",body:JSON.stringify({id:endpoint.id,input:{body}})});
   if(!result.ok){turn.stopping=false;throw new Error("CHAT_STOP_NOT_CONFIRMED");}
   // 只放弃明确停止的本轮观察归属，不把 accepted/cancel_requested 写成服务端终态。
   if(active!==turn)return false;
   turn.controller.abort();active=undefined;observationReleased=true;stopOutcome="cancel_requested";
   return true;
  },
 };
}
