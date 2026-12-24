import {projectExternalChatTool} from '../execution/chat-tool-stream-projection.service';
import {chatToolDiagnostic} from '../execution/chat-tool-stream-chunks';
import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { and, asc, eq, aiConversations, aiTasks, executionCalls, executionTasks, type Db } from "@creatoros/backend";
import { externalToolInputProofSchema, agenticToolOutcomeSchema, chatWorkerInputSchema, externalChatStartSchema, externalTaskToolCallSchema, externalTaskToolListSchema, externalTaskToolResultSchema, workerPortInputSchemas, type ExecutionRef } from "@creatoros/contract/execution-worker";
import type { ChatBackendTool } from "../execution/execution-chat-tool-ports.service";
import { createExecutionLeaseService } from "../execution/execution-lease.service";
import { ConflictError, ExecutionBudgetError } from "../execution/execution.errors";
import { chatInputDigest } from "./chat-turn-submission.service";
import {workspaceFilter} from "../../workspace-scope";
import {isAssistantEngineToolAllowed} from "@creatoros/contract";

import {externalToolInputDigest,requireExternalChatCallTree} from './external-chat-call-tree';
import {createAgenticToolBinding} from '../execution/agentic-tool-binding';
type Tools=Record<string,ChatBackendTool>;
const object=(value:unknown):Record<string,unknown>=>value&&typeof value==="object"&&!Array.isArray(value)?value as Record<string,unknown>:{};
/** 逐个审计的宿主短读取与纯候选；本机命令、发布、采纳、删除和 Worker 专用工具不开放给 ACP。 */

/** 每次执行都从任务快照、当前租约及真实业务归属重新绑定；进程只接收窄工具结果。 */
export function createExternalTaskToolService(db:Db,deps:{now?:()=>string}){
 const now=deps.now??(()=>new Date().toISOString()),leases=createExecutionLeaseService(db,{now});
 async function project(ref:ExecutionRef,callId:string){
  try{await projectExternalChatTool(db,ref,callId,now);}catch{chatToolDiagnostic({executionTaskId:ref.executionTaskId,callId,attempt:ref.attempt,phase:'tool_projection_appended',observedAt:now(),result:'EXTERNAL_TOOL_PROJECTION_FAILED'});}
 }
 async function scope(ref:ExecutionRef,mode:"admission"|"settlement"){
  return leases.withLease(ref,mode,async({tx,task,context})=>{
   const frozen=chatWorkerInputSchema.parse(object(task.payload).modelInput);
   if(task.kind!=="ai_task"||task.ownerType!=="ai_task"||!["codex","codebuddy"].includes(frozen.executionEngine??"")||frozen.userId!==context.userId||(frozen.accountId??null)!==(context.accountId??null)||(frozen.groupId??null)!==(context.groupId??null))throw new ConflictError("外部工具任务身份无效");
   const [business]=await tx.select().from(aiTasks).where(and(eq(aiTasks.id,task.ownerId),eq(aiTasks.executionTaskId,task.id),eq(aiTasks.userId,context.userId),workspaceFilter(aiTasks,context))).for("update");
   if(!business||business.taskType!=="copilot.assist"||object(task.payload).aiTaskId!==business.id||object(business.inputData).modelInputDigest!==chatInputDigest(frozen)||!["queued","running"].includes(business.status))throw new ConflictError("外部工具冻结任务映射无效");
   const [conversation]=await tx.select().from(aiConversations).where(and(eq(aiConversations.id,frozen.conversationId),eq(aiConversations.userId,context.userId),workspaceFilter(aiConversations,context))).for("update");
   if(!conversation||conversation.projectId!==business.projectId)throw new ConflictError("外部工具会话或项目归属已变化");
   return {frozen,context,business};
  });
 }
 function available(frozen:Awaited<ReturnType<typeof scope>>["frozen"],tools:Tools){
  return frozen.tools.filter(def=>{
   const tool=tools[def.name];
   if(!isAssistantEngineToolAllowed(frozen.executionEngine as 'codex'|'codebuddy',def,frozen.workbenchCapabilities?.find(item=>item.name===def.name))||!tool||tool.version!==def.version||tool.effect!==def.effect||(tool.execution??'host')!==(def.execution??'host')||typeof tool.approve!=='function')return false;
   if((def.execution??'host')==='host')return typeof tool.execute==='function';
   if(frozen.executionEngine!=='codex'||typeof tool.execute==='function')return false;
   if(def.execution==='worker.structured-node')return typeof tool.prepareGeneration==='function';
   if(def.execution==='host.task-submit'||def.execution==='worker.script-draft')return typeof tool.prepareTask==='function';
   return def.execution==='worker.script-hooks'||def.execution==='worker.research'||def.execution==='worker.web-read'||def.execution==='worker.redfox'||def.execution==='worker.everyinfra';
  });
 }
 async function reserve(ref:ExecutionRef,request:z.infer<typeof workerPortInputSchemas.executeExternalTaskTool>,tools:Tools){
  return leases.withLease(ref,"admission",async({tx,task,context})=>{
   const frozen=chatWorkerInputSchema.parse(object(task.payload).modelInput);
   if(task.kind!=="ai_task"||task.ownerType!=="ai_task"||!["codex","codebuddy"].includes(frozen.executionEngine??"")||frozen.userId!==context.userId||(frozen.accountId??null)!==(context.accountId??null)||(frozen.groupId??null)!==(context.groupId??null))throw new ConflictError("外部工具任务身份无效");
   const [business]=await tx.select().from(aiTasks).where(and(eq(aiTasks.id,task.ownerId),eq(aiTasks.executionTaskId,task.id),eq(aiTasks.userId,context.userId),workspaceFilter(aiTasks,context))).for("update");
   const [conversation]=await tx.select().from(aiConversations).where(and(eq(aiConversations.id,frozen.conversationId),eq(aiConversations.userId,context.userId),workspaceFilter(aiConversations,context))).for("update");
   if(!business||business.taskType!=="copilot.assist"||object(task.payload).aiTaskId!==business.id||object(business.inputData).modelInputDigest!==chatInputDigest(frozen)||!["queued","running"].includes(business.status)||!conversation||conversation.projectId!==business.projectId)throw new ConflictError("外部工具账号或项目归属无效");
   const def=available(frozen,tools).find(item=>item.name===request.toolName),tool=tools[request.toolName];
   if(!def||!tool||(def.execution??"host")!=="host"||!["none","proposal"].includes(def.effect)||def.name==='plan.update'||frozen.workbenchCapabilities?.some(item=>item.name===def.name))throw new ConflictError("外部工具未获当前任务授权");
   const parsed=tool.parameters.safeParse(request.input);
   if(!parsed.success&&(frozen.schemaFailurePolicyVersion!==1||frozen.externalToolProjectionVersion!==1))
    throw new ConflictError("外部工具参数不符合冻结定义");
   // 只把已授权但格式不合规的请求记为未执行。未知字段可能包含隐私，不存原文。
   const input=parsed.success?z.json().parse(parsed.data):{};
   const rejectedInputDigest=parsed.success?undefined:chatInputDigest(request.input);
   const rows=await tx.select().from(executionCalls).where(eq(executionCalls.executionTaskId,task.id)).orderBy(asc(executionCalls.sequence));
   const turn=rows.find(row=>row.id===request.turnCallId);
   if(!turn||turn.kind!=="external_agent"||turn.status!=="started"||turn.parentCallId||turn.inputDigest!==chatInputDigest(frozen)||!externalChatStartSchema.safeParse(turn.providerResult).success)throw new ConflictError("外部工具缺少已启动的 Agent 回合");
   requireExternalChatCallTree(task,rows,turn.id);for(const row of rows.filter(row=>row.kind==='tool'))createAgenticToolBinding(tools).forCall(task,rows,row);
   const operationKey=`external-tool:${createHash("sha256").update(JSON.stringify([request.turnCallId,request.toolCallId])).digest("hex")}`;
   const identity=externalTaskToolCallSchema.parse({schemaVersion:1,kind:"external_tool",turnCallId:turn.id,toolCallId:request.toolCallId,toolName:def.name,toolVersion:def.version});
   const digest=externalToolInputDigest(identity,input,rejectedInputDigest);
   const existing=rows.find(row=>row.operationKey===operationKey);
   if(existing){if(existing.kind!=="external_tool"||existing.parentCallId!==turn.id||existing.inputDigest!==digest||!isDeepStrictEqual(existing.providerResult,identity))throw new ConflictError("外部工具调用 ID 已绑定不同参数");return {call:existing,input,replayed:true};}
   if(rows.some(row=>row.kind==="external_tool" && (row.status==="started" || row.status==="unknown")))throw new ConflictError("已有外部工具结果尚未对账，不能启动新调用");
   const budget=task.executionBudget;
   const maxCalls=budget&&typeof budget==="object"?object(budget).maxCalls:null;
   if((typeof maxCalls==="number"&&rows.length>=maxCalls)||rows.length>=1000)throw new ExecutionBudgetError("外部工具调用次数已达上限");
   // 格式拒绝与预留同事务结算，进程退出也不会变成一笔“可能已经执行”的调用。
   const invalid=!parsed.success?agenticToolOutcomeSchema.parse({
    status:"error",summary:"工具参数不符合定义，本次没有执行操作",evidence:[],
    error:{code:"invalid_input",retryable:false,recovery:"请按工具定义修正参数后再调用。"},
    continuation:null,sideEffect:"none",
   }):null;
   const stamp=now(),[call]=await tx.insert(executionCalls).values({id:`call_${randomUUID()}`,executionTaskId:task.id,sequence:rows.length+1,operationKey,parentCallId:turn.id,kind:"external_tool",inputDigest:digest,status:invalid?"settled":"started",resultText:invalid?JSON.stringify(invalid):null,startedAttempt:ref.attempt,reservedTokens:0,accountingBasis:"requests",providerResult:identity,createdAt:stamp,updatedAt:stamp}).returning();
   if(!call)throw new ConflictError("外部工具预留失败");
   const proof=externalToolInputProofSchema.parse({schemaVersion:1,callId:call.id,turnCallId:turn.id,toolCallId:request.toolCallId,toolName:def.name,toolVersion:def.version,inputDigest:digest,input,...(rejectedInputDigest?{rejectedInputDigest}:{})});
   await tx.update(executionTasks).set({payload:{...object(task.payload),externalToolInputs:{...object(object(task.payload).externalToolInputs),[call.id]:proof}},updatedAt:stamp}).where(eq(executionTasks.id,task.id));
   return {call,input,replayed:false};
  });
 }
 return {
  async list(ref:ExecutionRef,raw:unknown,tools:Tools){
   workerPortInputSchemas.listExternalTaskTools.parse(raw);
   const {frozen}=await scope(ref,"admission");
   return externalTaskToolListSchema.parse({tools:available(frozen,tools).map(def=>({name:def.name,version:def.version,description:def.description,inputSchema:def.parameters}))});
  },
  async execute(ref:ExecutionRef,raw:unknown,tools:Tools,signal:AbortSignal){
   const request=workerPortInputSchemas.executeExternalTaskTool.parse(raw);
   const {call,input,replayed}=await reserve(ref,request,tools);
   const base={turnCallId:request.turnCallId,toolCallId:request.toolCallId,callId:call.id};
   if(call.status==="settled"){await project(ref,call.id);return externalTaskToolResultSchema.parse({...base,status:"settled",outcome:agenticToolOutcomeSchema.parse(JSON.parse(call.resultText??""))});}
   if(replayed||call.startedAttempt!==ref.attempt||call.status!=="started"||call.resultText!==null)return externalTaskToolResultSchema.parse({...base,status:"unknown"});
   // 只有本轮刚创建的调用可执行；旧 started 表示可能已经到达业务端口，必须先对账。
   const tool=tools[request.toolName]!;
   const current=await scope(ref,"admission");
   if(!available(current.frozen,tools).some(def=>def.name===request.toolName))throw new ConflictError("外部工具授权已变化");
   const approval=await tool.approve(current.context,input,{execution:ref,modelCallId:request.turnCallId,toolCallId:request.toolCallId,signal});
   if(approval.status!=="not-applicable"){
    const blocked=agenticToolOutcomeSchema.parse({status:"blocked",summary:"此工具需要在 CreatorOS 内确认授权",evidence:[],data:{},error:{code:"permission",retryable:false,recovery:"请在 CreatorOS 内操作"},continuation:null,sideEffect:"none"});
    const [settled]=await leases.withLease(ref,"settlement",async({tx,task})=>tx.update(executionCalls).set({status:"settled",resultText:JSON.stringify(blocked),updatedAt:now()}).where(and(eq(executionCalls.id,call.id),eq(executionCalls.executionTaskId,task.id))).returning());
    if(!settled)throw new ConflictError("外部工具拒绝回执未保存");
    await project(ref,call.id);
    return externalTaskToolResultSchema.parse({...base,status:"settled",outcome:blocked});
   }
   // 入场后再核验一次租约；业务调用不在数据库事务中执行。
   await scope(ref,"admission");
   let outcome:z.infer<typeof agenticToolOutcomeSchema>;
   try{
    outcome=agenticToolOutcomeSchema.parse(await tool.execute!(current.context,input,{execution:ref,aiTaskId:current.business.id,callId:call.id,toolCallId:request.toolCallId,signal,executionSignal:signal}));
   }catch{
    await leases.withLease(ref,"settlement",async({tx,task})=>tx.update(executionCalls).set({status:"unknown",updatedAt:now()}).where(and(eq(executionCalls.id,call.id),eq(executionCalls.executionTaskId,task.id))));
    return externalTaskToolResultSchema.parse({...base,status:"unknown"});
   }
   if((tool.effect==="none"&&outcome.sideEffect!=="none")||outcome.sideEffect==="unknown"||outcome.sideEffect==="committed"||outcome.error?.code==="unknown_commit"){
    await leases.withLease(ref,"settlement",async({tx,task})=>tx.update(executionCalls).set({status:"unknown",updatedAt:now()}).where(and(eq(executionCalls.id,call.id),eq(executionCalls.executionTaskId,task.id))));
    return externalTaskToolResultSchema.parse({...base,status:"unknown"});
   }
   const [settled]=await leases.withLease(ref,"settlement",async({tx,task})=>tx.update(executionCalls).set({status:"settled",resultText:JSON.stringify(outcome),updatedAt:now()}).where(and(eq(executionCalls.id,call.id),eq(executionCalls.executionTaskId,task.id))).returning());
   if(!settled)throw new ConflictError("外部工具结果未结算");
   chatToolDiagnostic({executionTaskId:ref.executionTaskId,callId:call.id,attempt:ref.attempt,phase:'tool_settled',observedAt:now(),result:'ok'});
   await project(ref,call.id);
   return externalTaskToolResultSchema.parse({...base,status:"settled",outcome});
  },
 };
}
