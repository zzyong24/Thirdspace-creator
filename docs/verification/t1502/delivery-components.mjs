// Node 25.9.0. 运行 node delivery-components.mjs <仓根> <版本标识> [画布记录数，默认 100]。
// 本脚本测组件请求及最终 DOM，不测真实往返耗时。各版本复用同一份固定输入。
// 只在独立临时目录生成 Vitest 配置和用例，所有业务端口为合成数据，禁止真实网络。
// 每个版本使用自己的生产组件、工作区生命周期、状态机、Vitest 及素材估算函数。
import {join, resolve} from "node:path";
import {tmpdir} from "node:os";
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,symlinkSync,realpathSync,rmSync} from "node:fs";
import {spawnSync} from "node:child_process";
import {createHash} from "node:crypto";
import assert from "node:assert/strict";
const [repo,label="candidate",countArg="100"]=process.argv.slice(2);
assert(repo,"用法 node delivery-components.mjs <仓根> <版本标识> [画布记录数]");
assert(["base","baseline","A","candidate","B"].includes(label),"版本标识应为 base、baseline、A、candidate 或 B");
const candidate=label==="candidate"||label==="B";
const root=realpathSync(resolve(repo)),front=join(root,"frontend"),count=Number(countArg);
assert(Number.isSafeInteger(count)&&count>=1&&count<=100);
const slash=p=>p.replaceAll("\\","/");
const digest=p=>createHash("sha256").update(readFileSync(p,"utf8").replaceAll("\r\n","\n")).digest("hex");
const files=["frontend/src/features/production/production-workbench.tsx","frontend/src/features/production/use-production-delivery.ts",
 "frontend/src/features/copilot/execution-task-card.tsx","frontend/src/features/creative-canvas/canvas-editor.tsx",
 "backend/src/modules/production/material-export.ts"];
const hashes=Object.fromEntries(files.map(f=>[f,digest(join(root,f))]));
const code=String.raw`
import {it,expect,vi,beforeEach,afterEach} from "vitest";
import {act,render,cleanup,screen} from "@testing-library/react";
import {appendFileSync} from "node:fs";
import {ProductionWorkbench} from "@/features/production/production-workbench";
import {CanvasEditor} from "@/features/creative-canvas/canvas-editor";
import * as lib from "@bench-backend/modules/production/material-export.ts";
import {canvasMaterialSelectionResource} from "@creatoros/contract";
const signal=vi.hoisted(()=>({handler:null,router:{push:vi.fn(),replace:vi.fn()},params:new URLSearchParams()}));
vi.mock("next/navigation",()=>({useRouter:()=>signal.router,useSearchParams:()=>signal.params}));
vi.mock("@/lib/http-transport",async original=>({...await original(),readCurrentAccountId:()=>"account-a",readCurrentGroupId:()=>null}));
vi.mock("@/lib/contract-client",()=>({client:new Proxy({},{
 get(_,name){if(typeof name!=="string"||name==="then")return undefined;return input=>signal.handler(name,input);}
})}));
// 沿用 T1062 组件测试的业务端口注入方式，保留工作区、生命周期和失效检查。
vi.mock("@/lib/creation-workspace-scope", async importOriginal => {
  const actual = await importOriginal<typeof import("@/lib/creation-workspace-scope")>();
  const {client: componentPorts} = await import("@/lib/contract-client");
  type Workspace = ReturnType<typeof actual.createCreationWorkspace>;
  type Operation = ReturnType<Workspace["capture"]>;
  const views = new WeakMap<Workspace, Workspace>();
  function portClient(base: Operation["client"], capture: () => Operation): Operation["client"] {
    const methods = new Map<PropertyKey, unknown>();
    return new Proxy(base, {
      get(target, key, receiver) {
        const port = Reflect.get(componentPorts, key);
        const original = Reflect.get(target, key, receiver);
        if (typeof port !== "function") return original;
        if (!methods.has(key)) methods.set(key, async (...args: unknown[]) => {
          const operation = capture();
          operation.assertCurrent();
          try { return await Reflect.apply(Reflect.get(componentPorts, key), componentPorts, args); }
          finally { operation.assertCurrent(); }
        });
        return methods.get(key);
      },
    });
  }
  function view(workspace: Workspace): Workspace {
    const cached = views.get(workspace);
    if (cached) return cached;
    const client = portClient(workspace.client, () => workspace.capture());
    const capture = (): Operation => {
      const operation = workspace.capture();
      return Object.freeze({...operation, client: portClient(operation.client, () => operation)});
    };
    const proxy = new Proxy(workspace, {
      get(target, key) {
        if (key === "client") return client;
        if (key === "capture") return capture;
        // Reflect读取原对象getter，signal/epoch始终是原factory当前值；不spread workspace。
        return Reflect.get(target, key, target);
      },
    });
    views.set(workspace, proxy);
    return proxy;
  }
  return {
    ...actual,
    createCreationWorkspace: (...args: Parameters<typeof actual.createCreationWorkspace>) => view(actual.createCreationWorkspace(...args)),
    useCreationWorkspace: (scope: Parameters<typeof actual.useCreationWorkspace>[0]) => view(actual.useCreationWorkspace(scope)),
    useCreationClient: () => view(actual.useCreationWorkspace(actual.useCreationScope())).client,
  };
});

const total=Number(process.env.DELIVERY_N);
const fakeStart=Date.parse("2026-12-25T02:00:00.000Z");
const fakeNow=new Date(fakeStart).toISOString();
const MB=1024*1024;
let calls,errors,backend,pending;
function emit(id,value){
 expect(errors).toEqual([]);
 expect(pending).toBe(value.guard?.blocked??0);
 appendFileSync(process.env.DELIVERY_LOG,JSON.stringify({id,calls,backend,...value})+"\n");
}
function routes(ports){
 signal.handler=async(name,input)=>{
  const n=calls[name]=(calls[name]??0)+1;
  pending++;
  if(!Object.hasOwn(ports,name)){errors.push("未声明调用 "+name);throw Error("未声明调用 "+name);}
  try{return await ports[name](input,n);}
  catch(error){errors.push(String(error));throw error;}
  finally{pending--;}
 };
}
async function tick(ms=0){await act(async()=>{await vi.advanceTimersByTimeAsync(ms);});}
async function settle(){for(let i=0;i<5;i++)await tick();}
beforeEach(()=>{
 calls={};pending=0;errors=[];backend={};localStorage.clear();sessionStorage.clear();
 vi.useFakeTimers();vi.setSystemTime(fakeStart);
 vi.stubGlobal("fetch",async()=>{errors.push("发生网络请求");throw Error("禁止联网");});
});
afterEach(()=>{cleanup();vi.clearAllTimers();vi.useRealTimers();vi.unstubAllGlobals();});

function canvasFeed(active){
 const canvas={id:"canvas-a",userId:"user-a",accountId:"account-a",title:"原画布",projectId:null,revision:2,
  document:{schemaVersion:1,viewport:{x:0,y:0,zoom:1},nodes:[{id:"generate-node",type:"image_generation",label:"原生成",
    position:{x:0,y:0},size:{width:350,height:430},prompt:"原描述",mode:"text_to_image"}],edges:[]},
  createdAt:fakeNow,updatedAt:fakeNow,archivedAt:null};
 const phase=i=>!active||i>0?"cancelled":Date.now()-fakeStart<15000?"running":"awaiting_confirmation";
 const anchor=i=>({canvasId:canvas.id,generationLinkId:"link-"+i,nodeId:"generate-node",attemptId:"attempt-00000000001-"+i,
    inputRevision:2,inputDigest:"a".repeat(64),taskId:"task-"+i});
 const task=i=>({id:"task-"+i,status:phase(i),runtimeStatus:phase(i),errorCode:null,errorMessage:null,
    inputData:{prompt:"原生成描述",mode:"text_to_image"}});
 const index=id=>{const i=Number(id.split("-")[1]);expect(i).toBeGreaterThanOrEqual(0);expect(i).toBeLessThan(total);return i;};
 const material=i=>{
  const origin={...anchor(i),resultId:"result-a",executionTaskId:"exec-a",callId:"call-a"};
  return canvasMaterialSelectionResource.parse(phase(i)==="awaiting_confirmation"?
    {status:"available",phase:"candidate",origin,file:{assetId:"asset-a",assetFileId:"file-a"},checksum:"a".repeat(64),
     assetType:"image",name:"原结果",assetStatus:"pending",taskStatus:"awaiting_confirmation"}:
    {status:"not_ready",reason:"尚无候选",...anchor(i)});
 };
 routes({
  getCanvas:async()=>canvas,listAssets:async()=>[],listProjects:async()=>[],listCanvasProposals:async()=>[],
  getCanvasGenerationCapabilities:async()=>({modes:[{mode:"text_to_image",available:true,model:"fixture",reason:null}]}),
  listCanvasNodeTasks:async input=>{
   expect(input.params.canvasId).toBe(canvas.id);
   const summaries=input.query?.includeTaskSummary===true;
   backend.summaryRows=(backend.summaryRows??0)+(summaries?total:0);
   return Array.from({length:total},(_,i)=>{
    const {generationLinkId,...a}=anchor(i);
    const at=new Date(fakeStart-i*1000).toISOString();
    return {...a,id:generationLinkId,mediaKind:"image",referenceFileId:null,referenceChecksum:null,
      resultAssetId:phase(i)==="awaiting_confirmation"?"asset-a":null,createdAt:at,updatedAt:at,
      ...(summaries?{taskSummary:task(i)}:{})};
   });
  },
  getTask:async({params})=>task(index(params.taskId)),
  getCanvasGenerationMaterial:async({params})=>material(index(params.generationLinkId)),
  getAssetFileDownloadUrl:async()=>({url:"/exact-original.png",fileName:"exact-original.png",expiresAt:"2027-01-01T00:00:00Z"}),
 });
}
for(const active of [false,true])it(active?"活动转待确认":"空闲画布",async()=>{
 canvasFeed(active);
 const {container}=render(<CanvasEditor canvasId="canvas-a"/>);
 const samples=[];
 for(const t of [0,5000,10000,15000,20000,25000,30000]){
  if(t!==0)await tick(5000);
  await settle();
  const value=container.textContent;
  expect(screen.getByLabelText("画布标题").value).toBe("原画布");
  const candidate=value.includes("最近结果 · 画布版本 2");
  const running=value.includes("生成中");
  expect(candidate).toBe(active&&t>=15000);
  expect(running).toBe(active&&t<15000);
  expect(value).not.toContain("读取失败");
  samples.push({t,candidate,running,list:calls.listCanvasNodeTasks??0,detail:calls.getTask??0,proof:calls.getCanvasGenerationMaterial??0});
 }
 const last=samples.at(-1);
 expect(last.list).toBe(active?4:1);
 expect(last.list).toBe(samples[3].list);
 emit(active?"canvas-active":"canvas-idle",{rows:total,virtualWindowMs:30000,samples,
  taskRequests:last.list+last.detail+last.proof,taskMutations:(calls.generateCanvasNode??0)+(calls.confirmTask??0)+(calls.saveCanvas??0)});
});

const props={projectId:"p-1",projectTitle:"测试项目",scriptText:"固定输入。",outputId:"out-1",
 initialStatus:"ready",initialSegmentCount:0,readVideoDuration:async()=>12};
const done={id:"render-final",execType:"video.render",status:"succeeded",projectId:"p-1",
 spec:{taskType:"video.render",goal:"成片",inputs:[],params:{},constraints:{}},
 manifest:null,adoptedAssetIds:["asset-final"],errorMessage:null,requestedAt:fakeNow};
const finalLink={id:"link-final",projectId:"p-1",contentOutputId:"out-1",entityType:"asset",entityId:"asset-final",
 role:"final",stage:"production",createdAt:fakeNow};
const page=(rows,q)=>rows.slice((q.page-1)*q.pageSize,q.page*q.pageSize);
function productionFeed(history,assetCount,role="cover"){
 // 历史用例中首 100 条为其他内容的用料，已关联的真实成片位于第 101 条。
 // 两版首次恢复不能依赖第 1 页看到该成片，需走成功回执及真实用料反查分支。
 const links=history?[...Array.from({length:100},(_,i)=>({...finalLink,id:"link-"+i,entityType:"artifact",entityId:"doc-"+i,role:"reference",stage:"research"})),finalLink]:
  Array.from({length:assetCount},(_,i)=>({...finalLink,id:"link-"+i,entityId:"asset-"+i,role,stage:"publish"}));
 const assets=links.filter(x=>x.entityType==="asset");
 const metadata=id=>({assetId:id,id,name:id+".png",fileSize:MB,mimeType:"image/png",assetType:"image"});
 const prod={id:"prod-1",outputId:"out-1",status:"ready"};
 // 旧组件可能一直重读。第 7 次起挂起，旧版的请求/写入数只计作观察下限。
 const guard={hit:false,limit:6,blocked:0};
 const completed={task:0,patch:0};
 const capped=async(n,value,key)=>{
  if(n>guard.limit){guard.hit=true;guard.blocked++;return new Promise(()=>{});}
  completed[key]++;
  return value;
 };
 routes({
  listAITasks:async()=>[],listTaskSteps:async()=>[],listTaskResults:async()=>[],listArtifacts:async()=>[],listPublications:async()=>[],
  listExecutionTasks:async()=>history?[done]:[],
  getExecutionTask:async({params},n)=>{expect(params.taskId).toBe(done.id);return capped(n,done,"task");},
  getOutputProduction:async({params})=>{expect(params.outputId).toBe("out-1");return prod;},
  getOutput:async({params})=>{expect(params.outputId).toBe("out-1");return {id:"out-1",projectId:"p-1",primaryAssetId:history?"asset-final":null};},
  patchOutput:async({params,body},n)=>{
   expect(params.outputId).toBe("out-1");expect(body).toEqual({primaryAssetId:"asset-final"});
   return capped(n,{id:"out-1",projectId:"p-1",primaryAssetId:"asset-final"},"patch");
  },
  getDownloadUrl:async({params})=>({url:"/mock/"+params.assetId+".mp4",fileName:"final.mp4",expiresAt:"2027-01-01T00:00:00Z"}),
  listMaterialLinks:async({query})=>{expect(query.projectId).toBe("p-1");return page(links,query);},
  listAssetUsage:async({params})=>links.filter(row=>row.entityType==="asset"&&row.entityId===params.assetId),
  getAsset:async({params})=>{expect(assets.some(a=>a.entityId===params.assetId)).toBe(true);return metadata(params.assetId);},
  estimateProductionMaterials:async({params})=>{
   // 真正调用新版本生产估算函数。测组件到业务端口的次数，另报合成元数据批次。
   expect(params.projectId).toBe("p-1");
   return lib.estimateMaterialExport({userId:"user-a",accountId:"account-a",source:"user",requestId:"bench"},"p-1",{
    listMaterialAssets:async()=>assets.map(a=>({assetId:a.entityId,role:a.role})),
    listAssetMetadata:async(_,ids)=>{
     (backend.metadataBatchSizes??=[]).push(ids.length);
     return ids.map(metadata);
    },
   });
  },
 });
 return {guard,completed};
}
it("历史成片已关联且已就绪",async()=>{
 const safety=productionFeed(true,1);
 const {container}=render(<ProductionWorkbench {...props}/>);
 await settle();await tick(5000);await settle();
 expect(container.querySelector('[data-slot="production-final-video"]')?.getAttribute("src")).toBe("/mock/asset-final.mp4");
 expect(calls.listAssetUsage).toBeGreaterThan(0);
 expect(calls.createMaterialLink??0).toBe(0);
 expect(calls.putOutputProduction??0).toBe(0);
 emit("history-linked-final",{virtualWindowMs:5000,...safety,preview:"asset-final",
  taskReads:calls.getExecutionTask??0,usageReads:calls.listAssetUsage??0,
  primaryReads:calls.getOutput??0,primaryWrites:calls.patchOutput??0,linkWrites:calls.createMaterialLink??0});
});
for(const n of [100,105])it("素材估算 "+n,async()=>{
 productionFeed(false,n);
 const {container}=render(<ProductionWorkbench {...props}/>);
 await settle();
 const text=container.querySelector('[data-slot="export-estimate"]')?.textContent??"";
 const mb=Number(text.match(/([\d.]+)\s*MB/)?.[1]);
 expect(Number.isFinite(mb)).toBe(true);
 expect(container.querySelector('[data-slot="export-materials"]')?.disabled).toBe(false);
 expect(calls.exportProductionMaterials??0).toBe(0);
 if(n===100||calls.estimateProductionMaterials)expect(mb).toBe(n);
 emit("estimate-"+n,{rows:n,displayedMB:mb,expectedMB:n,exact:mb===n,
  assetReads:calls.getAsset??0,listReads:calls.listMaterialLinks??0,estimateReads:calls.estimateProductionMaterials??0,
  materialRequests:(calls.getAsset??0)+(calls.listMaterialLinks??0)+(calls.estimateProductionMaterials??0)});
});
`;
const tmp=realpathSync(mkdtempSync(join(tmpdir(),"creatoros-delivery-components-"))),log=join(tmp,"samples.ndjson");
try{
 const modules=join(tmp,"node_modules");
 mkdirSync(modules);
 // node_modules 本身为临时实体目录，Vite 不会通过目录链接向仓库写入缓存。
 for(const dep of ["vite","vitest","jsdom","react","react-dom","@vitejs","@testing-library","@creatoros","next"]){
  const target=realpathSync(join(front,"node_modules",dep));
  symlinkSync(target,join(modules,dep),process.platform==="win32"?"junction":"dir");
 }
 const aliases={"@":slash(join(front,"src")),"@bench-backend":slash(join(root,"backend/src")),
   "server-only":slash(join(front,"src/test/empty-module.ts")),"client-only":slash(join(front,"src/test/empty-module.ts"))};
 const config=join(tmp,"vitest.config.mjs");
 writeFileSync(join(tmp,"package.json"),JSON.stringify({private:true,type:"module"}));
 writeFileSync(config,`import react from "@vitejs/plugin-react";
 export default {plugins:[react()],cacheDir:${JSON.stringify(slash(join(tmp,".cache")))},
  resolve:{alias:${JSON.stringify(aliases)},dedupe:["react","react-dom"]},
  server:{fs:{allow:${JSON.stringify([slash(tmp),slash(root),slash(realpathSync(join(front,"node_modules/react","..")))])}}},
  test:{environment:"jsdom",cache:false,retry:0,testTimeout:20000,
    include:["delivery.test.tsx"],setupFiles:[${JSON.stringify(slash(join(front,"src/test/setup.ts")))}]}};`);
 writeFileSync(join(tmp,"delivery.test.tsx"),code);
 const run=spawnSync(process.execPath,[join(front,"node_modules/vitest/vitest.mjs"),"run","--root",tmp,"--config",config,
  "--maxWorkers=1","--retry=0","--no-cache"],{cwd:tmp,encoding:"utf8",timeout:90000,maxBuffer:8*1024*1024,
   env:{...process.env,DELIVERY_N:String(count),DELIVERY_LOG:log,NO_COLOR:"1",TZ:"Asia/Shanghai"}});
 if(run.error||run.status!==0){
  process.stderr.write((run.stdout??"")+(run.stderr??""));
  throw run.error??Error("组件自检失败 "+run.status);
 }
 const rows=readFileSync(log,"utf8").trim().split(/\r?\n/).map(x=>JSON.parse(x));
 assert.deepEqual(rows.map(row=>row.id).sort(),
  ["canvas-active","canvas-idle","estimate-100","estimate-105","history-linked-final"]);
 if(candidate){
  const history=rows.find(row=>row.id==="history-linked-final");
  assert.equal(history.primaryWrites,0);
  assert.equal(history.guard.hit,false);
  assert.ok(history.usageReads>0);
  assert.ok(rows.filter(row=>row.id.startsWith("estimate-")).every(row=>row.exact));
 }
 const common={label,os:process.platform,arch:process.arch,node:process.version,fixtureHash:createHash("sha256").update(code.replaceAll("\r\n","\n")).digest("hex")};
 console.log(JSON.stringify({...common,id:"environment",hashes}));
 for(const row of rows)console.log(JSON.stringify({...common,...row}));
}finally{rmSync(tmp,{recursive:true,force:true,maxRetries:3,retryDelay:100});}
