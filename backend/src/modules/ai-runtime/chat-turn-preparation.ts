import {requireWorkspace} from "../../workspace-scope";
import type {RequestContext} from "@creatoros/contract";
import type {ChatTurnInput,AssembleChatDeps} from "./chat-assembly-types";
import { validateChatHostContext, type ChatHostContext } from "../ai/chat-host-context";
import {prepareChatToolDefinitions} from "./chat-tool-definitions";
import {prepareChatAssembly} from "./chat-assembly";
import {latestUserText,detectCopilotMediaRoute,isScratchPositioningConversation} from "./chat-assembly-context";
import {prepareChatModelMessages} from "./chat-model-messages";
import {defineWorkbenchChatTool} from "./chat-tool-gate";
import {chatWorkbenchPlanCapability} from "./chat-workbench-plan-tool";
import type { WorkbenchCapability } from "@creatoros/contract/agent-workbench";
/** 新执行入口共用既有上下文、白名单、可信来源和历史转换；此步骤不取主模型凭据。 */
export async function prepareChatTurn(ctx:RequestContext,input:ChatTurnInput,deps:AssembleChatDeps,options:NonNullable<Parameters<typeof prepareChatToolDefinitions>[1]>={}){
 const writingSelection=input.chatContext.editorTarget?.owner==='wechat_article'?input.chatContext.editorTarget.writingContext:input.chatContext.creationTarget?.writingContext;
 const frozenOptions={...options,workCreationMetadataOwned:options.workCreationMetadataOwned??Boolean(input.chatContext.creationTarget),workWritingContext:Boolean(writingSelection),...(input.chatContext.editorTarget?{workEditorOwner:input.chatContext.editorTarget.owner}:{})};
 const context=structuredClone(ctx),frozenInput={...input,messages:structuredClone(input.messages),chatContext:structuredClone(input.chatContext),trustedScriptSources:structuredClone(input.trustedScriptSources??[])};
 const preparedTools:Awaited<ReturnType<typeof prepareChatToolDefinitions>>={definitions:[],parameters:{}};
 const assembly=await prepareChatAssembly(context,frozenInput.chatContext,deps,detectCopilotMediaRoute(frozenInput.messages),{
  resolvedWritingContext:structuredClone((input as ChatTurnInput&{resolvedWritingContext?:ChatHostContext["resolvedWritingContext"]}).resolvedWritingContext),
  positioningScratch:isScratchPositioningConversation(frozenInput.messages),
  verbatimSources:frozenInput.trustedScriptSources,
  latestUserInstruction:latestUserText(frozenInput.messages),
  executionEngine:frozenInput.executionEngine??"pi",
  // 只收集当前引擎允许的业务工具。执行时仍按原租约重新核对目录和参数。
  toolDefinitionOptions:{...frozenOptions,workbenchCapabilities:[]},
  onSelectedTool(definition,parameters){
   preparedTools.definitions.push(definition);
   preparedTools.parameters[definition.name]=parameters;
  },
 });
 const workbench:typeof assembly.tools={};
 if(options.workbenchCapabilities?.some(capability=>capability.name===chatWorkbenchPlanCapability.name)){
  workbench[chatWorkbenchPlanCapability.name]=defineWorkbenchChatTool(chatWorkbenchPlanCapability,async()=>{throw new Error("PLAN_EXECUTION_REQUIRES_ORIGINAL_TASK_LEASE");});
 }
 for (const capability of options.workbenchCapabilities ?? []) {
  if (capability.name === chatWorkbenchPlanCapability.name) continue;
  if (Object.hasOwn(assembly.tools, capability.name) || Object.hasOwn(workbench, capability.name)) throw new Error(`Workbench 能力覆盖正式工具：${capability.name}`);
  workbench[capability.name] = defineWorkbenchChatTool(capability, async () => { throw new Error("WORKBENCH_EXECUTION_REQUIRES_ORIGINAL_TASK_LEASE"); });
 }
 // 即使入口为空也必须核对冻结声明，防止装配期间清单被替换而漏验。
 const extra=await prepareChatToolDefinitions(workbench,frozenOptions);
 Object.assign(assembly.tools,workbench);
 preparedTools.definitions.push(...extra.definitions);
 Object.assign(preparedTools.parameters,extra.parameters);
 return {assembly,toolParameters:preparedTools.parameters,toolDefinitions:preparedTools.definitions,modelMessages:await prepareChatModelMessages(frozenInput.messages,assembly)};
}

/** 仅接服务端已验归属的消息/来源与快照；不从客户端输入解析权限或当前配置。 */
export async function prepareDurableChatTurn(
 ctx: RequestContext,
 input: ChatTurnInput,
 deps: AssembleChatDeps,
 skillSnapshot: ChatHostContext["skillSnapshot"],
 options: {atomicCoverGenerate?:boolean;atomicAgenticResearch?:boolean;workerScriptDraft?:boolean;workerWebRead?:boolean;workerResearch?:boolean;atomicMaterialGenerate?:boolean;atomicScriptReview?:boolean;atomicPublishPackage?:boolean;workbenchPlans?:boolean;workbenchCapabilities?:readonly WorkbenchCapability[];workbenchPlatform?:WorkbenchCapability["platforms"][number];scriptHooksGeneration?:ChatHostContext["scriptHooksGeneration"];structuredGeneration?:ChatHostContext["structuredGeneration"]} = {},
) {
 // 必须在首个 await 前复制，工具闭包也不能持有调用方可变的账号/选区对象。
 const context=structuredClone(ctx), messages=structuredClone(input.messages),chatContext=structuredClone(input.chatContext),trustedScriptSources=structuredClone(input.trustedScriptSources??[]),abortSignal=input.abortSignal, executionEngine=input.executionEngine??"pi";
 const atomicCoverGenerate=options.atomicCoverGenerate===true;
 const atomicAgenticResearch=options.atomicAgenticResearch===true;
 const workerScriptDraft=options.workerScriptDraft===true;
 const workerWebRead=options.workerWebRead===true;
 const workerResearch=options.workerResearch===true;
 const atomicPublishPackage=options.atomicPublishPackage===true;
 const atomicScriptReview=options.atomicScriptReview===true;
 const atomicMaterialGenerate=options.atomicMaterialGenerate===true;
 const structuredGeneration=structuredClone(options.structuredGeneration);
 const scriptHooksGeneration=structuredClone(options.scriptHooksGeneration);
 const workbenchCapabilities=structuredClone([...(options.workbenchCapabilities??[])]);
 requireWorkspace(context);

 const selection=chatContext.editorTarget?.owner==='wechat_article'?chatContext.editorTarget.writingContext:chatContext.creationTarget?.writingContext;
 const resolved=selection?await deps.resolveWritingContext?.(context,chatContext.projectId!,structuredClone(selection)):undefined;
 if(selection&&!resolved)throw new Error('写作资料解析端口尚未装配');
 const hostContext=validateChatHostContext({
  schemaVersion:1,chatContext:structuredClone(chatContext),...(resolved?{resolvedWritingContext:resolved}:{}),
  mediaRoute:detectCopilotMediaRoute(messages),
  positioningScratch:isScratchPositioningConversation(messages),
  trustedScriptSources:trustedScriptSources,skillSnapshot,
  ...(workerScriptDraft?{scriptDraftContext:{latestUserInstruction:latestUserText(messages)}}:{}),
 },{userId:context.userId,accountId:context.accountId??null,groupId:context.groupId,projectId:chatContext.projectId??null});
 const {runWithEffectiveSkillSnapshot}=await import("@creatoros/ai-worker");
 const prepared=await runWithEffectiveSkillSnapshot(hostContext.skillSnapshot,()=>prepareChatTurn(context,{
  messages,...(hostContext.resolvedWritingContext?{resolvedWritingContext:hostContext.resolvedWritingContext}:{}),chatContext:hostContext.chatContext,trustedScriptSources:hostContext.trustedScriptSources,executionEngine,
  abortSignal,
 },deps,{atomicCoverGenerate,atomicAgenticResearch,workerScriptDraft,workerWebRead,workerResearch,atomicMaterialGenerate,atomicScriptReview,atomicPublishPackage,workerScriptHooks:Boolean(scriptHooksGeneration),atomicPlanningThesis:true,workerStructuredNodes:Boolean(structuredGeneration),workbenchCapabilities:[...(options.workbenchPlans?[chatWorkbenchPlanCapability]:[]),...workbenchCapabilities]}));
 if(structuredGeneration && prepared.toolDefinitions.some(tool=>tool.execution==="worker.structured-node" && !hostContext.skillSnapshot.skills.some(skill=>skill.skillId===(tool.name==="review.analyze"?"review.insights":tool.name))))throw new Error("原任务缺少生成节点 Skill");
 // 返回独立副本；调用方更改待持久化对象不会改变已建立的工具闭包。
 const completeHostContext=validateChatHostContext({
  ...hostContext,...(workerResearch && prepared.assembly.researchContext?{researchContext:prepared.assembly.researchContext}:{}),...(structuredGeneration && prepared.assembly.structuredContext ? {structuredContext:prepared.assembly.structuredContext,structuredGeneration} : {}),...(prepared.assembly.scriptHooksContext ? {scriptHooksContext:prepared.assembly.scriptHooksContext,...(scriptHooksGeneration?{scriptHooksGeneration}:{})} : {}),
 },{userId:context.userId,accountId:context.accountId??null,groupId:context.groupId,projectId:hostContext.chatContext.projectId??null});
 return {...prepared,workbenchCapabilities,...(workbenchCapabilities.length?{workbenchPlatform:options.workbenchPlatform}:{}),hostContext:structuredClone(completeHostContext)};

}
