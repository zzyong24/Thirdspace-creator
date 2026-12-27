import {appendExternalChatAction} from "./external-chat-prompt";
import {recoverExternalChatChildren} from './external-chat-recovery';
import {createHash} from 'node:crypto';
import {lstat,mkdir,mkdtemp,realpath,rmdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {isAbsolute,join,relative,sep} from 'node:path';
import {z} from 'zod';
import {isCanonicalBase64} from '@creatoros/contract/agent-workbench';
import {createSchemaFailureBudget,chatWorkerInputSchema,executionModelSpecSchema,agenticToolOutcomeSchema,workerStartReceiptSchema,chatToolProviderName,externalChatTurnStateSchema,externalChatReceiptSchema,externalTaskToolListSchema,externalTaskToolResultSchema,type WorkerPort} from '@creatoros/contract/execution-worker';
import {createControlledCodexSession,CodexHostError} from './codex-app-server';
import {runCodexNativeTurn,recoverCodexNativeTurn} from './codex-native-turn';
import {runChatTextNodeInWorker} from './chat-text-node-worker';
import {runChatGenerationInWorker} from './chat-generation-worker';
import {modelFor} from '../runtime/provider-factory';
import {createExternalChatToolConsumer} from './external-chat-tools';
import {saveNativeChatImages} from './external-chat-native-images';
import {GenerationFailure} from './generation-error';
type ChatInput=z.infer<typeof chatWorkerInputSchema>;
type Call=(port:WorkerPort,data:unknown,signal?:AbortSignal)=>Promise<unknown>;
/** 私有空cwd避免项目文件自动进入上下文；不把目录本身当权限边界。 */
export async function externalAgentWorkingDirectory(input:Pick<ChatInput,'userId'|'accountId'|'sourceMessageId'>){
 // Windows 的 mode 不表达 NTFS 访问控制。只在当前用户本地应用目录内
 // 原子创建新目录，继承该用户的 ACL，不接受公共 TEMP 或复用已有任务文件。
 if(process.platform==='win32'){
  const {USERPROFILE:profile,LOCALAPPDATA:local}=process.env;
  const unsafe=()=>new GenerationFailure('waiting_user','CODEX_WORKSPACE_UNSAFE');
  if(!profile||!local||!isAbsolute(profile)||!isAbsolute(local))throw unsafe();
  try{
   const owner=await realpath(profile),base=await realpath(local);
   const child=relative(owner,base);
   const stat=await lstat(local);
   if(!child||child==='..'||child.startsWith('..'+sep)||isAbsolute(child)||
      !stat.isDirectory()||stat.isSymbolicLink()||relative(local,base)!=='')throw unsafe();
   const cwd=await mkdtemp(join(base,'creatoros-codex-'));
   const entry=await lstat(cwd);
   if(!entry.isDirectory()||entry.isSymbolicLink()||relative(cwd,await realpath(cwd))!=='')throw unsafe();
   return cwd;
  }catch{throw unsafe();}
 }
 const key=createHash('sha256').update(JSON.stringify([input.userId,input.accountId,input.sourceMessageId])).digest('hex');
 const root=join(tmpdir(),'creatoros-native-codex-workspaces');
 for(const path of [root,join(root,key)]){
  try{await mkdir(path,{mode:0o700});}catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
  const stat=await lstat(path);
  if(!stat.isDirectory()||(process.getuid&&stat.uid!==process.getuid())||(stat.mode&0o077)!==0)throw new GenerationFailure('waiting_user','CODEX_WORKSPACE_UNSAFE');
 }
 return join(root,key);
}
export function externalChatPrompt(input:ChatInput,images?:Array<{url:string}>){
 let imageBytes=0;
 const blocks=['CreatorOS 本地编导：仅依据本轮动态工具和真实回执说明动作。不要输出内部推理、编造系统配置故障或称未采纳候选已正式保存。工具缺失时说明当前动作未完成并给下一步。',`任务说明：\n${input.system}`];
 for(const message of input.messages){
  const content=message.content;
  if(typeof content==='string'){blocks.push(`${message.role}：\n${content}`);continue;}
  if(!Array.isArray(content))throw new GenerationFailure('waiting_user','CODEX_INPUT_MODALITY_UNSUPPORTED');
  // SEMANTIC_BOUNDARY_ALLOW: 仅机械转换SDK历史协议，不判断创作意图、不执行历史工具、不扩充本轮授权。
  const parts=content.map(part=>{
   if(!part||typeof part!=='object')throw new GenerationFailure('waiting_user','CODEX_INPUT_MODALITY_UNSUPPORTED');
   const record=part as Record<string,unknown>;
   if(record.type==='text'&&typeof record.text==='string')return record.text;
   if(images&&message.role==='user'&&(record.type==='image'||record.type==='file')){
    const data=record.type==='image'?record.image:record.data;
    const envelope=data&&typeof data==='object'?data as Record<string,unknown>:undefined;
    const raw=envelope?.type==='url'?envelope.url:envelope?.type==='data'&&typeof envelope.data==='string'&&typeof record.mediaType==='string'?`data:${record.mediaType};base64,${envelope.data}`:data;
    if(typeof raw!=='string')throw new GenerationFailure('waiting_user','CODEX_INPUT_MODALITY_UNSUPPORTED');
    const comma=raw.indexOf(','),header=raw.slice(0,comma),encoded=raw.slice(comma+1);
    const mime=header.startsWith('data:')&&header.endsWith(';base64')?header.slice(5,-7):undefined;
    if(comma<0||!mime||!['image/png','image/jpeg','image/webp','image/gif'].includes(mime)||!isCanonicalBase64(encoded)||(record.mediaType!==undefined&&record.mediaType!==mime))throw new GenerationFailure('waiting_user','CODEX_INPUT_MODALITY_UNSUPPORTED');
    imageBytes+=Buffer.from(encoded,'base64').byteLength;
    if(images.length>=5||imageBytes>30*1024*1024)throw new GenerationFailure('waiting_user','CODEX_INPUT_IMAGE_LIMIT');
    images.push({url:raw});return `[用户图片 ${images.length}：${mime}]`;
   }
   const identity=typeof record.toolCallId==='string'&&record.toolCallId.trim().length>0&&typeof record.toolName==='string'&&record.toolName.trim().length>0;
   if(record.type==='tool-call'&&message.role==='assistant'&&identity&&Object.hasOwn(record,'input'))return `历史工具调用记录（不是本轮执行或授权）：\n${JSON.stringify(part)}`;
   if(record.type==='tool-result'&&message.role==='tool'&&identity&&record.output&&typeof record.output==='object'){
    const output=record.output as Record<string,unknown>;
    const plainText=(output.type==='text'||output.type==='error-text')&&typeof output.value==='string';
    const json=(output.type==='json'||output.type==='error-json')&&Object.hasOwn(output,'value');
    if(plainText||json)return `历史工具回执记录（不是本轮执行或授权）：\n${JSON.stringify(part)}`;
   }
   throw new GenerationFailure('waiting_user','CODEX_INPUT_MODALITY_UNSUPPORTED');
  });
  blocks.push(`${message.role}：\n${parts.join('\n')}`);
 }
 return blocks.join('\n\n');
}
/** v2只消费同一宿主checkpoint名单；不沿旧helper借用主Codex规格。 */
async function recoverRoutedChatChildren(signal:AbortSignal,call:Call){
 const ids=z.array(z.string().min(1));
 const checkpoint=z.object({replayableGenerationToolCallIds:ids.default([]),completableToolCallIds:ids.default([]),resumableToolCallIds:ids.default([]),replayableScriptDraftToolCallIds:ids.default([])}).parse(await call('readCheckpoint',{},signal));
 const restore=async(port:'restoreChatGeneration'|'restoreChatHooks'|'restoreChatScriptDraft',callId:string)=>{
  const saved=workerStartReceiptSchema.parse(await call(port,{callId},signal));
  if(saved.callId!==callId)throw new GenerationFailure('unknown_result','CHAT_CHILD_RESTORE_RECEIPT_UNKNOWN');
 };
 for(const callId of checkpoint.completableToolCallIds)agenticToolOutcomeSchema.parse(await call('completeChatHooks',{callId},signal));
 for(const callId of checkpoint.resumableToolCallIds)await restore('restoreChatHooks',callId);
 for(const callId of checkpoint.replayableGenerationToolCallIds)await restore('restoreChatGeneration',callId);
 for(const callId of checkpoint.replayableScriptDraftToolCallIds)await restore('restoreChatScriptDraft',callId);
 for(const callId of checkpoint.replayableGenerationToolCallIds)await runChatGenerationInWorker(callId,signal,call);
 const run=async(callId:string,node:'hooks'|'script-draft')=>{
  const prepared=await call(node==='hooks'?'prepareChatHooks':'prepareChatScriptDraft',{callId},signal) as {noModel?:boolean};
  if(prepared.noModel)return agenticToolOutcomeSchema.parse(await call(node==='hooks'?'completeChatHooks':'completeChatScriptDraft',{callId},signal));
  const selected=executionModelSpecSchema.parse(await call('resolveChatGenerationCredential',{callId},signal));
  return runChatTextNodeInWorker(callId,modelFor(selected),signal,call,node);
 };
 for(const callId of checkpoint.resumableToolCallIds)await run(callId,'hooks');
 for(const callId of checkpoint.replayableScriptDraftToolCallIds)await run(callId,'script-draft');
}
export async function runExternalChatInWorker(raw:ChatInput,signal:AbortSignal,call:Call,onText?:(text:string)=>void|Promise<void>,commit?:(result:{callId:string})=>Promise<void>):Promise<{callId:string}>{
 const input=chatWorkerInputSchema.parse(raw);
 let cwd:string|undefined;
 let closing:Promise<unknown>|undefined;
 const directory=async()=>cwd??=await externalAgentWorkingDirectory(input);
 try{
  const result=await runExternalTurn(input,signal,call,onText,directory,cleanup=>{closing=cleanup;});
  // 仅在原账本确认结算后提交。提交错误不改写结算，清理完成前 Worker 不归还槽位。
  await commit?.(result);
  return result;
 }finally{
  await closing;
  // 只清理本次创建的空目录。保留包含产物的目录及 POSIX 原任务路径。
  if(process.platform==='win32'&&cwd)await rmdir(cwd).catch(()=>{});
 }
}

async function runExternalTurn(input:ChatInput,signal:AbortSignal,call:Call,onText:((text:string)=>void|Promise<void>)|undefined,directory:()=>Promise<string>,onClosing:(cleanup:Promise<unknown>)=>void){
 signal.throwIfAborted();
 if(input.externalAgentBinding){
  if(input.modelRoutingVersion===2)throw new GenerationFailure('waiting_user','CODEX_V2_PROTOCOL_MISMATCH');
  const {runCodexAcpInWorker}=await import("./codex-acp-worker-run");
  signal.throwIfAborted();
  return runCodexAcpInWorker(input,signal,call,onText,directory);
 }
 if(input.modelRoutingVersion===2&&(!input.requestedModel||input.codexNativeImageGeneration!==false))throw new GenerationFailure('waiting_user','MODEL_ROUTE_NOT_FROZEN');
 if(input.executionEngine!=='codex')throw new GenerationFailure('waiting_user','CODEX_ENGINE_UNAVAILABLE');
 const images:Array<{url:string}>=[],basePrompt=externalChatPrompt(input,images),cwd=await directory();
 let reservation:z.infer<typeof externalChatTurnStateSchema>;
 try{reservation=externalChatTurnStateSchema.parse(await call('reserveExternalChatTurn',{},signal));}
 catch(error){signal.throwIfAborted();if(error instanceof Error&&error.name==='AbortError')throw error;throw new GenerationFailure('unknown_result','CODEX_RESERVATION_RESULT_UNKNOWN');}
 if(reservation.status==='settled')return {callId:reservation.callId};
 if(reservation.status==='rejected')throw new GenerationFailure('waiting_user','CODEX_PREVIOUS_TURN_REJECTED');
 if(reservation.status==='reserved'&&reservation.sessionId)throw new GenerationFailure('waiting_user','CODEX_PREPARED_THREAD_REQUIRES_RECONCILIATION');
 if(reservation.status==='reserved'&&reservation.providerTurnId)throw new GenerationFailure('unknown_result','CODEX_TURN_RESULT_UNKNOWN');
 let owned:Awaited<ReturnType<typeof createControlledCodexSession>>;
 try{
 if(input.modelRoutingVersion===2&&reservation.status==='reserved'){
  const selected=executionModelSpecSchema.parse(await call('resolveModelCredential',{capability:input.capability},signal));
  if(!('engine' in selected)||selected.engine!=='codex'||selected.requestedModel!==input.requestedModel)throw new GenerationFailure('waiting_user','MODEL_ROUTE_IDENTITY_CHANGED');
 }
 const nativeImages=input.modelRoutingVersion!==2;
 const freshText=!nativeImages&&reservation.status==='reserved'&&!images.length;
 try{
  owned=freshText
   ? await createControlledCodexSession(cwd,signal,undefined,false,true,false,'fresh-text')
   : await createControlledCodexSession(cwd,signal,undefined,nativeImages,true);
 }catch(error){
  if(!nativeImages||!(error instanceof CodexHostError)||!['CODEX_IMAGE_CAPABILITY_UNAVAILABLE','CODEX_IMAGE_MODEL_UNAVAILABLE'].includes(error.code))throw error;
  owned=await createControlledCodexSession(cwd,signal,undefined,false,true);
 }
 }catch(error){
  signal.throwIfAborted();if(error instanceof Error&&error.name==='AbortError')throw error;
  const clean=reservation.status==='reserved'&&!reservation.sessionId&&!reservation.providerTurnId;
  const localRejection=error instanceof CodexHostError;
  const credentialRejection=error instanceof GenerationFailure&&error.outcome==='waiting_user'&&['MODEL_AUTHORITY_CHANGED','MODEL_CREDENTIAL_UNAVAILABLE','MODEL_ROUTE_IDENTITY_CHANGED'].includes(error.errorCode);
  if(!clean||(!localRejection&&!credentialRejection))throw new GenerationFailure('unknown_result',localRejection?error.code:'CODEX_PRECHECK_RESULT_UNKNOWN');
  const rejectionCode=localRejection?error.code:(error as GenerationFailure).errorCode;
  try{
   const saved=externalChatTurnStateSchema.parse(await call('settleExternalChatTurn',{callId:reservation.callId,status:'rejected',rejectionCode},signal));
   if(saved.callId!==reservation.callId||saved.status!=='rejected')throw new Error('UNCONFIRMED_SETTLEMENT');
  }catch(settlementError){
   signal.throwIfAborted();if(settlementError instanceof Error&&settlementError.name==='AbortError')throw settlementError;
   throw new GenerationFailure('unknown_result','CODEX_SETTLEMENT_RECEIPT_UNKNOWN');
  }
  throw new GenerationFailure('waiting_user',localRejection?'CODEX_SESSION_PRECHECK_REJECTED':rejectionCode);
 }
 let admission=reservation.status==='started'||reservation.status==='unknown',sessionId:string|undefined,actualTurnId:string|undefined,recoveredFacts:{model:string|null;modelProvider:string|null}|undefined;
 const schemaFailures=createSchemaFailureBudget(input.schemaFailurePolicyVersion);
 const consumer=createExternalChatToolConsumer(input,reservation.callId,signal,call);
 try{
  let result;
  if(reservation.status==='started'||reservation.status==='unknown'){
   admission=true;
   if(reservation.protocolKind!=='codex-app-server'||!reservation.sessionId||!reservation.providerTurnId)throw new CodexHostError('CODEX_TURN_RESULT_UNKNOWN');
   const binding=await call('readCodexCall',{callId:reservation.callId},signal) as {threadId?:string;turnId?:string;modelFacts?:typeof recoveredFacts};
   if(binding.threadId!==reservation.sessionId||binding.turnId!==reservation.providerTurnId)throw new CodexHostError('CODEX_TURN_RESULT_UNKNOWN');recoveredFacts=binding.modelFacts;
   if(input.modelRoutingVersion===2)await recoverRoutedChatChildren(signal,call);else await recoverExternalChatChildren(signal,call);
   result=await recoverCodexNativeTurn(owned.rpc,reservation.sessionId,reservation.providerTurnId);
  }else{
   if(!owned.authenticated)throw new CodexHostError('CODEX_LOGIN_REQUIRED');
   const definitions=externalTaskToolListSchema.parse(await call('listExternalTaskTools',{},signal)).tools;
   const registered=new Map<string, typeof definitions[number] | null>();
   const tools=definitions.map(tool=>{
    const name=chatToolProviderName(tool.name);
    // 冻结范围本身禁止同名编码。宿主若送来歧义目录，不能把动作转交给最后一项。
    registered.set(name,registered.has(name)?null:tool);
    return {name,description:tool.description,inputSchema:tool.inputSchema};
   });
   const prompt=appendExternalChatAction(basePrompt,input,{native:registered});
   result=await runCodexNativeTurn({rpc:owned.rpc,mcpNames:owned.mcpNames,cwd,prompt,signal,tools,images,...(input.modelRoutingVersion===2?{model:input.requestedModel}:{}),
    onUsage:async usage=>{if(!sessionId||!actualTurnId)throw new CodexHostError('CODEX_TURN_RECEIPT_UNKNOWN');const saved=await call('bindCodexCall',{callId:reservation.callId,observedUsage:{inputTokens:usage.inputTokens??undefined,outputTokens:usage.outputTokens??undefined,totalTokens:usage.totalTokens??undefined}}) as {budgetExceeded?:boolean};return saved.budgetExceeded===true||(usage.outputTokens!==null&&usage.outputTokens>input.maxOutputTokens);},
    onThread:async threadId=>{sessionId=threadId;const saved=externalChatTurnStateSchema.parse(await call('prepareExternalChatThread',{callId:reservation.callId,sessionId:threadId,protocolKind:'codex-app-server',protocolVersion:1},signal));if(saved.callId!==reservation.callId||saved.sessionId!==threadId||saved.status!=='reserved')throw new CodexHostError('CODEX_THREAD_RECEIPT_UNKNOWN');},
    onAdmission:async sessionId=>{admission=true;const saved=externalChatTurnStateSchema.parse(await call('startExternalChatTurn',{callId:reservation.callId,sessionId,protocolKind:'codex-app-server',protocolVersion:1},signal));if(saved.callId!==reservation.callId||saved.status!=='started')throw new CodexHostError('CODEX_START_RECEIPT_UNKNOWN');},
    onTurn:async providerTurnId=>{const saved=externalChatTurnStateSchema.parse(await call('recordExternalChatProviderTurn',{callId:reservation.callId,providerTurnId},signal));if(saved.callId!==reservation.callId||saved.providerTurnId!==providerTurnId)throw new CodexHostError('CODEX_TURN_RECEIPT_UNKNOWN');if(!sessionId)throw new CodexHostError('CODEX_THREAD_RECEIPT_UNKNOWN');await call('bindCodexCall',{callId:reservation.callId,threadId:sessionId,turnId:providerTurnId},signal);actualTurnId=providerTurnId;},
    toolRetriesExhausted:schemaFailures.exhausted,
    onTool:async(toolCallId,name,toolInput)=>{
     const toolName=registered.get(name)?.name;if(!toolName)throw new CodexHostError('CODEX_TOOL_UNAVAILABLE');
     const saved=externalTaskToolResultSchema.parse(consumer.handles(toolName)?await consumer.run(toolCallId,toolName,toolInput):await call('executeExternalTaskTool',{turnCallId:reservation.callId,toolCallId,toolName,input:toolInput},signal));
     if(saved.turnCallId!==reservation.callId||saved.toolCallId!==toolCallId||saved.status!=='settled'||!saved.outcome)throw new CodexHostError('CODEX_TOOL_RESULT_UNKNOWN');
     schemaFailures.record(input.tools.find(tool=>tool.name===toolName)?.execution,saved.outcome);
     return {text:JSON.stringify(saved.outcome),success:saved.outcome.status==='ok'||saved.outcome.status==='partial'};
    },onText});
  }
  await call('bindCodexCall',{callId:reservation.callId,modelFacts:recoveredFacts??{model:result.model??null,modelProvider:result.modelProvider??null}});
  const imageResult=await saveNativeChatImages(result,reservation.callId,signal,call),{images:_native,model:_model,modelProvider:_provider,...textResult}=result;
  if(imageResult.imageFailures.length)textResult.text+='\n\n部分图片未能保存，请在 CreatorOS 中重新生成这些图片。';
  signal.throwIfAborted();const receipt=externalChatReceiptSchema.parse({schemaVersion:1,engine:'codex',protocolKind:'codex-app-server',protocolVersion:1,turnId:reservation.callId,stopReason:'end_turn',...textResult,...imageResult});
  const saved=externalChatTurnStateSchema.parse(await call('settleExternalChatTurn',{callId:reservation.callId,status:'settled',receipt},signal));
  if(saved.callId!==reservation.callId||saved.status!=='settled')throw new CodexHostError('CODEX_SETTLEMENT_RECEIPT_UNKNOWN');
  return {callId:reservation.callId};
 }catch(error){
  signal.throwIfAborted();if(error instanceof Error&&error.name==='AbortError')throw error;
  const errorCode=error instanceof CodexHostError?error.code:'CODEX_HOST_FAILED';
  try{await call('settleExternalChatTurn',admission?{callId:reservation.callId,status:'unknown'}:{callId:reservation.callId,status:'rejected',rejectionCode:errorCode});}catch{/* 原始故障与账本留给宿主对账。 */}
  throw new GenerationFailure(admission?'unknown_result':'waiting_user',errorCode);
 }finally{onClosing(Promise.allSettled([consumer.close(),owned.rpc.close()]));}
}
