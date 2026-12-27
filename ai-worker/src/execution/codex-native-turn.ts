import {z} from 'zod';
import {CodexHostError,type CodexRpcSession,type CodexDynamicTool,codexThreadParameters,codexTurnParameters,verifyCodexThreadMcp} from './codex-app-server';
const record=(value:unknown):Record<string,unknown>=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{};
const toolCall=z.object({threadId:z.string(),turnId:z.string(),callId:z.string().min(1).max(256),tool:z.string(),namespace:z.string().nullable().optional(),arguments:z.json()});
export interface NativeTurnResult{sessionId:string;providerTurnId:string;text:string;images?:Array<{id:string;base64:string}>;model?:string;modelProvider?:string;usage:{inputTokens:number|null;outputTokens:number|null;totalTokens:number|null;cachedReadTokens:number|null;thoughtTokens:number|null}|null}
function completedResult(threadId:string,turn:Record<string,unknown>,usage:NativeTurnResult['usage']):NativeTurnResult{
 if(turn.status!=='completed'||typeof turn.id!=='string'||!Array.isArray(turn.items)||(turn.itemsView!==undefined&&turn.itemsView!=='full'))throw new CodexHostError('CODEX_TURN_RESULT_UNKNOWN');
 // 同编号冲突已在合并时校验。只有旧协议省略 phase 或明确为 null 的消息可以兜底。
 const final:string[]=[],legacy:string[]=[];
 const images:NonNullable<NativeTurnResult['images']>=[];
 for(const raw of turn.items){
  const item=record(raw);
  if(item.type==='agentMessage'&&typeof item.text==='string'){
   if(item.phase==='final_answer')final.push(item.text);
   else if(item.phase===undefined||item.phase===null)legacy.push(item.text);
  }else if(item.type==='imageGeneration'&&item.status==='completed'&&typeof item.result==='string'&&typeof item.id==='string'){
   images.push({id:item.id,base64:item.result});
  }
 }
 // 明确终答即使为空也不回退到旧消息。先计入分段换行再拼接，保留正文原有缩进。
 const parts=final.length?final:legacy;
 const length=parts.reduce((size,part)=>size+part.length,0)+Math.max(0,parts.length-1)*2;
 if(length>2_000_000)throw new CodexHostError('CODEX_TURN_RESULT_UNKNOWN');
 const text=parts.some(part=>part.trim())?parts.join('\n\n'):'';
 if(!text&&!images.length)throw new CodexHostError('CODEX_TURN_RESULT_UNKNOWN');
 return {sessionId:threadId,providerTurnId:turn.id,text,usage,...(images.length?{images}:{})};
}
function mergeCompletedItems(items:Record<string,unknown>[],observed:Iterable<Record<string,unknown>>):Record<string,unknown>[] {
 const merged:Record<string,unknown>[]=[],byId=new Map<string,Record<string,unknown>>();
 for(const item of [...items,...observed]){
  if(typeof item.id!=='string'){merged.push(item);continue;}
  const previous=byId.get(item.id);
  if(previous){
   if(previous.type!==item.type||(item.type==='agentMessage'&&((previous.phase??null)!==(item.phase??null)||previous.text!==item.text))||(item.type==='imageGeneration'&&(previous.status!==item.status||previous.result!==item.result)))throw new CodexHostError('CODEX_TURN_RESULT_UNKNOWN');
  }else{byId.set(item.id,item);merged.push(item);}
 }
 return merged;
}
// 只信已绑定回合的最终结构化状态。临时事件和供应商错误原文不能决定停止提示。
// 即使是明确拒绝，先前的工具调用也可能已生效，保持 unknown_result，不另起一轮。
function rejectFailedTurn(turn:Record<string,unknown>):void{
 if(turn.status!=='failed')return;
 const info=record(record(turn.error).codexErrorInfo);
 const status=record(info.httpConnectionFailed).httpStatusCode;
 if(status===401)throw new CodexHostError('CODEX_MODEL_AUTH_REQUIRED');
 if(status===403)throw new CodexHostError('CODEX_MODEL_ACCESS_DENIED');
 // 0.159.3 在耗尽自身尝试后也可能通过 responseTooManyFailedAttempts 上报。
 if(status===429||record(info.responseTooManyFailedAttempts).httpStatusCode===429)throw new CodexHostError('CODEX_MODEL_RATE_LIMITED');
}
/** 恢复只对账同一真实回合，不发送提示词、不重放工具。 */
async function readCompletedTurn(rpc:CodexRpcSession,threadId:string,providerTurnId:string|undefined,signal?:AbortSignal,mode:'supplement'|'recover'='supplement'):Promise<Record<string,unknown>>{
 signal?.throwIfAborted();
 if(!providerTurnId)throw new CodexHostError('CODEX_TURN_RESULT_UNKNOWN');
 const response=record(await rpc.request('thread/read',{threadId,includeTurns:true}));signal?.throwIfAborted();
 const thread=record(response.thread);
 if(thread.id!==threadId||!Array.isArray(thread.turns))throw new CodexHostError('CODEX_TURN_RESULT_UNKNOWN');
 const matches=thread.turns.map(record).filter(item=>item.id===providerTurnId);
 const turn=matches[0];
 if(!turn||matches.length!==1)throw new CodexHostError('CODEX_TURN_RESULT_UNKNOWN');
 // 已收到 completed 才补读正文。补读又称 failed 说明相互矛盾，不能改称已确认拒绝。
 if(mode==='recover')rejectFailedTurn(turn);
 if(turn.status!=='completed'||!Array.isArray(turn.items)||(turn.itemsView!==undefined&&turn.itemsView!=='full'))throw new CodexHostError('CODEX_TURN_RESULT_UNKNOWN');
 return {...turn,items:mergeCompletedItems(turn.items.map(record),[])};
}
export async function recoverCodexNativeTurn(rpc:CodexRpcSession,threadId:string,providerTurnId?:string,signal?:AbortSignal):Promise<NativeTurnResult>{
 return completedResult(threadId,await readCompletedTurn(rpc,threadId,providerTurnId,signal,'recover'),null);
}
export async function runCodexNativeTurn(options:{rpc:CodexRpcSession;mcpNames:string[];cwd:string;prompt:string;signal:AbortSignal;tools:CodexDynamicTool[];
 outputSchema?:Record<string,unknown>;strictOutput?:{schema:Record<string,unknown>;prompt:string};images?:Array<{url:string}>;model?:string;
 onThread:(id:string)=>Promise<void>;onAdmission:(id:string)=>Promise<void>;onTurn:(id:string)=>Promise<void>;
 onUsage?:(usage:NonNullable<NativeTurnResult['usage']>)=>void|boolean|Promise<void|boolean>;
 toolRetriesExhausted?:()=>boolean;
 onTool:(callId:string,name:string,input:unknown)=>Promise<{text:string;success:boolean}>;onText?:(text:string)=>void|Promise<void>;
}):Promise<NativeTurnResult>{
 const {rpc,signal}=options;let threadId='',turnId='',actualModel:string|undefined,modelProvider:string|undefined;const completedItems=new Map<string,Record<string,unknown>>();let terminal=false,completionSeen=false;let usage:NativeTurnResult['usage']=null;
 let resolve!:(result:NativeTurnResult)=>void,reject!:(error:Error)=>void,acknowledged=false,acknowledgement:Promise<void>|undefined;
 const completion=new Promise<NativeTurnResult>((yes,no)=>{resolve=yes;reject=no;});
 // 预备失败可能在等待完成前发生；保留 rejection，避免未处理Promise告警。
 void completion.catch(()=>{});
 const knownTools=new Set(options.tools.map(tool=>tool.name));
 rpc.onFailure=error=>{terminal=true;reject(error);};
 rpc.onAbort=async()=>{terminal=true;
  try{if(threadId&&turnId)await rpc.request('turn/interrupt',{threadId,turnId},1000);}finally{reject(new CodexHostError('CODEX_TURN_CANCELLED'));}
 };
 const bindTurn=async(id:unknown)=>{
  if(typeof id!=='string'||!id||(turnId&&turnId!==id))throw new CodexHostError('CODEX_TURN_ID_MISMATCH');
  turnId=id;acknowledgement??=options.onTurn(id);await acknowledgement;acknowledged=true;
 };
 rpc.onRequest=async(method,raw)=>{
  if(method!=='item/tool/call')throw new CodexHostError('CODEX_INTERACTION_UNSUPPORTED');
  const params=toolCall.parse(raw);
  if(terminal||params.threadId!==threadId||params.turnId!==turnId||!acknowledged||!knownTools.has(params.tool)||params.namespace)throw new CodexHostError('CODEX_TOOL_SCOPE_MISMATCH');
  signal.throwIfAborted();
  if(options.toolRetriesExhausted?.()){
   // 已经给过模型收口机会。再次索取工具时只打断原回合，未确认结果继续走原账本对账。
   terminal=true;
   await rpc.request('turn/interrupt',{threadId,turnId},1000).catch(()=>{});
   const error=new CodexHostError('CODEX_TOOL_SCHEMA_EXHAUSTED');
   reject(error);throw error;
  }
  const result=await options.onTool(params.callId,params.tool,params.arguments);
  signal.throwIfAborted();return {contentItems:[{type:'inputText',text:result.text}],success:result.success};
 };
 rpc.onNotification=async(method,raw)=>{
  const params=record(raw);if(params.threadId!==threadId||terminal)return;
  if(method==='model/rerouted'&&params.turnId===turnId&&typeof params.toModel==='string'){actualModel=params.toModel;return;}
  if(method==='item/completed'&&params.turnId===turnId){const item=record(params.item);if(typeof item.id==='string'&&item.id&&((item.type==='agentMessage'&&typeof item.text==='string')||item.type==='imageGeneration')){
    try{
     const previous=completedItems.get(item.id);
     if(previous)mergeCompletedItems([previous],[item]);
     completedItems.set(item.id,item);
    }catch(error){terminal=true;reject(error as Error);}
   }}
  if(method==='turn/started'){await bindTurn(record(params.turn).id);return;}
  if(method==='item/agentMessage/delta'&&params.turnId===turnId&&typeof params.delta==='string'){signal.throwIfAborted();await options.onText?.(params.delta);return;}
  if(method==='thread/tokenUsage/updated'&&params.turnId===turnId){
   const last=record(record(params.tokenUsage).total),count=(key:string)=>typeof last[key]==='number'&&Number.isSafeInteger(last[key])&&(last[key] as number)>=0?last[key] as number:null;
   const nextUsage={inputTokens:count('inputTokens'),outputTokens:count('outputTokens'),totalTokens:count('totalTokens'),cachedReadTokens:count('cachedInputTokens'),thoughtTokens:count('reasoningOutputTokens')};
   if(usage&&JSON.stringify(usage)===JSON.stringify(nextUsage))return;usage=nextUsage;
   if(await options.onUsage?.(usage)===true){
    terminal=true;
    // 已观测费用由原账本保留，只打断真实thread/turn；不生成替代调用。
    await rpc.request('turn/interrupt',{threadId,turnId},1000).catch(()=>{});
    reject(new CodexHostError('CODEX_TOKEN_BUDGET_EXHAUSTED'));
   }
  }
  if(method==='turn/completed'){
   const turn=record(params.turn);if(turn.id!==turnId||completionSeen)return;completionSeen=true;
   try{
    signal.throwIfAborted();
    rejectFailedTurn(turn);
    if(turn.status!=='completed'||!Array.isArray(turn.items))throw new CodexHostError('CODEX_TURN_RESULT_UNKNOWN');
    let result:NativeTurnResult;
    if(turn.itemsView===undefined||turn.itemsView==='full'){
     result=completedResult(threadId,{...turn,items:mergeCompletedItems(turn.items.map(record),completedItems.values())},usage);
    }else if(turn.itemsView==='notLoaded'||turn.itemsView==='summary'){
     const items=[...completedItems.values()];
     if(items.some(item=>item.type==='agentMessage'&&item.phase==='final_answer'&&typeof item.text==='string'&&item.text.trim())||items.some(item=>item.type==='imageGeneration'&&item.status==='completed'&&typeof item.result==='string')){
      result=completedResult(threadId,{...turn,itemsView:'full',items},usage);
     }else{
      signal.throwIfAborted();const recovered=await readCompletedTurn(rpc,threadId,turnId,signal);
      if(terminal)throw new CodexHostError('CODEX_TURN_CANCELLED');
      result=completedResult(threadId,{...recovered,items:mergeCompletedItems((recovered.items as Record<string,unknown>[]),completedItems.values())},usage);
     }
    }else throw new CodexHostError('CODEX_TURN_RESULT_UNKNOWN');
    signal.throwIfAborted();terminal=true;
    resolve({...result,...(actualModel?{model:actualModel}:{}),...(modelProvider?{modelProvider}:{})});
   }catch(error){terminal=true;reject(error as Error);}
  }
 };
 try{
  signal.throwIfAborted();const response=record(await rpc.request('thread/start',{...codexThreadParameters(options.cwd,options.tools),...(options.model?{model:options.model}:{})}));
  const id=record(response.thread).id;if(typeof id!=='string'||!id)throw new CodexHostError('CODEX_THREAD_ID_MISSING');threadId=id;
  actualModel=typeof response.model==='string'?response.model:undefined;modelProvider=typeof response.modelProvider==='string'?response.modelProvider:undefined;
  await options.onThread(threadId);await verifyCodexThreadMcp(rpc,threadId,options.mcpNames);
  signal.throwIfAborted();await options.onAdmission(threadId);signal.throwIfAborted();
  // 以本次 thread/start 的真实路由为准，未知兼容端点不做计费试探。
  const strict=!options.outputSchema && modelProvider==='openai' && actualModel==='gpt-5.4'?options.strictOutput:undefined;
  const prompt=strict?.prompt??options.prompt,outputSchema=strict?.schema??options.outputSchema;
  const started=record(await rpc.request('turn/start',{...codexTurnParameters(threadId,prompt),input:[{type:'text',text:prompt},...(options.images??[]).map(image=>({type:'image',url:image.url}))],...(outputSchema?{outputSchema}:{})}));
  await bindTurn(record(started.turn).id);
  return await completion;
 }finally{rpc.onFailure=undefined;rpc.onNotification=undefined;rpc.onRequest=undefined;rpc.onAbort=undefined;}
}
