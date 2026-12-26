import {CHAT_MODEL_RETRY_PAUSED,CODEX_TURN_STOP_MESSAGES,isCodexTurnStopCode} from '@creatoros/contract/provider-error-detail';
import {chatExecutionHint,humanizeAiError} from '@/lib/ai-error-humanize';
import type {RequestContext} from '@creatoros/contract';
import type {ChatRuntime} from './persistence-client';

// 任务报错不会经过 dispatch。只记录已知状态和协议码，不写任务内容、异常或凭据。
const diagnosticCodes = new Set([
 'CODEX_WORKSPACE_UNSAFE','CODEX_SESSION_PRECHECK_REJECTED','CODEX_LOGIN_REQUIRED','CODEX_RUNTIME_UNAVAILABLE',
 'MODEL_AUTHORITY_CHANGED','MODEL_ROUTE_IDENTITY_CHANGED','MODEL_CREDENTIAL_UNAVAILABLE',
 'AI_CREDIT_EXHAUSTED','CHANNEL_MODEL_PAYMENT_REQUIRED','MODEL_REQUEST_BUILD_FAILED',
 ...Object.keys(CODEX_TURN_STOP_MESSAGES),'STRUCTURED_OUTPUT_INVALID',CHAT_MODEL_RETRY_PAUSED,
 'MODEL_RESULT_UNKNOWN','RETRY_BUDGET_EXHAUSTED','GENERATION_RECOVERY_EXHAUSTED',
 'CHAT_WORKER_INPUT_UNAVAILABLE','MODEL_WORKER_RUN_INTERRUPTED','EXECUTION_DEADLINE',
 'CODEX_HOST_FAILED','CODEX_TURN_RESULT_UNKNOWN','CODEX_PRECHECK_RESULT_UNKNOWN',
 'auth_401','auth_403','http_400','http_402','http_404','http_422','http_429',
]);
function reportChatIssue(status:'waiting_user'|'failed'|'paused'|'blocked'|'unknown_result'|'stream_interrupted',code?:string|null){
 console.warn('[chat-execution]',JSON.stringify({status,errorCode:code&&diagnosticCodes.has(code)?code:'other'}));
}

/** 将既有持久事件传给 useChat；HTTP 只拥有订阅，不拥有持久任务。 */
export function chatExecutionResponse(runtime:ChatRuntime['durable'],ctx:RequestContext,
 input:{executionTaskId:string;sourceMessageId:string;conversationId:string},requestSignal:AbortSignal){
 const subscription=new AbortController(),encoder=new TextEncoder();
 let ended=false,controller:ReadableStreamDefaultController<Uint8Array>;
 async function* chunks(){
  const pendingApprovals=new Set<string>();
  try{
   if(subscription.signal.aborted)return;
   yield {type:'start',messageId:`chat:${input.sourceMessageId}`};
   // 迭代器只在 pull 中推进；暂停读取时最多持有当前有限事件页。
   for await(const page of runtime.subscribe(ctx,input.executionTaskId,subscription.signal)){
    for(const event of page.events){
     if(subscription.signal.aborted)return;
     // 同一轮可以先审批工具，再等待用户继续模型。审批请求与回执可能分属不同页。
     const chunk=event.chunk as {type?:string;approvalId?:string};
     if(chunk.approvalId){
      if(chunk.type==='tool-approval-request')pendingApprovals.add(chunk.approvalId);
      if(chunk.type==='tool-approval-response')pendingApprovals.delete(chunk.approvalId);
     }
     yield event.chunk;
    }
    if(page.hasMore)continue;
    // SDK 原有 metadata 通道传递持久状态；错误文案不能表达资源的释放归属。
    yield {type:'message-metadata',messageMetadata:{execution:{executionTaskId:input.executionTaskId,status:page.status}}};
    const status=page.status;
    if(status==='waiting_user' && pendingApprovals.size)break;
    if(status==='paused'||status==='blocked'){
     reportChatIssue(status);
     yield {type:'error',errorText:'本次对话已停止，已完成内容已保留。'};
     break;
    }
    if(status==='waiting_user'||status==='failed'||status==='unknown_result'){
     const task=await runtime.get(ctx,input.executionTaskId);
     if(subscription.signal.aborted)return;
     if(status==="waiting_user" && task.errorCode===CHAT_MODEL_RETRY_PAUSED && Number.isSafeInteger(task.attempt)){
      yield {type:'message-metadata',messageMetadata:{execution:{
       executionTaskId:input.executionTaskId,status,attempt:task.attempt,
      }}};
     }
     reportChatIssue(status,task?.errorCode);
     if(status==='unknown_result'){
      const errorText=task?.errorCode==='MODEL_RESULT_UNKNOWN'?'CHAT_MODEL_RESPONSE_INTERRUPTED'
       :isCodexTurnStopCode(task?.errorCode)?task.errorCode:'CHAT_RESULT_UNCONFIRMED';
      yield {type:'error',errorText};
     }else{
      const hint=chatExecutionHint(task?.errorCode??'') ??
       humanizeAiError(new Error([task?.errorCode,task?.errorMessage].filter(Boolean).join(': ')));
      const fallback=status==='waiting_user'
       ? '本次执行需要你处理权限、登录或模型配置，处理后再继续。'
       : '本次执行未完成，请检查模型配置后重试。';
      yield {type:'error',errorText:hint?.message??fallback};
     }
     break;
    }
    if(page.status==='cancelled')yield {type:'abort'};
   }
   if(!subscription.signal.aborted)yield '[DONE]';
  }catch{
   if(!subscription.signal.aborted){
    reportChatIssue('stream_interrupted');
    yield {type:'error',errorText:'聊天事件连接中断，已完成内容仍保存在原任务中。'};
   }
  }finally{subscription.abort();}
 }
 const iterator=chunks();
 const finish=(close:boolean)=>{
  if(ended)return;
  ended=true;requestSignal.removeEventListener('abort',detach);subscription.abort();
  // 已发出的读取可能尚未返回；先结束连接，退出迭代器在其原读取返回后完成。
  void iterator.return(undefined).catch(()=>{});
  if(close)controller.close();
 };
 const detach=()=>finish(true);
 const body=new ReadableStream<Uint8Array>({
  start(c){controller=c;requestSignal.addEventListener('abort',detach,{once:true});if(requestSignal.aborted)detach();},
  async pull(c){
   const next=await iterator.next();
   if(ended)return;
   if(next.done){finish(true);return;}
   c.enqueue(encoder.encode(next.value==='[DONE]'?'data: [DONE]\n\n':`data: ${JSON.stringify(next.value)}\n\n`));
  },
  cancel(){finish(false);},
 },{highWaterMark:0});
 return new Response(body,{headers:{'content-type':'text/event-stream','cache-control':'no-cache','x-vercel-ai-ui-message-stream':'v1','x-conversation-id':input.conversationId,'x-execution-task-id':input.executionTaskId}});
}
