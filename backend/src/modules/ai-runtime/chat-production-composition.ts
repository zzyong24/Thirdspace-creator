import type {WorkEditorPorts} from "./work-editor-candidate";
import type {ChatWorkCreationToolPorts} from "./chat-work-creation-tool-host";
import type {Db} from "@creatoros/backend";
import {createChatHostContextReader,withChatToolAssembly} from "../ai/chat-host-context.service";
import {createChatProductionRuntime} from "./chat-production-runtime";
import {createChatCanvasToolHost} from "./chat-canvas-tool-host";
import {createChatSystemToolHost,type ChatSystemToolPorts} from './chat-system-tool-host';
import {createChatTaskToolHost} from "./chat-task-tool-host";
import {createChatWorkbenchPlanToolHost} from "./chat-workbench-plan-tool-host";
import {createChatWorkbenchCapabilityHost,type ChatWorkbenchCapabilityHost} from "./chat-workbench-capability-host";
import {createExecutionLeaseService} from "../execution/execution-lease.service";
import {createExecutionStreamService} from "../execution/execution-stream.service";
import {createChatIngestionTaskToolHost,type ChatIngestionToolPorts} from "./chat-ingestion-tool-host";
import {createChatBusinessGenerationPreparation} from "./chat-business-generation-preparation";
import {createChatTrendRead,type ChatTrendReadDeps} from "./chat-trend-read";
import {loadPositioningWorksBrief,type ContextDeps} from "./creative-context";

type TaskPorts=NonNullable<Parameters<typeof createChatTaskToolHost>[2]>;
type RequiredTaskPorts=Required<TaskPorts>;
type ProductionDeps=Parameters<typeof createChatProductionRuntime>[1];
/** 仅包含装配所需的既有业务服务，保持与 frontend ChatRuntime 结构兼容。 */
export interface ChatProductionServicePorts extends ChatIngestionToolPorts {
 resolveRedfoxCredential?:ProductionDeps["resolveRedfoxCredential"];
 resolveEveryInfraCredential?:ProductionDeps["resolveEveryInfraCredential"];
 context:ContextDeps;
 readCurrentScript?:RequiredTaskPorts["structured"]["readCurrentScript"];
 contextReaders:Parameters<typeof createChatTaskToolHost>[1];
 wakeChatCoverTask:RequiredTaskPorts["cover"]["wakeTask"];
 wakeChatResearchTask:RequiredTaskPorts["agenticResearch"]["wakeTask"];
 wakeChatPlanningTask:RequiredTaskPorts["planning"]["wakeTask"];
 wakeChatMaterialTask:RequiredTaskPorts["material"]["wakeTask"];
 prepareChatPublishTask:RequiredTaskPorts["publish"]["preparePublish"];
 wakeChatPublishTask:RequiredTaskPorts["publish"]["wakeTask"];
 prepareChatScriptReviewTask:RequiredTaskPorts["review"]["prepareReview"];
 wakeChatScriptReviewTask:RequiredTaskPorts["review"]["wakeTask"];
 prepareChatScriptDraftTask:RequiredTaskPorts["scriptDraft"]["prepareDraft"];
 wakeChatScriptDraftTask:RequiredTaskPorts["scriptDraft"]["wakeTask"];
 resolveCurrentScriptSelection?:RequiredTaskPorts["scriptPatch"]["resolveSelection"];
 prepareVideoEdit:RequiredTaskPorts["videoEdit"]["prepareVideoEdit"];
 detectTools:RequiredTaskPorts["local"]["detectTools"];
 listAuthorizedDirs:RequiredTaskPorts["local"]["listAuthorizedDirs"];
 readLocalFile:RequiredTaskPorts["localRead"]["readLocalFile"];
 decideLocalReadAccess:RequiredTaskPorts["localRead"]["decideLocalReadAccess"];
 getPositioningDiscovery:RequiredTaskPorts["structured"]["getPositioningDiscovery"];
}
export interface ChatProductionCompositionDeps {
 assistantSystem?:ChatSystemToolPorts;
 editor?:WorkEditorPorts;
 creation?:ChatWorkCreationToolPorts;
 canvas?:Parameters<typeof createChatCanvasToolHost>[1];
 externalImageStorage?:ProductionDeps["externalImageStorage"];
 entryPath:string;
 runtime:ChatProductionServicePorts;
 now?:()=>string;
 topicWorkspace?:import("./topic-business-adapter").TopicGeneratePrepareDeps["topicWorkspace"];
 assertProject:ProductionDeps["assertProject"];
 resolveModelCredential:ProductionDeps["resolveModelCredential"];
 resolveFallbackModelCredential?:ProductionDeps["resolveFallbackModelCredential"];
 prepareTaskCommit:RequiredTaskPorts["cover"]["prepareTaskCommit"];
 trend:ChatTrendReadDeps;
 webRead:ProductionDeps["webRead"];
 onError?:ProductionDeps["onError"];
 workbenchHost?:ChatWorkbenchCapabilityHost;
 resolveWorkbenchScreenshot?:ProductionDeps["resolveWorkbenchScreenshot"];
 verifyWorkbenchArtifacts?: (scope:{userId:string;accountId:string;taskId:string},refs:string[])=>Promise<boolean>;
}
/** 装配原持久聊天运行时与全部真实工具；不增加运行时或任务账本。 */
export function composeChatProduction(db:Db,deps:ChatProductionCompositionDeps){
 const chatRuntime=deps.runtime;
 const hostReader=createChatHostContextReader(db,{now:deps.now});
 const taskPorts:Parameters<typeof createChatTaskToolHost>[2]={
  webRead:true,research:true,editor:deps.editor,creation:deps.creation,
  cover:{prepareTaskCommit:deps.prepareTaskCommit,wakeTask:chatRuntime.wakeChatCoverTask},
  agenticResearch:{prepareTaskCommit:deps.prepareTaskCommit,wakeTask:chatRuntime.wakeChatResearchTask},
  planning:{prepareTaskCommit:deps.prepareTaskCommit,wakeTask:chatRuntime.wakeChatPlanningTask},
  material:{prepareTaskCommit:deps.prepareTaskCommit,wakeTask:chatRuntime.wakeChatMaterialTask},
  publish:{preparePublish:chatRuntime.prepareChatPublishTask,wakeTask:chatRuntime.wakeChatPublishTask},
  review:{prepareReview:chatRuntime.prepareChatScriptReviewTask,wakeTask:chatRuntime.wakeChatScriptReviewTask},
  scriptDraft:{readCurrentScript:chatRuntime.readCurrentScript,prepareDraft:chatRuntime.prepareChatScriptDraftTask,wakeTask:chatRuntime.wakeChatScriptDraftTask},
  scriptPatch:{resolveSelection:(c,input)=>chatRuntime.resolveCurrentScriptSelection!(c,input)},
  videoEdit:{prepareVideoEdit:chatRuntime.prepareVideoEdit},
  local:{detectTools:chatRuntime.detectTools,listAuthorizedDirs:chatRuntime.listAuthorizedDirs},
  localRead:{readLocalFile:chatRuntime.readLocalFile,decideLocalReadAccess:chatRuntime.decideLocalReadAccess},
  structured:{
    readCurrentScript:chatRuntime.readCurrentScript,
    business:createChatBusinessGenerationPreparation({
      ...chatRuntime.context,
      topicWorkspace:deps.topicWorkspace,
      sourceReader:{listEnabledSources:deps.trend.listEnabledSources},
      now:deps.now,
      async assertProject(c,id){await deps.assertProject(c,id);},
      readTrend:createChatTrendRead(deps.trend),
    }),
    readWorks:(c,limit)=>loadPositioningWorksBrief(c,chatRuntime.context.positioningWorks,limit),
    getPositioningDiscovery:(c,id)=>chatRuntime.getPositioningDiscovery(c,id),
  },
 };
 const planTools=createChatWorkbenchPlanToolHost(db,{verifyArtifacts:deps.verifyWorkbenchArtifacts});
 const leases=createExecutionLeaseService(db,{now:deps.now});
 const workbenchProgress=createExecutionStreamService(db,{now:deps.now});
 const workbenchTools=deps.workbenchHost?createChatWorkbenchCapabilityHost(deps.workbenchHost,ref=>leases.withLease(ref,"admission",async({task,context})=>({userId:context.userId,accountId:context.accountId!,taskId:task.id,attempt:task.attempt,fenceToken:task.fenceToken!,leaseId:task.leaseOwner!})),(ref,callId,progress)=>workbenchProgress.appendWorkbenchProgress(ref,callId,progress)):null;
 const durable=createChatProductionRuntime(db,{
  resolveRedfoxCredential:chatRuntime.resolveRedfoxCredential,
  resolveEveryInfraCredential:chatRuntime.resolveEveryInfraCredential,
  entryPath:deps.entryPath,workerId:`chat-worker-${process.pid}`,
  budget:{maxCalls:48,maxTokens:1000000,deadlineMs:600000},modelConcurrency:2,
  assertProject:deps.assertProject,
  resolveModelCredential:deps.resolveModelCredential,
  resolveFallbackModelCredential:deps.resolveFallbackModelCredential,
  resolveTools:(c,input,ref,signal)=>withChatToolAssembly(hostReader,ref,signal,async reader=>{
    const taskTools=createChatTaskToolHost(reader,chatRuntime.contextReaders,taskPorts);
    const ingestionTools=createChatIngestionTaskToolHost(reader,chatRuntime);
    const canvasTools=deps.canvas?createChatCanvasToolHost(reader,deps.canvas):null;
    const systemTools=deps.assistantSystem?createChatSystemToolHost(reader,deps.assistantSystem):null;
    return Object.assign({},
      await taskTools(c,input,ref,signal),
      await ingestionTools(c,input,ref,signal),
      await planTools(c,input,ref,signal),
      workbenchTools?await workbenchTools(c,input,ref,signal):{},
      canvasTools?await canvasTools(c,input,ref,signal):{},
      systemTools?await systemTools(c,input,ref,signal):{},
    );
  }),
  webRead:deps.webRead,externalImageStorage:deps.externalImageStorage,
  resolveWorkbenchScreenshot:deps.resolveWorkbenchScreenshot,
  onError:deps.onError,

 });
 // 提交准备与执行解析共用同一装配对象；未注入时没有可冻结的生产能力。
 return Object.assign(durable,{workbenchHost:deps.workbenchHost});
}
