import {recoverableCodexProposalParents,recoverableCodexSettledProposalParents} from './chat-generation-recovery';
import {workspaceFilter} from "../../workspace-scope";
import { createExecutionChatEveryInfraService } from "./execution-chat-everyinfra.service";
import {createExecutionChatRedfoxService} from "./execution-chat-redfox.service";
import {createExecutionChatScriptDraftService} from "./execution-chat-script-draft.service";
import {createExecutionChatWebReadService} from "./execution-chat-web-read.service";
import {createExecutionChatResearchService} from "./execution-chat-research.service";
import {createExecutionChatGenerationService} from "./execution-chat-generation.service";
import type {ChatGenerationPreparation} from "../ai-runtime/chat-structured-tool-host";
import {createExecutionChatTaskSubmissionService,type ChatTaskPreparation} from "./execution-chat-task-submission.service";
import {createExecutionChatHooksService} from "./execution-chat-hooks.service";
import { createChatToolStreamProjection } from "./chat-tool-stream-projection.service";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { and, asc, eq, aiTasks, executionCalls, type Db } from "@creatoros/backend";
import type { RequestContext } from "@creatoros/contract";
import { agenticToolOutcomeSchema, workerToolResultReceiptSchema, chatWorkerInputSchema, chatToolApprovalReceiptSchema, workerPortInputSchemas, type ExecutionRef } from "@creatoros/contract/execution-worker";
import { chatInputDigest } from "../ai/chat-turn-submission.service";
import { createExecutionLeaseService } from "./execution-lease.service";
import { needsModelBudget } from "./execution-worker-call-ports.service";
import { latestAgenticRootCall,agenticToolOperationKey,createAgenticToolBinding, type AgenticBackendTool } from "./agentic-tool-binding";
import { createExecutionAgenticToolPorts } from "./execution-agentic-tool-ports.service";
import { ConflictError } from "./execution.errors";
type Approval=z.infer<typeof chatToolApprovalReceiptSchema>;
export type ChatBackendTool=AgenticBackendTool & {
  /** 只准备节点输入和候选锚点；调用方必须按父调用持久化首次返回值。 */
  prepareGeneration?(context:RequestContext,input:z.infer<ReturnType<typeof z.json>>,scope:{execution:ExecutionRef;callId:string;attemptId:string;signal?:AbortSignal}):Promise<ChatGenerationPreparation>;
  /** 只读取配置并准备事务；禁止在此执行模型、浏览器或领域写入。 */
  prepareTask?(context:RequestContext,input:z.infer<ReturnType<typeof z.json>>,scope:{execution:ExecutionRef;callId:string;attemptId:string;signal?:AbortSignal}):Promise<ChatTaskPreparation>;
  /** 提交后只唤醒原子任务；不得新建任务或执行模型。 */
  wakeTask?(context:RequestContext,taskId:string):Promise<void>;
  approve(context:RequestContext,input:z.infer<ReturnType<typeof z.json>>,scope:{execution:ExecutionRef;modelCallId:string;toolCallId:string;signal?:AbortSignal}):Promise<Approval>;
};
const object=(value:unknown):Record<string,unknown>=>value && typeof value==="object" && !Array.isArray(value)?value as Record<string,unknown>:{};
/** 共用执行/业务映射校验，动态装配前先恢复真实账号与冻结输入。 */
type InitializeBudget = (ref:ExecutionRef)=>Promise<unknown>;
export async function readExecutionChatTask(db:Db,ref:ExecutionRef,now?:()=>string,initializeBudget?:InitializeBudget){
  const {missingBudget,...scope}=await createExecutionLeaseService(db,{now}).withLease(ref,"admission",async({tx,task,context})=>{
   const input=chatWorkerInputSchema.parse(object(task.payload).modelInput);
   const [business]=await tx.select({id:aiTasks.id,status:aiTasks.status,taskType:aiTasks.taskType,inputData:aiTasks.inputData})
     .from(aiTasks).where(and(eq(aiTasks.id,task.ownerId),eq(aiTasks.executionTaskId,task.id),eq(aiTasks.userId,context.userId),workspaceFilter(aiTasks,context))).for("update");
   if(task.kind!=="ai_task" || task.ownerType!=="ai_task" || !business || !["queued","running"].includes(business.status) || business.taskType!=="copilot.assist" || object(task.payload).aiTaskId!==business.id || object(business.inputData).modelInputDigest!==chatInputDigest(input) || input.userId!==context.userId || input.accountId!==(context.accountId??null) || (input.groupId??null)!==(context.groupId??null))throw new ConflictError("聊天工具任务映射无效");
   // chatWorkerInputSchema 正是 workerTaskInputSchema 的 chat.run 分支。使用同一加锁行核对预算。
   return {context,input,aiTaskId:business.id,missingBudget:initializeBudget && needsModelBudget(task)};
  });
  if(missingBudget && initializeBudget) await initializeBudget(ref);
  return scope;
}
/** 宿主独立核对冻结工具和当前权限；不依赖 Worker 先问过授权，也不接收 Worker 自报参数。 */
export function createExecutionChatToolPorts(db:Db,deps:{now?:()=>string;budget:{maxCalls:number;maxTokens:number;deadlineMs:number};tools:Record<string,ChatBackendTool>;webRead?:Omit<Parameters<typeof createExecutionChatWebReadService>[1],"now"|"budget"|"tools">;resolveRedfoxCredential?:Parameters<typeof createExecutionChatRedfoxService>[1]["resolveCredential"];resolveEveryInfraCredential?:Parameters<typeof createExecutionChatEveryInfraService>[1]["resolveCredential"];resolveGenerationCredential?:Parameters<typeof createExecutionChatGenerationService>[1]["resolveCredential"]}){
 const leases=createExecutionLeaseService(db,deps),binding=createAgenticToolBinding(deps.tools);
 async function validateTask(ref:ExecutionRef,initializeBudget?:InitializeBudget){
   const {input}=await readExecutionChatTask(db,ref,deps.now,initializeBudget);
   for(const frozen of input.tools){const tool=deps.tools[frozen.name];if(!tool || tool.version!==frozen.version || tool.effect!==frozen.effect || typeof tool.approve!=="function" || (tool.execution??"host")!==(frozen.execution??"host") || ((frozen.execution??"host")==="host" && typeof tool.execute!=="function") || (["host.task-submit","worker.script-draft"].includes(frozen.execution??"") && (typeof tool.prepareTask!=="function" || typeof tool.execute==="function")) || (frozen.execution==="worker.web-read" && (!deps.webRead?.sessions || typeof tool.execute==="function")) || ((frozen.execution==="worker.research" || frozen.execution==="worker.redfox" || frozen.execution==="worker.everyinfra") && typeof tool.execute==="function") || (frozen.execution==="worker.structured-node" && (typeof tool.prepareGeneration!=="function" || typeof tool.execute==="function")))throw new ConflictError("聊天工具执行或授权端口尚未装配");}
   return input;
 }
 async function scope(ref:ExecutionRef,request:{modelCallId:string;toolCallId:string}){
  await validateTask(ref);
  return leases.withLease(ref,"admission",async({tx,task,context})=>{
   const calls=await tx.select().from(executionCalls).where(eq(executionCalls.executionTaskId,task.id)).orderBy(asc(executionCalls.sequence));
   const original=calls.find(call=>call.operationKey===agenticToolOperationKey(request.modelCallId,request.toolCallId));
   const readonlyRecovery=original&&[...recoverableCodexProposalParents(task,calls),...recoverableCodexSettledProposalParents(task,calls)].includes(original.id);
   const bound=binding.bind(task,calls,request,readonlyRecovery?{readonlyRecovery:true}:undefined);
   // 回放已确认工具允许读取原授权结果；未执行工具只能来自当前模型回合。
   const previous=calls.find(call=>call.operationKey===bound.operationKey);
   if(previous?.status!=="settled" && latestAgenticRootCall(calls)?.id!==bound.modelCallId)throw new ConflictError("旧模型回合不能取得新授权");
   return {bound,context,previous};
  });
 }
 const approvalChecks=new Map<string,Promise<Approval>>();
 async function check(ref:ExecutionRef,raw:unknown,signal?:AbortSignal):Promise<Approval>{
  signal?.throwIfAborted();const request=workerPortInputSchemas.checkChatToolApproval.parse(raw);
  // 同一租约内按请求顺序读取真实权限，避免较晚返回的旧检查覆盖新决定。
  // 仅排队授权检查；等待外部授权服务时不持有数据库事务。
  const key=JSON.stringify([ref.executionTaskId,ref.attempt,ref.fenceToken,request.modelCallId,request.toolCallId]);
  const previous=approvalChecks.get(key);
  const work=(previous?previous.catch(()=>undefined):Promise.resolve()).then(()=>checkOnce(ref,request,signal));
  approvalChecks.set(key,work);
  const cleanup=()=>{if(approvalChecks.get(key)===work)approvalChecks.delete(key);};
  void work.then(cleanup,cleanup);
  return work;
 }
 async function checkOnce(ref:ExecutionRef,raw:unknown,signal?:AbortSignal):Promise<Approval>{
  signal?.throwIfAborted();const request=workerPortInputSchemas.checkChatToolApproval.parse(raw);
  const before=await scope(ref,request);
  if(before.previous?.status==="settled"){
    const output=agenticToolOutcomeSchema.parse(workerToolResultReceiptSchema.parse(JSON.parse(before.previous.resultText!)).output);
    return output.status==="blocked" && output.sideEffect==="none" && output.error?.code==="permission" && object(output.data).denied===true
      ? {status:"denied",reason:output.summary} : {status:"not-applicable"};
  }
  if(before.bound.validationOutcome)return {status:"not-applicable"};
  let decision:Approval;
  try{decision=chatToolApprovalReceiptSchema.parse(await deps.tools[before.bound.executionToolName]!.approve(before.context,before.bound.input,{execution:ref,...request,signal}));}
  catch{decision={status:"unavailable"};}
  signal?.throwIfAborted();const after=await scope(ref,request);
  if(before.bound.inputDigest!==after.bound.inputDigest)throw new ConflictError("授权期间工具绑定已改变");
  await project.recordApproval(ref,request,decision);
  return decision;
 }
 const guardedTools=Object.fromEntries(Object.entries(deps.tools).map(([name,tool])=>[name,tool.execution==="worker.script-draft" || tool.execution==="worker.web-read" || tool.execution==="worker.redfox" || tool.execution==="worker.everyinfra" || tool.execution==="worker.research" || tool.execution==="worker.script-hooks" || tool.execution==="worker.structured-node" || tool.execution==="host.task-submit"?{...tool,execute:undefined}:{...tool,execute:async(context,input,executionScope)=>{
  const bound=await leases.withLease(executionScope.execution,"admission",async({tx,task})=>{
   const calls=await tx.select().from(executionCalls).where(eq(executionCalls.executionTaskId,task.id)).orderBy(asc(executionCalls.sequence));
   const current=calls.find(call=>call.id===executionScope.callId);if(!current)throw new ConflictError("聊天调用不存在");return binding.forCall(task,calls,current);
  });
  const decision=await check(executionScope.execution,{modelCallId:bound.modelCallId,toolCallId:bound.toolCallId},executionScope.signal);
  if(decision.status!=="not-applicable")return agenticToolOutcomeSchema.parse({status:"blocked",summary:decision.status==="denied"?"本次操作已被拒绝":"本次操作需要恢复授权",evidence:[],data:decision.status==="denied"?{denied:true}:{recoveryState:"chat_authorization_required"},error:{code:"permission",retryable:false,recovery:"恢复工具权限后继续原任务"},continuation:null,sideEffect:"none"});
  executionScope.signal.throwIfAborted();return tool.execute!(context,input,executionScope);
 }} satisfies AgenticBackendTool]));
 const project=createChatToolStreamProjection(db,deps);
 // 新只读调用代表新的观察，即使参数相同且本任务没有写入，外部状态也可能变化。
 const tools=createExecutionAgenticToolPorts(db,{...deps,tools:guardedTools,reuseReadResults:false});
 async function settle(ref:ExecutionRef,raw:unknown){
  const request=workerPortInputSchemas.settleAgenticTool.parse(raw);
  const state=await leases.withLease(ref,"settlement",async({tx,task})=>{
    const calls=await tx.select().from(executionCalls).where(eq(executionCalls.executionTaskId,task.id)).orderBy(asc(executionCalls.sequence));
    const call=calls.find(item=>item.id===request.callId);if(!call)throw new ConflictError("聊天调用不存在");
    return {call,bound:binding.forCall(task,calls,call)};
  });
  if(["host.task-submit","worker.script-draft"].includes(state.bound.execution) && state.call.status!=="settled" && !state.bound.validationOutcome && request.status!=="settled")throw new ConflictError("事务提交只能由宿主原子保存回执");
  if(request.status!=="settled" || state.call.status==="settled" || state.bound.validationOutcome)return tools.settle(ref,request);
  const denial=agenticToolOutcomeSchema.parse({status:"blocked",summary:"用户未允许本次操作",evidence:[],data:{denied:true},error:{code:"permission",retryable:false,recovery:"用户已拒绝，本次不执行。"},continuation:null,sideEffect:"none"});
  if(!isDeepStrictEqual(request.output,denial))throw new ConflictError("聊天工具结果必须由宿主实际执行确认");
  const decision=await check(ref,{modelCallId:state.bound.modelCallId,toolCallId:state.bound.toolCallId});
  if(decision.status!=="denied")throw new ConflictError("宿主未确认用户拒绝");
  return tools.settle(ref,request);
 }
 const webRead=deps.webRead?createExecutionChatWebReadService(db,{...deps,...deps.webRead}):undefined;
 const everyinfra=createExecutionChatEveryInfraService(db,{...deps,check,resolveCredential:deps.resolveEveryInfraCredential});
 const redfox=createExecutionChatRedfoxService(db,{...deps,check,resolveCredential:deps.resolveRedfoxCredential});
 const research=createExecutionChatResearchService(db,{...deps,check});
 const generation=createExecutionChatGenerationService(db,{...deps,check,resolveCredential:deps.resolveGenerationCredential??(async()=>{throw new ConflictError("生成模型凭据端口未装配");})});
 const hooks=createExecutionChatHooksService(db,{...deps,check});
 const scriptDraft=createExecutionChatScriptDraftService(db,{...deps,check});
 const submissions=createExecutionChatTaskSubmissionService(db,{...deps,check});
 return {...tools,everyinfra:{...everyinfra,async settle(ref:ExecutionRef,raw:unknown){
  const result=await everyinfra.settle(ref,raw);
  await project(ref,workerPortInputSchemas.settleChatEveryInfra.parse(raw).callId);
  return result;
 }},redfox:{...redfox,async settle(ref:ExecutionRef,raw:unknown){const result=await redfox.settle(ref,raw);await project(ref,workerPortInputSchemas.settleChatRedfox.parse(raw).callId);return result;}},validateTask,check,scriptDraft:{...scriptDraft,async complete(ref:ExecutionRef,raw:unknown,signal?:AbortSignal){const result=await scriptDraft.complete(ref,raw,signal);const {callId}=workerPortInputSchemas.completeChatScriptDraft.parse(raw);await submissions.wake(ref,callId);await project(ref,callId);return result;}},webRead:webRead?{...webRead,async cache(ref:ExecutionRef,raw:unknown,signal?:AbortSignal){const result=await webRead.cache(ref,raw,signal);if(result.status==="hit")await project(ref,workerPortInputSchemas.readChatWebReadCache.parse(raw).callId);return result;},async fail(ref:ExecutionRef,raw:unknown){const output=await webRead.fail(ref,raw);await project(ref,workerPortInputSchemas.failChatWebRead.parse(raw).callId);return output;},async complete(ref:ExecutionRef,raw:unknown,signal?:AbortSignal){const output=await webRead.complete(ref,raw,signal);await project(ref,workerPortInputSchemas.completeChatWebRead.parse(raw).callId);return output;}}:undefined,research:{...research,async settle(ref:ExecutionRef,raw:unknown){const output=await research.settle(ref,raw);await project(ref,workerPortInputSchemas.settleChatResearch.parse(raw).callId);return output;}},generation:{...generation,async complete(ref:ExecutionRef,raw:unknown,signal?:AbortSignal){const result=await generation.complete(ref,raw,signal);await project(ref,workerPortInputSchemas.completeChatGeneration.parse(raw).callId);return result;}},hooks:{...hooks,async complete(ref:ExecutionRef,raw:unknown,signal?:AbortSignal){const result=await hooks.complete(ref,raw,signal);await project(ref,workerPortInputSchemas.completeChatHooks.parse(raw).callId);return result;}},
  async reserve(ref:ExecutionRef,raw:unknown){const result=await tools.reserve(ref,raw);if(result.status==="settled"){await submissions.wake(ref,result.callId);await project(ref,result.callId);}return result;},
  async execute(...args:Parameters<typeof tools.execute>){const result=await submissions.handles(args[0],args[1])?await submissions.execute(...args):await tools.execute(...args);await submissions.wake(args[0],workerPortInputSchemas.executeAgenticTool.parse(args[1]).callId);await project(args[0],workerPortInputSchemas.executeAgenticTool.parse(args[1]).callId);return result;},
  async settle(ref:ExecutionRef,raw:unknown){const result=await settle(ref,raw);if(result.status==="settled")await project(ref,result.callId);return result;},
 };
}
