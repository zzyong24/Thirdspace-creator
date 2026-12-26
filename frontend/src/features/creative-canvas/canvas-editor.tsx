"use client";
import {layoutScale} from "@/lib/layout-scale";
import {assetGenerationFailureMessage} from '@creatoros/contract/provider-error-detail';
import {Dialog,DialogContent,DialogHeader,DialogTitle,DialogDescription,DialogFooter} from "@/components/ui/dialog";
import {Button} from "@/components/ui/button";
import {AssetPicker} from "@/components/media/asset-picker";
import {assetChoice,mediaIdentity} from "@/components/media/asset-picker.types";
import {useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState} from "react";
import {useRouter} from "next/navigation";
import Link from "next/link";
import {ArrowLeft,ArrowRight,BookOpen,Check,FileText,FolderOpen,Hand,ImagePlus,Layers3,Maximize2,Minus,Plus,Save,Settings2,} from "lucide-react";
import {canvasMaterialSelectionResource,visualAspectRatios,type CanvasDocument,type CanvasNode,type CanvasVisualGroup,type VisualTemplate,type CreativeCanvasResource} from "@creatoros/contract";
import {useCreationWorkspace,useCreationScope,creationScopeKey,readCreationScope} from "@/lib/creation-workspace-scope";
import {createTaskViewReader,isActiveView,type LinkRow,type TaskView} from "./canvas-task-views";
import {describeUserError} from "@/lib/ai-error-humanize";
import {CanvasWorkContext} from "./work-canvas-context";
import {openCopilotLocally} from "@/lib/copilot-navigation";
import {copilotDeepLink} from "@/features/copilot/copilot-deeplink";
import {useAccountsChanged,type AccountChangeDetail} from "@/lib/account-events";
import {InfiniteCanvas} from "./infinite-canvas";
import {InfiniteCanvasNode,MediaPreview,defaultSize} from "./infinite-canvas-node";
import {InfiniteCanvasConnections} from "./infinite-canvas-connections";
import {CanvasAssetPicker} from "./canvas-asset-picker";
import {CanvasTemplateLibrary} from "./canvas-template-library";
import {coverAspectRatioLabel} from "./cover-aspect-ratio-labels";
import {createTemplatePlan,pruneVisualGroups,type TemplatePlanInput} from "./canvas-template-plan";
import {CanvasVisualGroups,type MaterialSelection,type MaterialTarget} from "./canvas-visual-groups";

// 只有预约时最多补查三轮。读取连续失败三次后也要停下，等待手动核对。
const MAX_TASK_RECHECKS = 3;

function canRecheckTaskRead(cause: unknown) {
 const status = cause && typeof cause === "object" && "status" in cause ? Number(cause.status) : 0;
 return !status || status >= 500 || status === 408 || status === 429;
}

type Viewport={x:number;y:number;zoom:number};

type AssetOption={id:string;name:string;assetType:string;currentFileId:string};
type ProjectOption={id:string;title:string};
type ProposalRow={id:string;baseRevision:number;status:string;operations:Array<{type:string;operationId:string;[key:string]:unknown}>;expiresAt:string};
type Mode="text_to_image"|"image_to_image"|"text_to_video"|"image_to_video";
type Capability={mode:Mode;available:boolean;model:string|null;reason:string|null;aspectRatios?:string[]};

const viewportKey=(canvas:CreativeCanvasResource)=>`creatoros:canvas-viewport:${canvas.userId}:${canvas.groupId??canvas.accountId}:${canvas.id}`;
function readViewport(canvas:CreativeCanvasResource):Viewport{
 try{const raw=localStorage.getItem(viewportKey(canvas));if(raw){const value=JSON.parse(raw) as Viewport;if(Number.isFinite(value.x)&&Number.isFinite(value.y)&&Number.isFinite(value.zoom)&&value.zoom>=0.05&&value.zoom<=4)return value;}}catch{}
 return canvas.document.viewport;
}
function errorText(error:unknown){const message=error instanceof Error?error.message:"";if(message.includes("HttpTransport: 400"))return "画布内容暂时无法保存，请撤销最近改动后重试。";if(message==="画布不存在"||message.includes("HttpTransport: 404"))return "画布不存在或当前账号无权访问。";if(message.includes("HttpTransport: 409"))return "画布已在其他窗口更新，请重新载入后继续。";if(message.startsWith("HttpTransport:"))return "操作暂时未完成，请重试。";return describeUserError(error,"操作失败，请重试。");}
// SEMANTIC_BOUNDARY_ALLOW: 只核对已保存连线与明确输入的机械身份，不匹配素材语义。
function referenceFingerprint(document:CanvasDocument,edge:CanvasDocument["edges"][number]):string|null{
 const target=document.nodes.find(node=>node.id===edge.target);
 if(!target||(target.type!=="image_generation"&&target.type!=="video_generation"))return null;
 return JSON.stringify([edge.id,edge.source,edge.target,target.type,target.mode,target.referenceAssetId??null,target.referenceFileId??null]);
}

export function CanvasEditor({canvasId}:{canvasId:string}){const scope=useCreationScope();return <ScopedCanvasEditor key={`${creationScopeKey(scope)}:${canvasId}`} canvasId={canvasId}/>;}
function ScopedCanvasEditor({canvasId}:{canvasId:string}){
 const workspace=useCreationWorkspace(useCreationScope()),client=workspace.client,workspaceKey=creationScopeKey(workspace.scope);
 // 历史画布保留原account出处；组内授权归属按真实group核对，旧账号入口才比account。
 function ownsCanvas(value:CreativeCanvasResource){return value.id===canvasId&&(workspace.scope.groupId?(value.groupId??null)===workspace.scope.groupId:value.accountId===workspace.scope.accountId);}
 function isCurrentEpoch(epoch:number){return epoch===epochRef.current&&creationScopeKey(readCreationScope())===workspaceKey&&!workspace.signal.aborted;}
 const router=useRouter();
 const [canvas,setCanvas]=useState<CreativeCanvasResource|null>(null),[doc,setDoc]=useState<CanvasDocument|null>(null),[selectedId,setSelectedId]=useState<string|null>(null),[selectedIds,setSelectedIds]=useState<Set<string>>(new Set());
 const [loading,setLoading]=useState(true),[error,setError]=useState(""),[resourceError,setResourceError]=useState(""),[saveState,setSaveState]=useState<"saved"|"dirty"|"saving"|"conflict"|"error">("saved");
 const [assets,setAssets]=useState<AssetOption[]>([]),[assetPage,setAssetPage]=useState(1),[assetsHasMore,setAssetsHasMore]=useState(false),[loadingAssets,setLoadingAssets]=useState(false),[projects,setProjects]=useState<ProjectOption[]>([]),[links,setLinks]=useState<LinkRow[]>([]),[taskViews,setTaskViews]=useState<Record<string,TaskView>>({});
 const [showTemplates,setShowTemplates]=useState(false),[showGroups,setShowGroups]=useState(false),[templateRatio,setTemplateRatio]=useState("3:4"),[busyGroup,setBusyGroup]=useState<string|null>(null),[busyPublishing,setBusyPublishing]=useState(false);
 const publishingAttempt=useRef<{payload:string;id:string}|null>(null);
 const [retainPending,setRetainPending]=useState<{taskId:string;assetId:string;inputRevision:number;ack:boolean;accountId:string|null;groupId?:string|null}|null>(null);
 const [regenerateNode,setRegenerateNode]=useState<string|null>(null),[tasksLoaded,setTasksLoaded]=useState(false);
 const [needsRecheck,setNeedsRecheck]=useState(false);
 const hasActiveTask=useMemo(()=>Object.values(taskViews).some(isActiveView),[taskViews]);
 const submittingRef=useRef(false);
 const resolvedReferences=useRef(new Set<string>());
 const legacyReferencesRef=useRef(new Set<string>()),[legacyReferences,setLegacyReferences]=useState(new Set<string>());
 const [proposals,setProposals]=useState<ProposalRow[]>([]);
 const [capabilities,setCapabilities]=useState<Capability[]>([]);
 const [attachedResults,setAttachedResults]=useState<Record<string,string>>({});
 const [retainedResults,setRetainedResults]=useState<Record<string,true>>({}),[resultLinkError,setResultLinkError]=useState<Record<string,string>>({}),[busyNode,setBusyNode]=useState<string|null>(null),[busyResult,setBusyResult]=useState<string|null>(null),[navigating,setNavigating]=useState(false),[showArchiveConfirm,setShowArchiveConfirm]=useState(false),[showAssets,setShowAssets]=useState(false),[showInspector,setShowInspector]=useState(false),[viewport,setViewport]=useState<Viewport>({x:0,y:0,zoom:1}),[zoomPercent,setZoomPercent]=useState(100),[contextPoint,setContextPoint]=useState<{x:number;y:number;clientX:number;clientY:number}|null>(null);
 const [tool,setTool]=useState<"select"|"pan">("select"),[selectionRect,setSelectionRect]=useState<{x:number;y:number;width:number;height:number}|null>(null),[connecting,setConnecting]=useState<{sourceId:string;point:{x:number;y:number}}|null>(null),[selectedEdgeId,setSelectedEdgeId]=useState<string|null>(null),[interacting,setInteracting]=useState(false);
 const docRef=useRef<CanvasDocument|null>(null),savedDocRef=useRef<CanvasDocument|null>(null),titleRef=useRef(""),savedTitleRef=useRef(""),projectIdRef=useRef<string|null>(null),savedProjectIdRef=useRef<string|null>(null),revisionRef=useRef(0),savePromiseRef=useRef<Promise<number>|null>(null),pollingRef=useRef<Promise<void>|null>(null),proposalPollingRef=useRef(false),epochRef=useRef(0),attemptsRef=useRef(new Map<string,{attemptId:string;inputRevision:number}>()),interactionCleanupRef=useRef<(()=>void)|null>(null),accountRef=useRef<string|null>(workspace.scope.accountId),flowRootRef=useRef<HTMLDivElement|null>(null),viewportRef=useRef<Viewport>({x:0,y:0,zoom:1}),selectedIdsRef=useRef(new Set<string>());
 const [undo,setUndo]=useState<CanvasDocument[]>([]),[redo,setRedo]=useState<CanvasDocument[]>([]);
 const selected=doc?.nodes.find(node=>node.id===selectedId)??null;
 const selectedVisualGroup=selected?.type==="image_generation"?doc?.visualGroups?.find(group=>group.pageOrder.includes(selected.id)):undefined;
 useAccountsChanged(useCallback((detail:AccountChangeDetail)=>{if(creationScopeKey(readCreationScope())===workspaceKey)return;epochRef.current++;accountRef.current=null;interactionCleanupRef.current?.();docRef.current=null;savedDocRef.current=null;setCanvas(null);setDoc(null);setAssets([]);setProjects([]);setLinks([]);setTaskViews({});setNeedsRecheck(false);setAttachedResults({});setLoading(true);setSelectedIds(new Set());if(!detail?.routeRefreshScheduled)router.replace("/canvases");},[router,workspaceKey]));
 const changeDoc=useCallback((next:CanvasDocument,record=true)=>{
  next=pruneVisualGroups(next);const previous=docRef.current;if(record&&previous){setUndo(items=>[...items.slice(-29),previous]);setRedo([]);}
  docRef.current=next;setDoc(next);setSaveState("dirty");
 },[]);
 function rememberAttempts(){try{localStorage.setItem(`creatoros-canvas-submission:${workspaceKey}:${canvasId}`,JSON.stringify([...attemptsRef.current]));}catch{}}
 function restoreReferences(document:CanvasDocument){
  const resolved=new Set<string>(),legacy=new Set<string>();
  try{const value=JSON.parse(localStorage.getItem(`creatoros-canvas-references:${workspaceKey}:${canvasId}`)??'null');
   const legacyIds=Array.isArray(value)?value:value?.schema==='canvas-reference-choices/v1'&&Array.isArray(value.legacy)?value.legacy:[];
   const fingerprints=new Set<unknown>(value?.schema==='canvas-reference-choices/v1'&&Array.isArray(value.resolved)?value.resolved:[]);
   for(const edge of document.edges){if(legacyIds.includes(edge.id)){legacy.add(edge.id);resolved.add(edge.id);}else{const fingerprint=referenceFingerprint(document,edge);if(fingerprint&&fingerprints.has(fingerprint))resolved.add(edge.id);}}
  }catch{/* 损坏的浏览器标记不是正式输入，仍按真实画布读取。 */}
  resolvedReferences.current=resolved;legacyReferencesRef.current=legacy;setLegacyReferences(legacy);
 }
 function rememberReferences(document:CanvasDocument,resolved:Set<string>,legacy:Set<string>,revision:number){
  const fingerprints=document.edges.filter(edge=>resolved.has(edge.id)&&!legacy.has(edge.id)).map(edge=>referenceFingerprint(document,edge)).filter((value):value is string=>value!==null);
  try{localStorage.setItem(`creatoros-canvas-references:${workspaceKey}:${canvasId}`,JSON.stringify({schema:'canvas-reference-choices/v1',revision,resolved:fingerprints,legacy:document.edges.filter(edge=>legacy.has(edge.id)).map(edge=>edge.id)}));}catch{}
 }
 useEffect(()=>{try{attemptsRef.current=new Map(JSON.parse(localStorage.getItem(`creatoros-canvas-submission:${workspaceKey}:${canvasId}`)??'[]'));}catch{attemptsRef.current.clear();}},[workspaceKey,canvasId]);
 const inspectedLinks=useRef(new Set<string>());
 // 只记预览需求，不留文件证明。刷新仍从当次清单核对原任务和精确文件。
 const displayedLinks=useRef(new Set<string>());
 const groupChoices=useRef<Readonly<Record<string,string>>>({});
 const onGroupChoicesChange=useCallback((choices:Readonly<Record<string,string>>)=>{
  groupChoices.current=choices;
 },[]);
 const focusQueued=useRef(false);
 const pendingSubmissions=useRef(new Map<string,number>());
 const failedTaskReads=useRef(0);
 const [taskReadError,setTaskReadError]=useState("");
 const [visible,setVisible]=useState(()=>typeof document==="undefined"||!document.hidden);
 const refreshTasks=useCallback(async(reason:"changed"|"poll"|"focus"|LinkRow="changed")=>{
  const epoch=epochRef.current;
  if(!isCurrentEpoch(epoch))return;
  // 定时器不排队。用户动作需要在当前读取之后再读一次，不能被慢轮询吞掉。
  if(reason==="focus"&&pollingRef.current){
   if(focusQueued.current)return;
   focusQueued.current=true;
   try{await pollingRef.current;}finally{focusQueued.current=false;}
   if(!isCurrentEpoch(epoch)||document.hidden)return;
  }
  while(pollingRef.current){
   if(reason==="poll"||reason==="focus")return;
   await pollingRef.current;
   if(!isCurrentEpoch(epoch))return;
  }
  const refresh=async()=>{
   const read=createTaskViewReader(client,canvasId,()=>assertLive(epoch),errorText);
   if(typeof reason==="object"){
    const {taskId}=reason;
    if(!taskId)return;
    try{
     const value=await read(reason,"inspect");
     if(!isCurrentEpoch(epoch))return;
     inspectedLinks.current.add(reason.id);
     setTaskViews(old=>({...old,[taskId]:value}));
    }catch(cause){
     if(!isCurrentEpoch(epoch))return;
     setTaskViews(old=>{const next={...old};delete next[taskId];return next;});
     setTaskReadError(errorText(cause));
     if(canRecheckTaskRead(cause))setNeedsRecheck(++failedTaskReads.current<MAX_TASK_RECHECKS);
    }
    return;
   }
   try{
    const rows=await client.listCanvasNodeTasks({params:{canvasId},query:{includeTaskSummary:true},body:undefined}) as unknown as LinkRow[];
    if(!isCurrentEpoch(epoch))return;
    const entries:Array<readonly [string,TaskView]>=[];
    const handled=new Set<string>();
    let retryableFailure=false;
    for(let offset=0;offset<rows.length;offset+=8){
     const batch=await Promise.all(rows.slice(offset,offset+8).map(async(row,index)=>{
      if(row.canvasId!==canvasId)throw Error("画布任务归属不符");
      if(!row.taskId)return null;
      if(handled.has(row.taskId))throw Error("画布任务重复关联，请核对生成记录");
      handled.add(row.taskId);
      const preview=offset+index<40||inspectedLinks.current.has(row.id)
       ||displayedLinks.current.has(row.id)||groupChoices.current[row.nodeId]===row.taskId;
      try{
       return [row.taskId,await read(row,preview?"preview":"summary")] as const;
      }catch(cause){
       if(canRecheckTaskRead(cause))retryableFailure=true;
       return [row.taskId,{selection:null,status:"读取失败",error:errorText(cause),assetId:null,resultId:null,
        aspectRatio:null,referenceAssetId:null,prompt:null,mode:null}] as const;
      }
     }));
     if(!isCurrentEpoch(epoch))return;
     for(const item of batch)if(item)entries.push(item);
    }
    // 只保存本轮仍未关联的预约。聚焦或其他任务的刷新不重置已用完的预算。
    const pending=new Map<string,number>();
    let checking=false,unconfirmed=false;
    for(const row of rows){
     if(row.taskId)continue;
     const previous=pendingSubmissions.current.get(row.id);
     const checks=previous!==undefined&&reason==="poll"
      ? Math.min(previous+1,MAX_TASK_RECHECKS) : previous??0;
     pending.set(row.id,checks);
     if(checks<MAX_TASK_RECHECKS)checking=true;
     else unconfirmed=true;
    }
    pendingSubmissions.current=pending;
    // 旧端点的单任务读取也计入同一轮失败预算，不能按清单行数消耗。
    failedTaskReads.current=retryableFailure ? failedTaskReads.current+1 : 0;
    setLinks(rows);setTasksLoaded(true);setTaskViews(Object.fromEntries(entries));
    setNeedsRecheck(checking||(retryableFailure&&failedTaskReads.current<MAX_TASK_RECHECKS));
    setTaskReadError(entries.some(([,value])=>value.status==="读取失败")?"部分任务暂时无法读取。":
     unconfirmed?"仍有提交未取得回执，请重新读取任务核对。":"");
    for(const row of rows)if(row.taskId&&attemptsRef.current.get(row.nodeId)?.attemptId===row.attemptId)attemptsRef.current.delete(row.nodeId);
    rememberAttempts();
   }catch(cause){
    if(!isCurrentEpoch(epoch))return;
    setLinks([]);setTasksLoaded(false);setTaskViews({});setTaskReadError(errorText(cause));
    // 提交回执已经到达、首轮清单尚未读到时也可能瞬断，不能依赖上轮是否活动。
    if(!canRecheckTaskRead(cause)){
     inspectedLinks.current.clear();displayedLinks.current.clear();pendingSubmissions.current.clear();setNeedsRecheck(false);
    }else setNeedsRecheck(++failedTaskReads.current<MAX_TASK_RECHECKS);
   }
  };
  const request=refresh();
  pollingRef.current=request;
  try{await request;}finally{if(pollingRef.current===request)pollingRef.current=null;}
 },[canvasId,workspace]);
 const refreshProposals=useCallback(async()=>{if(proposalPollingRef.current)return;proposalPollingRef.current=true;const epoch=epochRef.current;try{const rows=await client.listCanvasProposals({params:{canvasId},query:undefined,body:undefined});if(isCurrentEpoch(epoch))setProposals(rows as unknown as ProposalRow[]);}catch(e){if(isCurrentEpoch(epoch))setError(errorText(e));}finally{proposalPollingRef.current=false;}},[canvasId,workspace]);
 useEffect(()=>{let live=true;accountRef.current=workspace.scope.accountId;epochRef.current+=1;const epoch=epochRef.current,current=()=>live&&isCurrentEpoch(epoch);queueMicrotask(()=>{if(current()){setLoading(true);setError("");setResourceError("");}});
  void client.getCanvas({params:{canvasId},query:undefined,body:undefined}).then(response=>{if(!current())return;if(!ownsCanvas(response))throw Error("画布不属于当前工作区，请回到原工作区核对。");const view=readViewport(response);viewportRef.current=view;setViewport(view);setZoomPercent(Math.round(view.zoom*100));restoreReferences(response.document);setCanvas(response);setDoc(response.document);docRef.current=response.document;savedDocRef.current=response.document;titleRef.current=response.title;savedTitleRef.current=response.title;projectIdRef.current=response.projectId;savedProjectIdRef.current=response.projectId;revisionRef.current=response.revision;setLoading(false);void refreshTasks();void refreshProposals();if(response.projectId)void client.getProject({params:{projectId:response.projectId},query:undefined,body:undefined}).then(project=>{if(current())setProjects(items=>items.some(item=>item.id===project.id)?items:[...items,{id:project.id,title:project.title}]);}).catch(()=>{});}).catch(e=>{if(current()){setResourceError(errorText(e));setLoading(false);}});
  void client.listAssets({params:undefined,query:{page:1,pageSize:100},body:undefined}).then(response=>{if(current()){const rows=response as unknown as AssetOption[];setAssets(rows.filter(item=>item.assetType==="image"||item.assetType==="video").map(item=>({id:item.id,name:item.name,assetType:item.assetType,currentFileId:item.currentFileId})));setAssetPage(1);setAssetsHasMore(rows.length===100);}}).catch(e=>{if(current())setError(`素材列表读取失败：${errorText(e)}`);});
  void client.listProjects({params:undefined,query:{page:1,pageSize:100},body:undefined}).then(response=>{if(current())setProjects(existing=>{const rows=(response as unknown as ProjectOption[]).map(item=>({id:item.id,title:item.title}));const known=new Set(rows.map(item=>item.id));return [...rows,...existing.filter(item=>!known.has(item.id))];});}).catch(e=>{if(current())setError(`项目列表读取失败：${errorText(e)}`);});
  void client.getCanvasGenerationCapabilities({params:undefined,query:undefined,body:undefined}).then(response=>{if(current())setCapabilities(response.modes);}).catch(e=>{if(current())setError(`模型能力读取失败：${errorText(e)}`);});
  return()=>{live=false;epochRef.current+=1;interactionCleanupRef.current?.();};
 },[canvasId,refreshTasks,refreshProposals,workspace]);
 useEffect(()=>{const projectId=canvas?.projectId;if(!projectId)return;let live=true;
  void (async()=>{const found:Record<string,string>={};for(let page=1;live&&page<=100;page++){
   const rows=await client.listMaterialLinks({params:undefined,query:{projectId,page,pageSize:100},body:undefined}) as unknown as Array<{entityType:string;entityId:string}>;
   for(const row of rows)if(row.entityType==="asset")found[row.entityId]=projectId;
   if(rows.length<100)break;
  }if(live)setAttachedResults(items=>({...items,...found}));})().catch(e=>{if(live)setError(`项目用料读取失败：${errorText(e)}`);});
  return()=>{live=false;};
 },[canvas?.projectId]);
 const canvasAccountId=canvas?.accountId;
 useEffect(()=>{let live=true;if(!canvas)return;queueMicrotask(()=>{if(!live)return;try{const value=JSON.parse(localStorage.getItem(`creatoros-canvas-retain:${workspaceKey}:${canvasId}`)??"null");if(value&&(value.groupId??null)===workspace.scope.groupId&&value.accountId===workspace.scope.accountId&&typeof value.taskId==='string'&&typeof value.assetId==='string'&&Number.isInteger(value.inputRevision))setRetainPending({...value,ack:value.ack===true});}catch{}});return()=>{live=false;};},[canvasId,canvasAccountId,workspaceKey]);
 function rememberRetain(value:typeof retainPending){setRetainPending(value);try{const key=`creatoros-canvas-retain:${workspaceKey}:${canvasId}`;if(value)localStorage.setItem(key,JSON.stringify(value));else localStorage.removeItem(key);}catch{setError("浏览器存储不可用，原保留请求仍在本窗口，离开前请核对结果。");}}
 function assertLive(epoch:number){workspace.assertCurrent();if(!isCurrentEpoch(epoch)||(!workspace.scope.groupId&&!accountRef.current))throw Error("页面或账号已变化，请回到原账号继续");}
 async function loadMoreAssets(){if(loadingAssets||!assetsHasMore)return;setLoadingAssets(true);const epoch=epochRef.current;try{const page=assetPage+1,response=await client.listAssets({params:undefined,query:{page,pageSize:100},body:undefined});assertLive(epoch);const rows=response as unknown as AssetOption[];setAssets(items=>{const known=new Set(items.map(item=>item.id));return [...items,...rows.filter(item=>(item.assetType==="image"||item.assetType==="video")&&!known.has(item.id)).map(item=>({id:item.id,name:item.name,assetType:item.assetType,currentFileId:item.currentFileId}))];});setAssetPage(page);setAssetsHasMore(rows.length===100);}catch(e){if(isCurrentEpoch(epoch))setError(`素材列表读取失败：${errorText(e)}`);}finally{if(isCurrentEpoch(epoch))setLoadingAssets(false);}}
 useEffect(()=>{
  function onFocus(){
   if(document.hidden||!docRef.current)return;
   void refreshTasks("focus");void refreshProposals();
  }
  function onVisibility(){
   setVisible(!document.hidden);
   if(!document.hidden)onFocus();
  }
  window.addEventListener("focus",onFocus);
  document.addEventListener("visibilitychange",onVisibility);
  return()=>{
   window.removeEventListener("focus",onFocus);
   document.removeEventListener("visibilitychange",onVisibility);
  };
 },[refreshProposals,refreshTasks]);
 useEffect(()=>{
  if((!hasActiveTask&&!needsRecheck)||!visible)return;
  const timer=setInterval(()=>void refreshTasks("poll"),5000);
  return()=>clearInterval(timer);
 },[hasActiveTask,needsRecheck,visible,refreshTasks]);
 const saveNow=useCallback(()=>{
  if(savePromiseRef.current)return savePromiseRef.current;
  const epoch=epochRef.current,account=accountRef.current;
  const run=async()=>{
   if(!workspace.scope.groupId&&!account)throw Error("请先选择账号组或账号");
   while(docRef.current&&(docRef.current!==savedDocRef.current||docRef.current.nodes.some(node=>!node.size)||titleRef.current!==savedTitleRef.current||projectIdRef.current!==savedProjectIdRef.current)){
    assertLive(epoch);const source=docRef.current,snapshot=source.nodes.some(node=>!node.size)?{...source,nodes:source.nodes.map(node=>node.size?node:{...node,size:defaultSize(node.type)})}:source,titleSnapshot=titleRef.current,title=titleSnapshot.trim(),projectId=projectIdRef.current;
    if(snapshot!==source){docRef.current=snapshot;setDoc(snapshot);}
    if(!title){const message="请填写画布标题";setError(message);setSaveState("dirty");throw new Error(message);}
    const resolvedSnapshot=new Set(resolvedReferences.current),legacySnapshot=new Set(legacyReferencesRef.current);
    setSaveState("saving");
    try{const response=await client.saveCanvas({params:{canvasId},query:undefined,body:{expectedRevision:revisionRef.current,document:snapshot,title,projectId}});
     assertLive(epoch);if(!ownsCanvas(response))throw Error("保存回执不属于当前画布，原请求和版本保留。");rememberReferences(snapshot,resolvedSnapshot,legacySnapshot,response.revision);revisionRef.current=response.revision;savedDocRef.current=snapshot;savedTitleRef.current=titleSnapshot;savedProjectIdRef.current=projectId;
     if(docRef.current===snapshot){docRef.current=response.document;savedDocRef.current=response.document;setDoc(response.document);}
     setCanvas({...response,title:titleRef.current,projectId:projectIdRef.current});setError("");
    }catch(e){if(isCurrentEpoch(epoch)){const message=errorText(e);setError(message);setSaveState(message.includes("其他窗口")?"conflict":"error");}throw e;}
   }
   assertLive(epoch);setSaveState("saved");return revisionRef.current;
  };
  const pending=run().finally(()=>{savePromiseRef.current=null;});
  savePromiseRef.current=pending;return pending;
 },[canvasId,workspace]);
 useEffect(()=>{if(saveState!=="dirty"||interacting)return;const timer=setTimeout(()=>{void saveNow().catch(()=>{});},1200);return()=>clearTimeout(timer);},[doc,saveState,interacting,saveNow]);
 useEffect(()=>{const onBeforeUnload=(event:BeforeUnloadEvent)=>{if(saveState==="dirty"||saveState==="saving"||saveState==="conflict"||saveState==="error"){event.preventDefault();event.returnValue="";}};window.addEventListener("beforeunload",onBeforeUnload);return()=>window.removeEventListener("beforeunload",onBeforeUnload);},[saveState]);
 const linksByNode=useMemo(()=>{
  const grouped=new Map<string,LinkRow[]>();
  for(const link of links){
   const bucket=grouped.get(link.nodeId);
   if(bucket)bucket.push(link);else grouped.set(link.nodeId,[link]);
  }
  return grouped;
 },[links]);
 const latestResults=useMemo(()=>{const values=new Map<string,import("./infinite-canvas-node").CanvasResult>();for(const row of [...links].sort((a,b)=>b.createdAt.localeCompare(a.createdAt)||b.id.localeCompare(a.id))){if(!row.taskId)continue;const selection=taskViews[row.taskId]?.selection;if(selection?.status!=="available"||values.has(row.nodeId))continue;const assetId=selection.file.assetId;values.set(row.nodeId,{generationLinkId:row.id,fileId:selection.file.assetFileId,checksum:selection.checksum,assetId,taskId:row.taskId,inputRevision:row.inputRevision,createdAt:row.createdAt,status:selection.phase==="confirmed"?"succeeded":"awaiting_confirmation",attached:Boolean(canvas?.projectId&&attachedResults[assetId]===canvas.projectId),isPreviousVersion:row.inputRevision<(canvas?.revision??0),requestedAspectRatio:taskViews[row.taskId]?.aspectRatio??undefined});}return values;},[links,taskViews,attachedResults,canvas]);
 useLayoutEffect(()=>{
  if(!tasksLoaded)return;
  const visible=new Set<string>();
  for(const node of docRef.current?.nodes??[]){
   const preview=latestResults.get(node.id);
   if(preview)visible.add(preview.generationLinkId);
  }
  displayedLinks.current=visible;
 },[latestResults,tasksLoaded]);
 function hasGeneratedResult(nodeId:string){return latestResults.has(nodeId)||links.some(row=>row.nodeId===nodeId&&row.taskId&&['succeeded','awaiting_confirmation'].includes(taskViews[row.taskId]?.status??''));}
 function generationState(nodeId:string):string|null {
  if(busyNode===nodeId)return "提交中…";
  if(attemptsRef.current.has(nodeId))return "提交待核对";
  if(!tasksLoaded)return "状态读取中…";
  for(const row of linksByNode.get(nodeId)??[]){
   if(!row.taskId)return "提交待核对";
   const task=taskViews[row.taskId],status=task?.runtimeStatus??task?.status;
   if(status==="queued"||status==="reserved")return "排队中…";
   if(status==="running"||status==="retry_wait")return "生成中…";
   if(status==="unknown_result"||status==="waiting_user"||status==="paused"||status==="blocked")return "生成已暂停";
   if(!status||!["succeeded","awaiting_confirmation","failed","partial","cancelled"].includes(status))return "任务待核对";
  }
  return null;
 }
 function generationNotice(nodeId:string):{message:string;row:LinkRow}|null {
  const row=linksByNode.get(nodeId)?.find(link=>link.taskId);
  if(!row?.taskId)return null;
  const task=taskViews[row.taskId],status=task?.runtimeStatus??task?.status;
  if(status==='unknown_result')return {message:assetGenerationFailureMessage(task?.errorCode)??assetGenerationFailureMessage('ASSET_RESULT_UNKNOWN')!,row};
  if(['failed','waiting_user','paused','blocked'].includes(status??''))return {message:assetGenerationFailureMessage(task?.errorCode)??describeUserError(task?.errorCode==='AI_CREDIT_EXHAUSTED'?task.errorCode:task?.error??'', '生成任务已停止，请核对原任务提示后处理。'),row};
  return null;
 }
 // 用户连线只填默认参考；不作语义匹配，不确认候选，不覆盖手选输入。
 useEffect(()=>{
  const current=docRef.current;if(!current)return;let changed=false;
  const nodes=current.nodes.map(target=>{
   if(target.type!=="image_generation"&&target.type!=="video_generation")return target;
   if(target.referenceAssetId){for(const edge of current.edges.filter(edge=>edge.target===target.id))resolvedReferences.current.add(edge.id);return target;}
   for(const edge of current.edges.filter(edge=>edge.target===target.id)){
    if(resolvedReferences.current.has(edge.id))continue;
    const source=current.nodes.find(node=>node.id===edge.source);
    const result=source?.type==="image_generation"?latestResults.get(source.id):undefined;
    const reference=source?.type==="image"&&source.fileId?{assetId:source.assetId,fileId:source.fileId}:result?{assetId:result.assetId,fileId:result.fileId}:null;
    if(!reference)continue;resolvedReferences.current.add(edge.id);changed=true;
    return {...target,mode:target.type==="image_generation"?"image_to_image" as const:"image_to_video" as const,referenceAssetId:reference.assetId,referenceFileId:reference.fileId,...(target.type==="video_generation"?{aspectRatio:undefined}:{})};
   }
   return target;
  });
  if(changed)changeDoc({...current,nodes});
 },[doc,latestResults,changeDoc]);
 function worldPoint(clientX:number,clientY:number){const rect=flowRootRef.current?.getBoundingClientRect(),view=viewportRef.current;if(!rect)return {x:0,y:0};return {x:Math.round((clientX-rect.left-view.x)/view.zoom),y:Math.round((clientY-rect.top-view.y)/view.zoom)};}
 function viewportCenter(){const rect=flowRootRef.current?.getBoundingClientRect();return rect?worldPoint(rect.left+rect.width/2,rect.top+rect.height/2):{x:0,y:0};}
 function addNode(type:CanvasNode["type"],asset?:AssetOption,position?:{x:number;y:number}){if(!doc||!canvas||!ownsCanvas(canvas)||!isCurrentEpoch(epochRef.current))return;
  const start=position??viewportCenter(),size=defaultSize(type),base={x:position?.x??Math.round(start.x-size.width/2),y:position?.y??Math.round(start.y-size.height/2)};
  const right=doc.nodes.length?Math.max(...doc.nodes.map(existing=>existing.position.x+(existing.size?.width??defaultSize(existing.type).width)))+40:base.x;
  const candidates=[base,{x:right,y:base.y},...Array.from({length:20},(_,index)=>({x:base.x+(index%2)*(size.width+40),y:base.y+Math.ceil((index+1)/2)*(size.height+40)}))];
  const fits=(candidate:{x:number;y:number})=>!doc.nodes.some(existing=>{const other={...defaultSize(existing.type),...existing.size};return candidate.x<existing.position.x+other.width+24&&candidate.x+size.width+24>existing.position.x&&candidate.y<existing.position.y+other.height+24&&candidate.y+size.height+24>existing.position.y;});
  const chosen=candidates.find(fits)??base,x=chosen.x,y=chosen.y;
  const common={id:crypto.randomUUID(),position:{x,y},label:"",size};
  const node:CanvasNode=type==="text"?{...common,type,text:""}:type==="image_generation"?{...common,type,prompt:"",mode:"text_to_image"}:type==="video_generation"?{...common,type,prompt:"",mode:"text_to_video",durationSec:6,resolution:"768P"}:asset?{...common,type:type as "image"|"video",assetId:asset.id,...(asset.currentFileId?{fileId:asset.currentFileId}:{})}:null as never;
  if(!node)return;changeDoc({...doc,nodes:[...doc.nodes,node]});setSelectedId(node.id);setSelectedIds(new Set([node.id]));setShowAssets(false);setContextPoint(null);
 }
 // SEMANTIC_BOUNDARY_ALLOW: 只核对用户明确选择的比例是否在各模式声明的支持列表中，不做创作选择。
 function modeRejectsRatio(mode:Mode,ratio:string){const supported=capabilities.find(item=>item.mode===mode)?.aspectRatios;return supported!==undefined&&!supported.includes(ratio);}
 function ratioUnsupported(ratio:string,id=selectedId,newMode?:Mode){const current=docRef.current,target=current?.nodes.find(node=>node.id===id);if(!current||!target||(target.type!=="image_generation"&&target.type!=="video_generation"))return false;const group=target.type==="image_generation"?current.visualGroups?.find(item=>item.pageOrder.includes(target.id)):undefined;return group?current.nodes.some(node=>node.type==="image_generation"&&group.pageOrder.includes(node.id)&&modeRejectsRatio(node.id===id?newMode??node.mode:node.mode,ratio)):modeRejectsRatio(newMode??target.mode,ratio);}
 function updateNode(patch:Partial<CanvasNode>,id=selectedId){
  const current=docRef.current,target=current?.nodes.find(node=>node.id===id);if(!current||!id||!target)return;
  const group=target.type==="image_generation"?current.visualGroups?.find(item=>item.pageOrder.includes(id)):undefined;
  if(group&&"aspectRatio" in patch){
   if(!patch.aspectRatio){setError("这组图片使用统一画幅，请选择具体比例。");return;}
   if(ratioUnsupported(patch.aspectRatio,id)){setError("组内有模型不支持这个画幅，请选择所有图片页共同支持的比例。");return;}
  }
  if(group&&target.type==="image_generation"&&"mode" in patch&&patch.mode&&patch.mode!==target.mode&&ratioUnsupported(group.aspectRatio,id,patch.mode)){setError("这个模式不支持当前组画幅，请先选择共同支持的画幅，再切换模式。原参考图已保留。");return;}
  if("mode" in patch||"referenceAssetId" in patch||"referenceFileId" in patch){const legacy=new Set(legacyReferencesRef.current);for(const edge of current.edges.filter(edge=>edge.target===id)){resolvedReferences.current.add(edge.id);legacy.delete(edge.id);}legacyReferencesRef.current=legacy;setLegacyReferences(legacy);}
  const groupRatio=group&&"aspectRatio" in patch?patch.aspectRatio:undefined;
  changeDoc({...current,nodes:current.nodes.map(node=>{const next=node.id===id?{...node,...patch} as CanvasNode:node;return group&&groupRatio&&node.type==="image_generation"&&group.pageOrder.includes(node.id)?{...next,aspectRatio:groupRatio} as CanvasNode:next;}),...(group&&groupRatio?{visualGroups:current.visualGroups?.map(item=>item.id===group.id?{...item,aspectRatio:groupRatio}:item)}:{})});
 }
 function useLegacyReference(edgeId:string){
  const epoch=epochRef.current;try{assertLive(epoch);const current=docRef.current,edge=current?.edges.find(item=>item.id===edgeId),target=current?.nodes.find(node=>node.id===edge?.target),source=current?.nodes.find(node=>node.id===edge?.source);
   if(!current||!edge||!legacyReferencesRef.current.has(edgeId)||!target||(target.type!=="image_generation"&&target.type!=="video_generation")||target.referenceAssetId)return;
   const reference=source?.type==="image"&&source.fileId?{assetId:source.assetId,fileId:source.fileId}:source?.type==="image_generation"?latestResults.get(source.id):null;
   if(!reference){setError("这条连线的原图片尚不可用，请读取生成状态后再试。");return;}
   const legacy=new Set(legacyReferencesRef.current);legacy.delete(edgeId);legacyReferencesRef.current=legacy;setLegacyReferences(legacy);resolvedReferences.current.delete(edgeId);setError("");changeDoc({...current});
  }catch(e){if(isCurrentEpoch(epoch))setError(errorText(e));}
 }
 function removeSelected(){const current=docRef.current;if(!current)return;const ids=selectedIdsRef.current;if(!ids.size&&!selectedEdgeId)return;changeDoc({...current,nodes:current.nodes.filter(node=>!ids.has(node.id)),edges:current.edges.filter(edge=>edge.id!==selectedEdgeId&&!ids.has(edge.source)&&!ids.has(edge.target))});setSelectedId(null);setSelectedIds(new Set());selectedIdsRef.current=new Set();setSelectedEdgeId(null);}
 const changeViewport=useCallback((next:Viewport)=>{viewportRef.current=next;setViewport(next);setZoomPercent(Math.round(next.zoom*100));},[]);
 const commitViewport=useCallback((next:Viewport)=>{viewportRef.current=next;if(canvas)try{localStorage.setItem(viewportKey(canvas),JSON.stringify(next));}catch{}},[canvas]);
 function selectNode(event:React.PointerEvent<HTMLDivElement>,id:string){const modifier=event.shiftKey||event.metaKey||event.ctrlKey,ids=modifier?new Set(selectedIdsRef.current):selectedIdsRef.current.has(id)?new Set(selectedIdsRef.current):new Set<string>();if(modifier&&ids.has(id))ids.delete(id);else ids.add(id);selectedIdsRef.current=ids;setSelectedIds(ids);setSelectedId(ids.size===1?[...ids][0]!:null);setSelectedEdgeId(null);}
 function startNodeDrag(event:React.PointerEvent<HTMLDivElement>,id:string){if(event.button!==0)return;event.preventDefault();event.stopPropagation();const before=docRef.current;if(!before)return;const ids=selectedIdsRef.current.has(id)?selectedIdsRef.current:new Set([id]);selectedIdsRef.current=new Set(ids);setSelectedIds(new Set(ids));setSelectedId(ids.size===1?id:null);const initial=new Map(before.nodes.filter(node=>ids.has(node.id)).map(node=>[node.id,node.position]));const x=event.clientX,y=event.clientY,zoom=viewportRef.current.zoom;let moved=false;setInteracting(true);
  const move=(pointer:PointerEvent)=>{const dx=(pointer.clientX-x)/zoom,dy=(pointer.clientY-y)/zoom;if(Math.abs(pointer.clientX-x)+Math.abs(pointer.clientY-y)>3)moved=true;if(!moved)return;const current=docRef.current;if(!current)return;changeDoc({...current,nodes:current.nodes.map(node=>{const start=initial.get(node.id);return start?{...node,position:{x:Math.round(start.x+dx),y:Math.round(start.y+dy)}}:node;})},false);};
  const end=()=>{window.removeEventListener("pointermove",move);window.removeEventListener("pointerup",end);window.removeEventListener("pointercancel",end);if(moved){setUndo(items=>[...items.slice(-29),before]);setRedo([]);}setInteracting(false);};interactionCleanupRef.current?.();interactionCleanupRef.current=()=>{window.removeEventListener("pointermove",move);window.removeEventListener("pointerup",end);window.removeEventListener("pointercancel",end);};window.addEventListener("pointermove",move);window.addEventListener("pointerup",end,{once:true});window.addEventListener("pointercancel",end,{once:true});
 }
 function startResize(event:React.PointerEvent<HTMLButtonElement>,id:string){if(event.button!==0)return;event.preventDefault();event.stopPropagation();const before=docRef.current,node=before?.nodes.find(item=>item.id===id);if(!before||!node)return;const start={...defaultSize(node.type),...node.size},x=event.clientX,y=event.clientY,zoom=viewportRef.current.zoom;let moved=false;setInteracting(true);
  const move=(pointer:PointerEvent)=>{const width=Math.max(180,Math.min(1200,Math.round(start.width+(pointer.clientX-x)/zoom))),height=Math.max(120,Math.min(900,Math.round(start.height+(pointer.clientY-y)/zoom)));if(width===start.width&&height===start.height)return;moved=true;const current=docRef.current;if(current)changeDoc({...current,nodes:current.nodes.map(item=>item.id===id?{...item,size:{width,height}}:item)},false);};
  const end=()=>{window.removeEventListener("pointermove",move);window.removeEventListener("pointerup",end);window.removeEventListener("pointercancel",end);if(moved){setUndo(items=>[...items.slice(-29),before]);setRedo([]);}setInteracting(false);};interactionCleanupRef.current?.();interactionCleanupRef.current=()=>{window.removeEventListener("pointermove",move);window.removeEventListener("pointerup",end);window.removeEventListener("pointercancel",end);};window.addEventListener("pointermove",move);window.addEventListener("pointerup",end,{once:true});window.addEventListener("pointercancel",end,{once:true});
 }
 function startConnect(event:React.PointerEvent<HTMLButtonElement>,sourceId:string){if(event.button!==0)return;event.preventDefault();event.stopPropagation();setConnecting({sourceId,point:worldPoint(event.clientX,event.clientY)});
  const move=(pointer:PointerEvent)=>setConnecting({sourceId,point:worldPoint(pointer.clientX,pointer.clientY)});
  const end=(pointer:PointerEvent)=>{window.removeEventListener("pointermove",move);window.removeEventListener("pointerup",end);window.removeEventListener("pointercancel",end);setConnecting(null);const element=document.elementFromPoint(pointer.clientX,pointer.clientY),target=element?.closest("[data-canvas-handle-target]")?.getAttribute("data-canvas-handle-target"),current=docRef.current;if(!target||target===sourceId||!current?.nodes.some(node=>node.id===target)||current.edges.some(edge=>edge.source===sourceId&&edge.target===target))return;changeDoc({...current,edges:[...current.edges,{id:crypto.randomUUID(),source:sourceId,target}]});};interactionCleanupRef.current?.();interactionCleanupRef.current=()=>{window.removeEventListener("pointermove",move);window.removeEventListener("pointerup",end);window.removeEventListener("pointercancel",end);};window.addEventListener("pointermove",move);window.addEventListener("pointerup",end,{once:true});window.addEventListener("pointercancel",end,{once:true});
 }
 function startSelection(event:React.PointerEvent<HTMLDivElement>){const initial=event.shiftKey?new Set(selectedIdsRef.current):new Set<string>(),start=worldPoint(event.clientX,event.clientY);selectedIdsRef.current=initial;setSelectedIds(initial);setSelectedId(null);setSelectedEdgeId(null);setContextPoint(null);
  const move=(pointer:PointerEvent)=>{if(pointer.buttons===0)return;const end=worldPoint(pointer.clientX,pointer.clientY),x=Math.min(start.x,end.x),y=Math.min(start.y,end.y),width=Math.abs(end.x-start.x),height=Math.abs(end.y-start.y),ids=new Set(initial);for(const node of docRef.current?.nodes??[]){const size={...defaultSize(node.type),...node.size};if(x<node.position.x+size.width&&x+width>node.position.x&&y<node.position.y+size.height&&y+height>node.position.y)ids.add(node.id);}selectedIdsRef.current=ids;setSelectedIds(ids);setSelectedId(ids.size===1?[...ids][0]!:null);setSelectionRect({x,y,width,height});};
  const end=()=>{window.removeEventListener("pointermove",move);window.removeEventListener("pointerup",end);window.removeEventListener("pointercancel",end);setSelectionRect(null);};interactionCleanupRef.current?.();interactionCleanupRef.current=()=>{window.removeEventListener("pointermove",move);window.removeEventListener("pointerup",end);window.removeEventListener("pointercancel",end);};window.addEventListener("pointermove",move);window.addEventListener("pointerup",end,{once:true});window.addEventListener("pointercancel",end,{once:true});
 }
 function fitContent(){const nodes=docRef.current?.nodes,rect=flowRootRef.current?.getBoundingClientRect();if(!nodes?.length||!rect)return;const minX=Math.min(...nodes.map(node=>node.position.x)),minY=Math.min(...nodes.map(node=>node.position.y)),maxX=Math.max(...nodes.map(node=>node.position.x+(node.size?.width??defaultSize(node.type).width))),maxY=Math.max(...nodes.map(node=>node.position.y+(node.size?.height??defaultSize(node.type).height))),zoom=Math.min(1.5,Math.max(0.05,Math.min((rect.width-120)/(maxX-minX),(rect.height-120)/(maxY-minY))));const next={zoom,x:rect.width/2-(minX+maxX)/2*zoom,y:rect.height/2-(minY+maxY)/2*zoom};changeViewport(next);commitViewport(next);}
 function zoomBy(factor:number){const rect=flowRootRef.current?.getBoundingClientRect(),current=viewportRef.current;if(!rect)return;const zoom=Math.min(4,Math.max(0.05,current.zoom*factor)),ratio=zoom/current.zoom,next={zoom,x:rect.width/2-(rect.width/2-current.x)*ratio,y:rect.height/2-(rect.height/2-current.y)*ratio};changeViewport(next);commitViewport(next);}
 function timeTravel(direction:"undo"|"redo"){const source=direction==="undo"?undo:redo,target=direction==="undo"?setRedo:setUndo,setSource=direction==="undo"?setUndo:setRedo,current=docRef.current;if(!source.length||!current)return;const previous=source[source.length-1]!;target(items=>[...items,current]);setSource(items=>items.slice(0,-1));changeDoc(previous,false);}
 function showPanel(panel:"templates"|"groups"|"assets"|"inspector"){setShowTemplates(panel==="templates");setShowGroups(panel==="groups");setShowAssets(panel==="assets");setShowInspector(panel==="inspector");}
 function insertTemplate(template:VisualTemplate,input:TemplatePlanInput){const current=docRef.current;if(!current||!canvas||!ownsCanvas(canvas)||!isCurrentEpoch(epochRef.current))return;const plan=createTemplatePlan(template,input,viewportCenter(),()=>crypto.randomUUID());if(current.nodes.length+plan.nodes.length>300)throw new Error("画布已满，请整理节点后再添加");changeDoc({...current,nodes:[...current.nodes,...plan.nodes],visualGroups:[...(current.visualGroups??[]),plan.group]});setSelectedId(plan.nodes[0]!.id);setSelectedIds(new Set([plan.nodes[0]!.id]));showPanel("groups");}
 function patchGroup(id:string,patch:Partial<CanvasVisualGroup>){const current=docRef.current;if(current)changeDoc({...current,visualGroups:current.visualGroups?.map(group=>group.id===id?{...group,...patch}:group)});}
 async function generateGroup(groupId:string,onlyNodeId?:string,recreate=false){const current=docRef.current,group=current?.visualGroups?.find(g=>g.id===groupId);if(!current||!group||busyGroup||busyNode||submittingRef.current||!canvas)return;
  const targets=group.pageOrder.flatMap(id=>{const node=current.nodes.find(n=>n.id===id);return node?.type==="image_generation"&&(!onlyNodeId||id===onlyNodeId)?[node]:[];});
  if(!targets.length)return;const attempts={...group.generationAttempts},pending:typeof targets=[];let unsupportedCount=0;
  for(const node of targets){const previous=attempts[node.id]?links.find(link=>link.nodeId===node.id&&link.attemptId===attempts[node.id]):undefined,task=previous?.taskId?taskViews[previous.taskId]:undefined;
   if((group.templateSnapshot.requiredIdentity||node.visualMode==="real_person")&&(!node.referenceAssetId||node.mode!=="image_to_image")){setError("真人页必须选择本人照片并使用参考图生图，请编辑这一页后再生成。");return;}
   if(recreate){if(generationState(node.id)){setError("这一页仍在生成或等待原任务核对，请勿重复提交。");return;}if(previous&&!previous.taskId){setError("上一次提交结果尚不明确，请先在生成历史恢复原提交。");return;}if(modeRejectsRatio(node.mode,node.aspectRatio??group.aspectRatio)){unsupportedCount++;continue;}attempts[node.id]=crypto.randomUUID();pending.push(node);continue;}
   if(hasGeneratedResult(node.id))continue;
   if(generationState(node.id))continue;
   if(task?.status==="failed"){
    if(!onlyNodeId)continue;
    if(task.aspectRatio===null&&!node.aspectRatio){setError("原任务未保存页组画幅，请用节点上的生成按当前画幅重新创作");return;}
    if(task.prompt!==node.prompt||task.mode!==node.mode||task.aspectRatio!==(node.aspectRatio??group.aspectRatio)||task.referenceAssetId!==(node.referenceAssetId??null)||Boolean(node.referenceFileId&&task.referenceFileId!==node.referenceFileId)){setError("这一页的内容已修改。请用节点上的“生成”明确再创作，失败恢复只使用原内容。");return;}
   }
   if(modeRejectsRatio(node.mode,node.aspectRatio??group.aspectRatio)){unsupportedCount++;continue;}
   if(task?.status==="failed")attempts[node.id]=crypto.randomUUID();
   attempts[node.id]??=crypto.randomUUID();pending.push(node);
  }
  const unsupportedMessage=unsupportedCount?`${unsupportedCount} 页的当前模型不支持其画幅，尚未提交。请在节点详情调整模式或画幅。`:"";
  if(!pending.length){setError(unsupportedMessage||"已完成或在途的页会保留；失败页请点击“只重试这一页”。");return;}
  submittingRef.current=true;patchGroup(groupId,{generationAttempts:attempts});setBusyGroup(groupId);setError(unsupportedMessage);const epoch=epochRef.current;
  try{const revision=await saveNow();if(isCurrentEpoch(epoch))setError(unsupportedMessage);for(const node of pending){if(!isCurrentEpoch(epoch)||!ownsCanvas(canvas))break;setBusyNode(node.id);try{await client.generateCanvasNode({params:{canvasId,nodeId:node.id},query:undefined,body:{expectedRevision:revision,attemptId:attempts[node.id]!}});}catch(e){if(isCurrentEpoch(epoch))setError(`${unsupportedMessage}部分图片尚未提交成功：${errorText(e)}。已提交的页保留，恢复会沿原尝试继续。`);}await refreshTasks();}}catch(e){if(isCurrentEpoch(epoch))setError(`${unsupportedMessage}${errorText(e)}`);}finally{if(isCurrentEpoch(epoch)){setBusyGroup(null);setBusyNode(null);}submittingRef.current=false;}
 }
 async function adoptGroup(groupId:string,selections:MaterialSelection[],target:MaterialTarget){if(busyPublishing||!canvas)return null;const epoch=epochRef.current;setBusyPublishing(true);setError("");try{const expectedRevision=await saveNow();const fields={expectedRevision,groupId,selections,...target};const payload=JSON.stringify(fields);if(publishingAttempt.current?.payload!==payload)publishingAttempt.current={payload,id:crypto.randomUUID()};const result=await client.adoptCanvasMaterial({params:{canvasId},query:undefined,body:{...fields,attemptId:publishingAttempt.current.id}});if(!isCurrentEpoch(epoch))return null;publishingAttempt.current=null;await refreshTasks();return {publicationId:result.publication.id,revisionId:result.revision.id};}catch(e){if(isCurrentEpoch(epoch))setError(`发布物料尚未保存：${errorText(e)}。画布候选会保留。`);return null;}finally{if(isCurrentEpoch(epoch))setBusyPublishing(false);}}
 async function createPublishOutput(){const projectId=projectIdRef.current;if(!projectId)return null;const epoch=epochRef.current;try{await saveNow();const output=await client.createOutput({params:{projectId},query:undefined,body:{title:projects.find(p=>p.id===projectId)?.title??"当前作品"}});if(!isCurrentEpoch(epoch)||projectId!==projectIdRef.current)return null;return output.id;}catch(e){if(isCurrentEpoch(epoch))setError(errorText(e));return null;}}
 async function generate(nodeId=selectedId,confirmed=false){if(!nodeId||submittingRef.current||generationState(nodeId))return;if(!confirmed&&hasGeneratedResult(nodeId)){setRegenerateNode(nodeId);return;}const group=docRef.current?.visualGroups?.find(g=>g.pageOrder.includes(nodeId??""));if(group&&nodeId){await generateGroup(group.id,nodeId,true);return;}const target=docRef.current?.nodes.find(node=>node.id===nodeId);if(!target||!canvas||(target.type!=="image_generation"&&target.type!=="video_generation")||busyNode)return;submittingRef.current=true;const epoch=epochRef.current;setBusyNode(target.id);setError("");
  try{const revision=await saveNow();assertLive(epoch);const attemptId=crypto.randomUUID();attemptsRef.current.set(target.id,{attemptId,inputRevision:revision});rememberAttempts();
   const submitted=await client.generateCanvasNode({params:{canvasId,nodeId:target.id},query:undefined,body:{expectedRevision:revision,attemptId}});assertLive(epoch);attemptsRef.current.delete(target.id);rememberAttempts();setLinks(old=>[submitted as unknown as LinkRow,...old.filter(row=>row.id!==submitted.id)]);await refreshTasks();
  }catch(e){if(isCurrentEpoch(epoch)){if(e&&typeof e==="object"&&"status" in e&&[400,401,403,404,409,422,428].includes(Number(e.status))){attemptsRef.current.delete(target.id);rememberAttempts();}setError(errorText(e));await refreshTasks();}}finally{submittingRef.current=false;if(isCurrentEpoch(epoch))setBusyNode(null);}
 }
 function setReference(targetId:string,sourceId:string){const current=docRef.current,source=current?.nodes.find(node=>node.id===sourceId),target=current?.nodes.find(node=>node.id===targetId);if(!source||source.type!=="image"||!target||(target.type!=="image_generation"&&target.type!=="video_generation"))return;updateNode({mode:target.type==="image_generation"?"image_to_image":"image_to_video",referenceAssetId:source.assetId,referenceFileId:source.fileId} as Partial<CanvasNode>,targetId);}
 function insertResult(sourceId:string,assetId:string,type:"image"|"video"){const current=docRef.current,source=current?.nodes.find(node=>node.id===sourceId),result=latestResults.get(sourceId);if(!source||!result||result.assetId!==assetId||result.status!=="succeeded"){setError("请先确认保留原结果，再放入正式画布");return;}const position={x:source.position.x+(source.size?.width??defaultSize(source.type).width)+80,y:source.position.y};addNode(type,{id:assetId,name:"生成结果",assetType:type,currentFileId:result.fileId},position);}
 async function recoverSubmission(nodeId:string){const original=attemptsRef.current.get(nodeId);if(!original||submittingRef.current)return;submittingRef.current=true;const epoch=epochRef.current;setBusyNode(nodeId);try{assertLive(epoch);await client.generateCanvasNode({params:{canvasId,nodeId},query:undefined,body:{expectedRevision:original.inputRevision,attemptId:original.attemptId}});assertLive(epoch);attemptsRef.current.delete(nodeId);rememberAttempts();await refreshTasks();}catch(e){if(isCurrentEpoch(epoch)){if(e&&typeof e==='object'&&'status' in e&&[400,401,403,404,409,422,428].includes(Number(e.status))){attemptsRef.current.delete(nodeId);rememberAttempts();}setError(errorText(e));await refreshTasks();}}finally{submittingRef.current=false;if(isCurrentEpoch(epoch))setBusyNode(null);}}
 async function resumeSubmission(row:LinkRow){if(busyNode||submittingRef.current)return;submittingRef.current=true;const epoch=epochRef.current;assertLive(epoch);setBusyNode(row.nodeId);setError("");try{await client.generateCanvasNode({params:{canvasId,nodeId:row.nodeId},query:undefined,body:{expectedRevision:row.inputRevision,attemptId:row.attemptId}});await refreshTasks();}catch(e){if(isCurrentEpoch(epoch))setError(errorText(e));}finally{submittingRef.current=false;if(isCurrentEpoch(epoch))setBusyNode(null);}}
 async function keepResult(taskId:string,assetId:string,inputRevision:number,attachProject=false){
  if(busyResult)return;const epoch=epochRef.current,targetProjectId=attachProject?projectIdRef.current:null;
  const row=links.find(row=>row.taskId===taskId&&row.inputRevision===inputRevision);if(!row){setError("请读取原生成记录再继续");return;}if(attachProject&&!targetProjectId){setError("请先选择项目");return;}
  setBusyResult(taskId);setError("");let retentionConfirmed=false;try{assertLive(epoch);let selection=canvasMaterialSelectionResource.parse(await client.getCanvasGenerationMaterial({params:{canvasId,generationLinkId:row.id},query:undefined,body:undefined}));assertLive(epoch);
   if(selection.status!=="available"||selection.origin.taskId!==taskId||selection.file.assetId!==assetId)throw Error(selection?.status==="available"?"原生成文件身份不一致":selection.reason);
   if(retainPending&&retainPending.taskId!==taskId)throw Error("请先核对原保留请求");
   if(selection.phase!=="confirmed"){
    if(retainPending?.ack)throw Error("原保留回复已收到，请继续只读核对正式状态");const command=retainPending??{taskId,assetId,inputRevision,ack:false,groupId:workspace.scope.groupId,accountId:accountRef.current};rememberRetain(command);
    const task=await client.getTask({params:{taskId},query:undefined,body:undefined});assertLive(epoch);if(task.taskType!=="asset.generate"||task.executionTaskId!==selection.origin.executionTaskId)throw Error("原任务资格不一致");
    await client.confirmTask({params:{taskId},query:undefined,body:undefined});assertLive(epoch);rememberRetain({...command,ack:true});
    selection=canvasMaterialSelectionResource.parse(await client.getCanvasGenerationMaterial({params:{canvasId,generationLinkId:row.id},query:undefined,body:undefined}));assertLive(epoch);
    if(selection.status!=="available"||selection.phase!=="confirmed"||selection.origin.taskId!==taskId||selection.file.assetId!==assetId)throw Error("原保留回复已收到，请只读核对正式结果");
   }
   retentionConfirmed=true;rememberRetain(null);
   if(targetProjectId){await saveNow();assertLive(epoch);if(projectIdRef.current!==targetProjectId)throw Error("关联项目已变化，请重新选择");await client.createMaterialLink({params:undefined,query:undefined,body:{projectId:targetProjectId,entityType:"asset",entityId:assetId,addedByType:"user"}});assertLive(epoch);setAttachedResults(items=>({...items,[assetId]:targetProjectId}));}
   await refreshTasks();
  }catch(e){if(isCurrentEpoch(epoch)){const message=errorText(e);setError(attachProject&&retentionConfirmed?`已保留到素材库，加入作品失败：${message}。请重试加入作品。`:message);if(attachProject)setResultLinkError(items=>({...items,[assetId]:message}));}}finally{if(isCurrentEpoch(epoch))setBusyResult(null);}
 }
 async function downloadResult(generationLinkId:string){const candidate=links.find(row=>row.id===generationLinkId)??links.find(row=>row.resultAssetId===generationLinkId||row.taskId&&taskViews[row.taskId]?.assetId===generationLinkId);if(candidate)generationLinkId=candidate.id;const epoch=epochRef.current;setError("");try{assertLive(epoch);const selected=canvasMaterialSelectionResource.parse(await client.getCanvasGenerationMaterial({params:{canvasId,generationLinkId},query:undefined,body:undefined}));assertLive(epoch);if(selected.status!=="available")throw Error(selected.reason);const result=await client.getAssetFileDownloadUrl({params:{assetId:selected.file.assetId,assetFileId:selected.file.assetFileId},query:undefined,body:undefined});assertLive(epoch);const anchor=document.createElement("a");anchor.href=result.url;anchor.download=result.fileName;document.body.appendChild(anchor);anchor.click();anchor.remove();}catch(e){if(isCurrentEpoch(epoch))setError(errorText(e));}}
 async function archive(){const epoch=epochRef.current;try{await saveNow();assertLive(epoch);await client.archiveCanvas({params:{canvasId},query:undefined,body:undefined});assertLive(epoch);router.push("/canvases");}catch(e){if(isCurrentEpoch(epoch))setError(errorText(e));}}
 async function leaveCanvas(href:string){if(navigating)return;const epoch=epochRef.current;setNavigating(true);setError("");try{await saveNow();assertLive(epoch);if(saveState==="conflict")throw new Error("画布版本冲突，请重新载入后继续。");router.push(href);}catch(e){if(isCurrentEpoch(epoch)){setError(errorText(e));setNavigating(false);}}}
 async function applyProposal(proposalId:string){if(saveState!=="saved")return;const epoch=epochRef.current;assertLive(epoch);setError("");try{const updated=await client.applyCanvasProposal({params:{canvasId,proposalId},query:undefined,body:{expectedRevision:revisionRef.current}});assertLive(epoch);setCanvas(updated);setDoc(updated.document);docRef.current=updated.document;savedDocRef.current=updated.document;savedTitleRef.current=updated.title;savedProjectIdRef.current=updated.projectId;revisionRef.current=updated.revision;setSelectedId(null);setUndo([]);setRedo([]);setSaveState("saved");await refreshProposals();}catch(e){if(isCurrentEpoch(epoch))setError(errorText(e));}}
 async function readHistory(row:LinkRow){await refreshTasks(row);}
 function renderHistoryRow(row:LinkRow){
  const task=row.taskId?taskViews[row.taskId]:null;
  const exact=task?.selection?.status==="available"?task.selection:null;const assetId=exact?.file.assetId;
  const source=doc?.nodes.find(node=>node.id===row.nodeId);
  const modeName=({text_to_image:"文生图",image_to_image:"参考图生图",text_to_video:"文生视频",image_to_video:"首帧图生视频"} as Record<string,string>)[task?.mode??""];
  return <div key={row.id} className="rounded-lg border p-3">
   <p className="font-medium">{source?.label||(source?source.type==="video_generation"?"视频生成":"图片生成":"已删除的节点")}</p>
   <p className="text-xs text-muted-foreground">{({queued:"排队中",running:"生成中",awaiting_confirmation:"待选择",succeeded:"已保留",failed:"生成失败",cancelled:"已取消",partial:"部分完成","读取失败":"读取失败",unknown_result:"生成已暂停",waiting_user:"等待处理",paused:"已暂停",blocked:"生成已暂停"} as Record<string,string>)[task?.runtimeStatus??task?.status??""]??(row.taskId?"状态读取中":"提交中")} · {new Date(row.createdAt).toLocaleString("zh-CN")} · 画布版本 {row.inputRevision}{modeName?` · ${modeName}`:""}</p>
   {row.inputRevision<(canvas?.revision??0)?<p className="mt-1 text-[11px] text-amber-700">生成于画布旧版本，可继续比较或保留</p>:null}
   {row.taskId&&(!task?.selection||(task.selection.status!=='available'&&['unknown_result','waiting_user','paused','blocked'].includes(task.runtimeStatus??task.status)))?<button type="button" className="mt-2 text-xs underline" onClick={()=>void readHistory(row)}>{task?.selection?'核对这一生成的原结果':'读取这一生成的原文件'}</button>:null}
   {row.taskId?<details className="mt-1 text-xs text-muted-foreground"><summary className="cursor-pointer">任务详情</summary><p className="break-all">任务 ID：{row.taskId}</p></details>:<button type="button" disabled={Boolean(busyNode)} onClick={()=>void resumeSubmission(row)} className="mt-1 text-xs underline disabled:opacity-50">继续提交原任务（按原输入）</button>}
   {task?.prompt?<p className="mt-1 line-clamp-3 text-xs">{task.prompt}</p>:null}
   {task?.error?<p className="text-xs text-destructive">{task.error}</p>:null}
   {task?.selection&&task.selection.status!=="available"?<p role="status" className="text-xs text-muted-foreground">{task.selection.reason}</p>:null}
   {assetId?<div className="mt-2 space-y-2">
    <MediaPreview assetId={assetId} fileId={exact!.file.assetFileId} type={row.mediaKind}/>
    {exact?.phase==="confirmed"?<p className="text-xs text-muted-foreground">已保留到素材库</p>:<button type="button" disabled={!row.taskId||busyResult===row.taskId} onClick={()=>void keepResult(row.taskId!,assetId,row.inputRevision)} className="block text-xs underline disabled:opacity-50">保留到素材库</button>}
    <button type="button" onClick={()=>void downloadResult(row.id)} className="block text-xs underline">下载结果</button>
    {canvas?.projectId&&projects.some(item=>item.id===canvas.projectId)?attachedResults[assetId]===canvas.projectId?<p className="text-xs text-muted-foreground">已加入项目素材：{projects.find(item=>item.id===canvas.projectId)?.title}</p>:<button type="button" disabled={!row.taskId||busyResult===row.taskId} onClick={()=>void keepResult(row.taskId!,assetId,row.inputRevision,true)} className="block text-xs underline disabled:opacity-50">加入项目素材：{projects.find(item=>item.id===canvas.projectId)?.title}</button>:null}
    <button type="button" disabled={exact?.phase!=="confirmed"} onClick={()=>addNode(row.mediaKind,{id:assetId,name:"生成结果",assetType:row.mediaKind,currentFileId:exact!.file.assetFileId})} className="block text-xs underline">放到画布并排比较</button>
   </div>:null}
  </div>;
 }
 useEffect(()=>{const onKeyDown=(event:KeyboardEvent)=>{const target=event.target as HTMLElement|null;if(target?.closest("input,textarea,select,[contenteditable=true]"))return;const mod=event.metaKey||event.ctrlKey;if(mod&&event.key.toLowerCase()==="z"){event.preventDefault();timeTravel(event.shiftKey?"redo":"undo");return;}if((event.key==="Delete"||event.key==="Backspace")&&(selectedIdsRef.current.size||selectedEdgeId)){event.preventDefault();removeSelected();}};window.addEventListener("keydown",onKeyDown);return()=>window.removeEventListener("keydown",onKeyDown);});
 if(loading)return <div className="p-6" role="status">正在打开画布…</div>;
 if(!canvas||!doc)return <div className="p-6" role="alert">{resourceError||"画布不可用"}<Link href="/canvases?tab=canvases" className="ml-3 underline">返回画布库</Link></div>;
 const projectTitle=canvas.projectId?projects.find(item=>item.id===canvas.projectId)?.title??"当前作品":null;
 return <main data-page="canvas-editor" className="flex h-full min-h-0 flex-col bg-background">
  <h1 className="sr-only">{canvas.title}</h1>
  <header className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b bg-card/80 px-4 py-2.5">
   <button type="button" disabled={navigating} onClick={()=>void leaveCanvas(`/canvases?tab=canvases${canvas.projectId?`&projectId=${encodeURIComponent(canvas.projectId)}`:""}`)} className="inline-flex min-h-9 items-center gap-1.5 rounded-lg px-2 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-50"><ArrowLeft className="size-4"/>画布库</button>
   <div className="min-w-0 flex-1"><label htmlFor="canvas-title" className="sr-only">画布标题</label><input id="canvas-title" aria-label="画布标题" value={canvas.title} onChange={event=>{titleRef.current=event.target.value;setCanvas({...canvas,title:event.target.value});setSaveState("dirty");}} onBlur={()=>{void saveNow().catch(()=>{});}} className="w-full min-w-40 max-w-sm rounded-lg border border-transparent bg-transparent px-2 py-1 text-sm font-semibold outline-none hover:border-border focus:border-primary"/></div>
   <span role="status" className={`inline-flex items-center gap-1.5 text-xs ${saveState==="error"||saveState==="conflict"?"text-destructive":"text-muted-foreground"}`}>{saveState==="saved"?<Check className="size-3.5"/>:null}{saveState==="saving"?"保存中…":saveState==="saved"?"已保存":saveState==="conflict"?"版本冲突":saveState==="error"?"保存失败":"待保存"}</span>
   <button type="button" onClick={()=>void saveNow().catch(()=>{})} className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary"><Save className="size-3.5"/>保存</button>
   <div className="flex items-center gap-1 border-l pl-2"><button type="button" onClick={()=>timeTravel("undo")} disabled={!undo.length} className="rounded-lg px-2 py-1.5 text-xs hover:bg-muted disabled:opacity-40">撤销</button><button type="button" onClick={()=>timeTravel("redo")} disabled={!redo.length} className="rounded-lg px-2 py-1.5 text-xs hover:bg-muted disabled:opacity-40">重做</button></div>
   <button type="button" onClick={()=>setShowArchiveConfirm(true)} className="rounded-lg px-2 py-1.5 text-xs text-muted-foreground hover:bg-muted">归档</button>
  </header>
  <div className="flex flex-wrap items-center gap-2 border-b bg-card/50 px-5 py-2 text-xs"><Layers3 className="size-4 text-primary"/><label htmlFor="canvas-project" className="font-medium">创作归属</label><select id="canvas-project" aria-label="关联项目（可选）" value={canvas.projectId??""} onChange={event=>{const projectId=event.target.value||null;projectIdRef.current=projectId;setCanvas({...canvas,projectId});setSaveState("dirty");}} className="max-w-60 rounded-lg border bg-background px-2 py-1.5"><option value="">独立画布 · 当前账号</option>{projects.map(item=><option key={item.id} value={item.id}>{item.title}</option>)}</select><span className="text-muted-foreground">{projectTitle?"结果由你选择加入作品":"生成结果先保留在当前账号素材库"}</span>{canvas.projectId?<button type="button" disabled={navigating} onClick={()=>void leaveCanvas(`/projects/${encodeURIComponent(canvas.projectId!)}#materials`)} className="ml-auto inline-flex min-h-8 items-center gap-1 rounded-lg px-2 font-medium text-primary hover:bg-primary/10 disabled:opacity-50">返回作品 · {projectTitle}<ArrowRight className="size-3.5"/></button>:null}</div>
  {taskReadError?<div role="alert" className="border-b border-destructive px-4 py-2 text-sm text-destructive">
   {taskReadError}<button type="button" className="ml-3 underline" onClick={()=>void refreshTasks()}>重新读取任务</button>
  </div>:null}
  {error?<div role="alert" className="border-b border-destructive px-4 py-2 text-sm text-destructive">{error}{saveState==="conflict"?<button type="button" className="ml-3 underline" onClick={()=>location.reload()}>重新载入</button>:null}</div>:null}
  <CanvasWorkContext onLeave={leaveCanvas} accountId={canvas.accountId} projectId={canvas.projectId} canvasId={canvasId} confirmedSelections={Object.values(taskViews).flatMap(task=>task.selection?.status==="available"&&task.selection.phase==="confirmed"?[task.selection]:[])}/>
  {retainPending?<div role="status" className="flex flex-wrap items-center gap-3 border-b px-4 py-3 text-sm">原保留请求未核对完成<button disabled={Boolean(busyResult)} className="rounded border px-3 py-2" onClick={()=>void keepResult(retainPending.taskId,retainPending.assetId,retainPending.inputRevision)}>{retainPending.ack?"只读核对原保留结果":"核对并继续原保留请求"}</button></div>:null}
  <div className="flex min-h-0 flex-1">
   <div className="relative min-h-[50vh] min-w-0 flex-1 overflow-hidden">
    <InfiniteCanvas containerRef={flowRootRef} viewport={viewport} tool={tool} onViewportChange={changeViewport} onViewportCommit={commitViewport} onBlankPointerDown={startSelection} onBlankDoubleClick={event=>addNode("text",undefined,worldPoint(event.clientX,event.clientY))} onContextMenu={event=>{event.preventDefault();const parent=flowRootRef.current?.parentElement;if(!parent)return;const rect=parent.getBoundingClientRect(),scale=layoutScale(parent),point=worldPoint(event.clientX,event.clientY);setContextPoint({...point,clientX:(event.clientX-rect.left)/scale,clientY:(event.clientY-rect.top)/scale});}} onDrop={event=>{const id=event.dataTransfer.getData("application/x-creatoros-canvas-asset");let asset=assets.find(item=>item.id===id);try{const exact=JSON.parse(event.dataTransfer.getData("application/x-creatoros-canvas-asset-file"));if(exact.id===id&&typeof exact.currentFileId==="string"&&exact.currentFileId&&typeof exact.name==="string"&&["image","video"].includes(exact.assetType))asset=exact;}catch{/* 旧拖拽入口仍使用原素材快照。 */}if(asset){event.preventDefault();addNode(asset.assetType as "image"|"video",asset,worldPoint(event.clientX,event.clientY));}}} overlay={doc.nodes.length===0?<div className="pointer-events-none absolute inset-0 z-[5] flex items-center justify-center px-5 pt-12"><div data-canvas-object className="pointer-events-auto w-full max-w-2xl rounded-panel border bg-background p-6 sm:p-8"><p className="text-xs font-semibold tracking-normal text-primary">你的创意工作台</p><h2 className="mt-2 text-2xl font-semibold tracking-tight">从一个画面开始</h2><p className="mt-2 max-w-xl text-sm leading-6 text-muted-foreground">把想法和素材放在同一张无限画布上，制作多个版本并排比较。满意后，再选择结果加入作品。</p><div className="mt-6 grid gap-3 sm:grid-cols-3"><button type="button" onClick={()=>addNode("image_generation")} className="group rounded-2xl border bg-card p-4 text-left transition hover:border-primary focus-visible:outline-2 focus-visible:outline-primary"><span className="flex size-10 items-center justify-center rounded-xl bg-primary/10 text-primary"><ImagePlus className="size-5"/></span><strong className="mt-4 block text-sm">生成图片</strong><span className="mt-1 block text-xs leading-5 text-muted-foreground">写出画面描述，制作视觉方案</span></button><button type="button" onClick={()=>showPanel("assets")} className="group rounded-2xl border bg-card p-4 text-left transition hover:border-primary focus-visible:outline-2 focus-visible:outline-primary"><span className="flex size-10 items-center justify-center rounded-xl bg-primary/10 text-primary"><FolderOpen className="size-5"/></span><strong className="mt-4 block text-sm">选已有素材</strong><span className="mt-1 block text-xs leading-5 text-muted-foreground">把账号里的图片和视频放进来</span></button></div><p className="mt-5 text-xs text-muted-foreground">画布自动保存；生成结果由你确认保留或加入作品。</p></div></div>:null}>
     <InfiniteCanvasConnections nodes={doc.nodes} edges={doc.edges} connecting={connecting} selectedEdgeId={selectedEdgeId} onSelect={id=>{setSelectedEdgeId(id);selectedIdsRef.current=new Set();setSelectedIds(new Set());setSelectedId(null);}}/>
     {doc.nodes.map(item=><InfiniteCanvasNode key={item.id} item={item} selected={selectedIds.has(item.id)} result={latestResults.get(item.id)} assets={assets} capability={item.type==="image_generation"||item.type==="video_generation"?capabilities.find(value=>value.mode===item.mode):undefined} busy={Boolean(busyNode)||Boolean(generationState(item.id))} generationState={generationState(item.id)} generationNotice={generationNotice(item.id)?.message} onReadOriginal={generationNotice(item.id)?()=>void readHistory(generationNotice(item.id)!.row):undefined} busyResult={Boolean(busyResult)} projectTitle={projectTitle} onSelect={selectNode} onStartDrag={startNodeDrag} onStartResize={startResize} onStartConnect={startConnect} onPatch={(id,patch)=>updateNode(patch,id)} onGenerate={id=>void generate(id)} onInsertResult={insertResult} onKeepResult={(taskId,assetId,inputRevision,attachProject)=>void keepResult(taskId,assetId,inputRevision,attachProject)} onReferenceDrop={setReference}/>)}
     {selectionRect?<div className="pointer-events-none absolute border border-primary bg-primary/10" style={{left:selectionRect.x,top:selectionRect.y,width:selectionRect.width,height:selectionRect.height}}/>:null}
    </InfiniteCanvas>
    <div className="pointer-events-none absolute inset-x-4 top-4 z-10 flex items-start gap-2"><div className="pointer-events-auto flex min-w-0 flex-1 items-center gap-1 overflow-x-auto rounded-2xl border bg-background p-1.5 shadow-popover"><span className="shrink-0 px-2 text-xs font-semibold tracking-wider text-muted-foreground">添加</span><button type="button" onClick={()=>addNode("text")} className="inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium hover:bg-muted"><FileText className="size-4"/>＋ 文字</button><button type="button" onClick={()=>addNode("image_generation")} className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-primary px-3 py-2 text-xs font-semibold text-primary-foreground hover:opacity-90"><ImagePlus className="size-4"/>＋ 图片生成</button><span className="mx-1 h-6 shrink-0 border-l"/><button type="button" onClick={()=>{if(showAssets)setShowAssets(false);else showPanel("assets");}} aria-pressed={showAssets} className="inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium hover:bg-muted"><FolderOpen className="size-4"/>素材库</button><button type="button" onClick={()=>{if(showTemplates)setShowTemplates(false);else showPanel("templates");}} aria-pressed={showTemplates} className="inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium hover:bg-muted"><BookOpen className="size-4"/>案例库</button><button type="button" onClick={()=>{if(showGroups)setShowGroups(false);else showPanel("groups");}} aria-pressed={showGroups} className="inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium hover:bg-muted"><Layers3 className="size-4"/>图文与发布{doc.visualGroups?.length?<span className="rounded-full bg-primary/10 px-1.5 text-primary">{doc.visualGroups.length}</span>:null}</button></div><button type="button" onClick={()=>{if(showInspector)setShowInspector(false);else showPanel("inspector");}} aria-expanded={showInspector} className="pointer-events-auto inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-2xl border bg-background px-3 text-xs font-medium shadow-lg hover:bg-muted"><Settings2 className="size-4"/>{showInspector?"收起详情":"编导与详情"}{links.length?<span className="rounded-full bg-primary/10 px-1.5 text-primary">{links.length}</span>:null}</button></div>
    <div className="pointer-events-none absolute bottom-4 left-4 z-10 max-xl:hidden max-w-[calc(100%-20rem)] rounded-xl border bg-background px-3 py-2 text-[11px] text-muted-foreground shadow-sm">{zoomPercent}% · 双击空白处添加文字 · 双指滚动平移 · Cmd/Ctrl+滚轮缩放 · 空格/中键拖动</div>
    <div className="absolute bottom-4 right-4 z-10 flex items-center gap-1 rounded-xl border bg-background p-1 shadow-lg"><span className="px-1 text-xs text-muted-foreground">{zoomPercent}%</span><button type="button" onClick={()=>setTool(value=>value==="select"?"pan":"select")} aria-pressed={tool==="pan"} className="inline-flex min-h-8 items-center gap-1 rounded-lg px-2 text-xs hover:bg-muted"><Hand className="size-3.5"/>{tool==="pan"?"手型：平移":"选择：框选"}</button><button type="button" aria-label="缩小" onClick={()=>zoomBy(1/1.2)} className="rounded-lg p-2 hover:bg-muted"><Minus className="size-3.5"/></button><button type="button" aria-label="放大" onClick={()=>zoomBy(1.2)} className="rounded-lg p-2 hover:bg-muted"><Plus className="size-3.5"/></button><button type="button" onClick={fitContent} className="inline-flex min-h-8 items-center gap-1 rounded-lg px-2 text-xs hover:bg-muted"><Maximize2 className="size-3.5"/>适合内容</button></div>
    {showAssets?<CanvasAssetPicker assets={assets} hasMore={assetsHasMore} loadingMore={loadingAssets} onLoadMore={()=>void loadMoreAssets()} onInsert={asset=>addNode(asset.assetType as "image"|"video",asset)} onClose={()=>setShowAssets(false)} onUpload={()=>void leaveCanvas("/assets")} uploadDisabled={navigating}/>:null}
    {showTemplates?<CanvasTemplateLibrary accountId={canvas.accountId} assets={assets} capabilities={capabilities} aspectRatio={templateRatio} onAspectRatio={setTemplateRatio} onInsert={insertTemplate} onClose={()=>setShowTemplates(false)} onUpload={()=>void leaveCanvas("/assets")} onLoadMoreAssets={()=>void loadMoreAssets()} hasMoreAssets={assetsHasMore} loadingAssets={loadingAssets}/>:null}
    {showGroups?<CanvasVisualGroups onChoicesChange={onGroupChoicesChange} document={doc} projectId={canvas.projectId} projectTitle={projectTitle} links={links} tasks={taskViews} busyGroup={busyGroup} busyPublishing={busyPublishing} onPatch={patchGroup} onGenerate={(id,nodeId)=>void generateGroup(id,nodeId)} onAdopt={adoptGroup} onDownload={id=>void downloadResult(id)} onClose={()=>setShowGroups(false)} onSelectNode={id=>{setSelectedId(id);setSelectedIds(new Set([id]));}} onOpenTemplates={()=>showPanel("templates")} onCreateOutput={createPublishOutput} onInspectNode={id=>{setSelectedId(id);setSelectedIds(new Set([id]));showPanel("inspector");}}/>:null}
    {contextPoint?<div className="absolute z-30 min-w-36 rounded-xl border bg-background p-1 shadow-xl" style={{left:contextPoint.clientX,top:contextPoint.clientY}}><button type="button" className="block w-full rounded px-2 py-2 text-left text-xs hover:bg-muted" onClick={()=>addNode("text",undefined,{x:contextPoint.x,y:contextPoint.y})}>添加文字</button><button type="button" className="block w-full rounded px-2 py-2 text-left text-xs hover:bg-muted" onClick={()=>addNode("image_generation",undefined,{x:contextPoint.x,y:contextPoint.y})}>添加图片生成</button></div>:null}
   </div>
   {showInspector?<aside className="max-h-[45vh] w-full shrink-0 space-y-4 overflow-y-auto border-t p-4 text-sm xl:max-h-none xl:w-80 xl:border-l xl:border-t-0"><h2 className="font-semibold">节点设置</h2>{selected?<><label className="block">名称<input value={selected.label} onChange={event=>updateNode({label:event.target.value})} className="mt-1 w-full rounded border bg-background p-2"/></label>{selected.type==="text"?<label className="block">内容<textarea value={selected.text} onChange={event=>updateNode({text:event.target.value} as Partial<CanvasNode>)} rows={7} className="mt-1 w-full rounded border bg-background p-2"/></label>:null}{selected.type==="image_generation"||selected.type==="video_generation"?<fieldset hidden={selected.type==="video_generation"} className="space-y-3"><label className="block">生成描述<textarea value={selected.prompt} onChange={event=>updateNode({prompt:event.target.value} as Partial<CanvasNode>)} rows={7} className="mt-1 w-full rounded border bg-background p-2"/></label><label className="block">模式<select value={selected.mode} onChange={event=>updateNode({mode:event.target.value as typeof selected.mode,referenceAssetId:undefined,referenceFileId:undefined,...(event.target.value==="image_to_video"?{aspectRatio:undefined}:{})} as Partial<CanvasNode>)} className="mt-1 w-full rounded border bg-background p-2">{selected.type==="image_generation"?<><option value="text_to_image" disabled={selected.visualMode==="real_person"}>文生图</option><option value="image_to_image">参考图生图</option></>:<><option value="text_to_video">文生视频</option><option value="image_to_video">首帧图生视频</option></>}</select></label>{selected.mode.startsWith("image_to_")?<AssetPicker showIdentity={false} ownerKey={`${workspaceKey}:${canvasId}:${selected.id}`} label="参考图片" source={{kind:"library",key:"canvas-inspector-reference",label:"素材库图片",allowedTypes:["image"],map:asset=>assetChoice(asset)}} value={selected.referenceAssetId?(()=>{const asset=assets.find(item=>item.id===selected.referenceAssetId);return {choiceKey:JSON.stringify([selected.referenceAssetId,selected.referenceFileId??null]),value:asset??{id:selected.referenceAssetId,currentFileId:selected.referenceFileId??"",name:"已选参考图",assetType:"image"},name:asset?.name??"已选参考图",identity:selected.referenceFileId?mediaIdentity({id:selected.referenceAssetId,currentFileId:selected.referenceFileId,name:asset?.name??"已选参考图",assetType:"image"}):null};})():null} onConfirm={choice=>updateNode({referenceAssetId:choice.value.id,referenceFileId:choice.identity?.file.assetFileId??choice.value.currentFileId} as Partial<CanvasNode>)} allowClear={selected.visualMode!=="real_person"} onClear={()=>updateNode({referenceAssetId:undefined,referenceFileId:undefined} as Partial<CanvasNode>)}/>:null}{selected.mode==="image_to_video"?<p className="text-xs text-muted-foreground">首帧图决定画幅，无需手动选择。</p>:<label className="block">画幅<select aria-label="画幅" value={selected.aspectRatio??selectedVisualGroup?.aspectRatio??""} onChange={event=>updateNode({aspectRatio:event.target.value||undefined} as Partial<CanvasNode>)} className="mt-1 w-full rounded border bg-background p-2">{!selectedVisualGroup?<option value="">模型默认</option>:null}{visualAspectRatios.map(ratio=><option key={ratio} value={ratio} disabled={ratioUnsupported(ratio)}>{coverAspectRatioLabel(ratio)}</option>)}</select>{selectedVisualGroup?<span className="mt-1 block text-xs text-muted-foreground">选择画幅会同步这组的全部图片生成页。</span>:null}{(selected.aspectRatio??selectedVisualGroup?.aspectRatio)==="21:9"?<span className="mt-1 block text-xs text-muted-foreground">公众号头图底稿，发布前请按平台要求裁切。</span>:null}</label>}{selected.type==="video_generation"?<label className="block">分辨率<select value={selected.resolution??"768P"} onChange={event=>updateNode({resolution:event.target.value as "768P"|"2K"} as Partial<CanvasNode>)} className="mt-1 w-full rounded border bg-background p-2"><option value="768P">768P</option>{capabilities.find(item=>item.mode===selected.mode)?.model?.toLowerCase()==="minimax-h3"?<option value="2K">2K</option>:null}</select></label>:null}{selected.type==="video_generation"?<label className="block">时长（秒）<input type="number" min={4} max={15} value={selected.durationSec??6} onChange={event=>updateNode({durationSec:Number(event.target.value)} as Partial<CanvasNode>)} className="mt-1 w-full rounded border bg-background p-2"/></label>:null}{(()=>{const capability=capabilities.find(item=>item.mode===selected.mode);return <p className="text-xs text-muted-foreground">{capability?.available?`当前模型：${capability.model}`:capability?.reason??"正在读取模型能力…"}</p>;})()}<button type="button" disabled={Boolean(busyNode)||Boolean(generationState(selected.id))||saveState==="conflict"||!selected.prompt.trim()||(selected.mode.startsWith("image_to_")&&!selected.referenceAssetId)||capabilities.find(item=>item.mode===selected.mode)?.available!==true} onClick={()=>void generate()} className="w-full rounded bg-primary px-3 py-2 text-primary-foreground disabled:opacity-50">{generationState(selected.id)??"生成"}</button></fieldset>:null}<button type="button" onClick={removeSelected} className="rounded border px-3 py-1 text-destructive">删除节点</button></>:<p className="text-muted-foreground">选择对象后可在这里调整参数，或与编导讨论。</p>}
    <div className="border-t pt-4"><div className="flex items-center justify-between"><h2 className="font-semibold">编导建议</h2><button type="button" onClick={()=>void refreshProposals()} className="text-xs underline">刷新</button></div><a onClick={event=>{if(event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;if(openCopilotLocally(event.currentTarget.href))event.preventDefault();}} href={copilotDeepLink("canvas",undefined,{kind:"canvas",id:canvasId,title:canvas.title},"请先读取当前画布，再提出我可以逐项审核的画布修改建议。",`surface:canvas:${canvasId}`)} className="mt-2 block rounded border px-3 py-2 text-center">和编导讨论这张画布</a>{proposals.filter(item=>item.status==="pending").map(item=><div key={item.id} className="mt-3 rounded border p-3"><p>{item.operations.length} 项建议 · 基于版本 {item.baseRevision}</p><ul className="mt-1 list-inside list-disc text-xs text-muted-foreground">{item.operations.map(op=><li key={op.operationId}><details><summary className="cursor-pointer">{({addNode:"新增节点",updateNode:"修改节点",moveNode:"移动节点",deleteNode:"删除节点",connect:"建立连接",disconnect:"移除连接"} as Record<string,string>)[op.type]??op.type}</summary><pre className="mt-1 max-h-40 overflow-auto rounded bg-muted p-2 text-xs whitespace-pre-wrap break-all">{JSON.stringify(op,null,2)}</pre></details></li>)}</ul><button type="button" disabled={saveState!=="saved"||item.baseRevision!==canvas.revision} onClick={()=>void applyProposal(item.id)} className="mt-2 rounded bg-primary px-3 py-1 text-primary-foreground disabled:opacity-50">应用到画布</button>{item.baseRevision!==canvas.revision?<p className="mt-1 text-xs text-muted-foreground">画布已更新，请让编导重新读取后提出建议。</p>:null}</div>)}</div>
    <div className="border-t pt-4"><h2 className="font-semibold">连线</h2>{doc.edges.length===0?<p className="mt-2 text-muted-foreground">暂无连线</p>:<div className="mt-2 space-y-2">{doc.edges.map(edge=><div key={edge.id} className="flex items-center justify-between gap-2 rounded border p-2 text-xs"><div className="min-w-0"><span className="block truncate">{doc.nodes.find(node=>node.id===edge.source)?.label||"对象"} → {doc.nodes.find(node=>node.id===edge.target)?.label||"对象"}</span>{legacyReferences.has(edge.id)&&doc.nodes.some(node=>node.id===edge.target&&(node.type==="image_generation"||node.type==="video_generation")&&!node.referenceAssetId)?<div className="mt-2 space-y-2"><p className="text-muted-foreground">保留当前设置，可重新使用连线参考。</p><Button size="sm" variant="outline" onClick={()=>useLegacyReference(edge.id)}>使用连线参考</Button></div>:null}</div><button type="button" aria-label={`移除连线 ${edge.id}`} className="shrink-0 text-destructive underline" onClick={()=>{const current=docRef.current;if(current)changeDoc({...current,edges:current.edges.filter(item=>item.id!==edge.id)});setSelectedEdgeId(null);}}>移除</button></div>)}</div>}</div>
    <div className="border-t pt-4"><h2 className="font-semibold">生成历史</h2>{[...attemptsRef.current].map(([nodeId])=><button key={nodeId} type="button" disabled={Boolean(busyNode)} onClick={()=>void recoverSubmission(nodeId)} className="mt-2 rounded border px-3 py-2 text-xs">核对原提交 · {doc.nodes.find(node=>node.id===nodeId)?.label||"生成节点"}</button>)}{links.length===0?<p className="mt-2 text-muted-foreground">暂无生成任务</p>:<div className="mt-2 space-y-3">{links.map(renderHistoryRow)}</div>}</div>
   </aside>:null}</div>
   <Dialog open={regenerateNode!==null} onOpenChange={open=>{if(!open)setRegenerateNode(null);}}><DialogContent><DialogHeader><DialogTitle>重新生成{doc.nodes.find(node=>node.id===regenerateNode)?.type==="video_generation"?"视频":"图片"}？</DialogTitle><DialogDescription>将按当前描述和参考素材生成一个新结果，已有结果和历史版本会保留。</DialogDescription></DialogHeader><DialogFooter><Button variant="outline" onClick={()=>setRegenerateNode(null)}>取消</Button><Button disabled={!regenerateNode||Boolean(regenerateNode&&generationState(regenerateNode))} onClick={()=>{const id=regenerateNode;setRegenerateNode(null);if(id)void generate(id,true);}}>确认重新生成</Button></DialogFooter></DialogContent></Dialog>
   {showArchiveConfirm?<div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"><div role="dialog" aria-modal="true" aria-labelledby="canvas-archive-title" className="w-full max-w-sm rounded-2xl bg-background p-5 shadow-2xl"><h2 id="canvas-archive-title" className="text-lg font-semibold">归档这张画布？</h2><p className="mt-2 text-sm leading-6 text-muted-foreground">画布会从列表中移开，已生成或加入作品的素材会保留。</p><div className="mt-5 flex justify-end gap-2"><button type="button" onClick={()=>setShowArchiveConfirm(false)} className="rounded-lg border px-4 py-2 text-sm">取消</button><button type="button" onClick={()=>{setShowArchiveConfirm(false);void archive();}} className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground">归档画布</button></div></div></div>:null}
  </main>;
}
