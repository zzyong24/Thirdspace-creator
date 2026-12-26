// T-1505. 所有导入均由调用方传入的仓根解析。测试只用 PGlite 内存数据库和可重复合成的字节。
import {pathToFileURL} from "node:url";
import assert from "node:assert/strict";
import { join } from "node:path";
import { crc32 as referenceCrc } from "node:zlib";

const time = "2026-12-25T02:00:00.000Z";
const owner = {userId:"u",requestId:"bench",source:"user"};
const iso = n => new Date(Date.parse(time) + n * 1000).toISOString();

async function materialCases(load) {
  const {crc32,aggregateMaterialExport} = await load("modules/production/material-export");
  const payload = new Uint8Array(4 * 1024 * 1024);
  const blobs = new Map();
  const width = payload.length / 16;
  for (let j=0;j<16;j++) {
    const bytes=payload.subarray(j*width,(j+1)*width);
    for(let i=0;i<bytes.length;i++) bytes[i]=((i*73+(i>>8)*11+(i>>14)+j*67)^(i>>>3))&255;
    blobs.set("a"+j,bytes);
  }
  const links = [...blobs.keys(),"missing","archive"].map(assetId=>({assetId,role:"broll"}));
  const name = id => id==="missing"?"缺失.mp4":id==="archive"?"跳过.zip":"合成"+id+".mp4";
  const ports = {
    getProjectTitle:async()=>"合成测试",listMaterialAssets:async()=>links,
    getAssetName:async(_,id)=>name(id),
    getAssetBytes:async(_,id)=>blobs.has(id)?{bytes:blobs.get(id),mimeType:"video/mp4"}:null,
    getScriptText:async()=>"一句可核对的口播。",
    getVideoDecisions:async()=>({scenes:[{title:"合成场景",startSec:0,endSec:3,summary:"配对检验"}],
      broll:[{sceneIdx:0,assetId:"a0",at:0,durationSec:1}],cards:[],subtitles:[]}),
  };
  const expected=referenceCrc(payload);
  return [
    {id:"t1505-crc32-4m",run:async()=>crc32(payload),check:value=>assert.equal(value,expected)},
    {
      id:"t1505-material-zip-4m",
      // 返回零拷贝视图，完整归档的跨版本深比较及本地校验均由外层在计时后执行。
      async run(){
        const result=await aggregateMaterialExport(owner,{projectId:"p",nowIso:time},ports);
        const bytes=result.zipBytes;
        return Buffer.from(bytes.buffer,bytes.byteOffset,bytes.byteLength);
      },
      check(bytes){
        assert.ok(Buffer.isBuffer(bytes) && bytes.length>payload.length && bytes.length<5*1024*1024);
        const u16=pos=>bytes.readUInt16LE(pos),u32=pos=>bytes.readUInt32LE(pos);
        const end=bytes.length-22,central=u32(end+16),files=new Map();
        const decode=b=>new TextDecoder("utf-8",{fatal:true}).decode(b);
        assert.equal(u32(end),0x06054b50);
        assert.equal(u16(end+8),blobs.size+3);
        assert.equal(u16(end+10),u16(end+8));
        assert.equal(central+u32(end+12),end);
        let at=0,c=central;
        for(let k=0;k<u16(end+10);k++){
          assert.equal(u32(at),0x04034b50);assert.equal(u32(c),0x02014b50);assert.equal(u32(c+42),at);
          assert.equal(u16(at+8),0);assert.equal(u16(c+10),0);
          assert.equal(u16(at+6)&0x800,0x800);assert.equal(u16(c+8)&0x800,0x800);
          const title=decode(bytes.subarray(at+30,at+30+u16(at+26)));
          assert.equal(title,decode(bytes.subarray(c+46,c+46+u16(c+28))));assert.ok(!files.has(title));
          const from=at+30+u16(at+26)+u16(at+28),size=u32(at+18);
          for(const s of [u32(at+22),u32(c+20),u32(c+24)])assert.equal(s,size);
          const value=bytes.subarray(from,from+size);
          assert.equal(referenceCrc(value),u32(at+14));assert.equal(u32(at+14),u32(c+16));
          files.set(title,value);
          at=from+size;c+=46+u16(c+28)+u16(c+30)+u16(c+32);
        }
        assert.equal(at,central);assert.equal(c,end);
        for(const [id,data] of blobs)assert.equal(Buffer.compare(files.get("素材/"+name(id)),data),0);
        assert.match(decode(files.get("口播稿.md")),/一句可核对的口播/);
        assert.match(decode(files.get("README-编导说明.md")),/合成测试/);
        assert.match(decode(files.get("manifest.txt")),/缺失\.mp4/);
        assert.doesNotMatch(decode(files.get("manifest.txt")),/跳过\.zip/);
      },
    },
  ];
}

// 真实服务读取与原页面同一组的 100 条记录，其中 10 条在当前窗口。
// 旧分支只消费完整总览的 workspace，新分支读专用工作区。其余页面投影不在本段计时。
async function groupCase({base,load,deps,ctx,client,groups,accounts,projects,accountId}){
  const {createAnalyticsRepository}=await load("modules/analytics/analytics.repository");
  const {createAnalyticsService}=await load("modules/analytics/analytics.service");
  const {createPublishingService}=await load("modules/publishing/publishing.service");
  const {createDashboardApplication}=await load("application/queries/dashboard");
  const {createGroupWorkspaceApplication}=await load("application/queries/group-workspace");
  const {resolveImportedPublicationIdsInBatch}=await load("application/queries/imported-publication-ids");
  const publishing=createPublishingService({...deps,publisher:{}});
  const analytics=createAnalyticsService({
    repo:createAnalyticsRepository(deps.db,deps),
    publishing:{resolvePublication:(c,id)=>publishing.getPublication(c,id)},
  });
  const g=ctx.groupId;
  assert.match(g,/^[\w-]+$/);assert.match(accountId,/^[\w-]+$/);
  await client.exec(`
    INSERT INTO projects(id,user_id,group_id,account_id,title,creation_mode,status,current_stage,started_at,created_at,updated_at)
    SELECT 'p'||i,'u','${g}',NULL,'标题'||i,'guided','active','publishing','${time}','${time}','${time}' FROM generate_series(0,99) s(i);
    INSERT INTO content_outputs(id,project_id,group_id,title,content_type,status,created_at,updated_at)
    SELECT 'o'||i,'p'||i,'${g}','成片'||i,'video','published','${time}','${time}' FROM generate_series(0,99) s(i);
    INSERT INTO publications(id,user_id,group_id,account_id,content_output_id,platform,account_reference,status,current_revision_id,published_at,created_at,updated_at)
    SELECT 'pub'||i,'u','${g}','${accountId}','o'||i,'douyin','甲','published','rev'||i,CASE WHEN i<10 THEN '${time}' ELSE '2026-02-17T02:00:00.000Z' END,'2026-02-17T02:00:00.000Z','${time}' FROM generate_series(0,99) s(i);
    INSERT INTO publication_revisions(id,user_id,publication_id,title,created_at)
    SELECT 'rev'||i,'u','pub'||i,'标题'||i,'${time}' FROM generate_series(0,99) s(i);
    INSERT INTO metric_snapshots(id,publication_id,user_id,group_id,account_id,source,captured_at,created_at,raw_metrics)
    SELECT 's'||i||'x'||d,'pub'||i,'u','${g}','${accountId}','platform_api','2026-12-'||(22+d)||'T02:00:00.000Z','${time}',jsonb_build_object('views',CASE WHEN i=0 THEN 0 ELSE 1170+d*10 END,'likes',60,'comments',12)
    FROM generate_series(0,99) s(i) CROSS JOIN generate_series(0,3) AS z(d) WHERE i<>1;
  `);
  const calendar={getCalendarRequestContext:async()=>({today:"2026-12-25",effectiveTimezone:"Asia/Shanghai"}),
    listGroupCalendar:async()=>({rows:[],total:0}),getGroupCadence:async()=>null};
  const dashboard=createDashboardApplication({
    projectsService:projects,publishingService:publishing,analyticsService:analytics,
    learningsService:{getSuggestions:async()=>[]},executionService:{list:async()=>({rows:[]})},
    candidateService:{listCandidates:async()=>({rows:[]})},platformAccountService:accounts,
    contentCalendarService:calendar,notificationsServiceForQuery:{getUnreadCount:async()=>0},
    resolveImportedPublicationIds:c=>resolveImportedPublicationIdsInBatch(c,{projects,publishing}),
  });
  const app=createGroupWorkspaceApplication({groups,projects,publishing,analytics,nativeReports:{},dashboard,now:deps.now});
  const win={startDate:"2026-12-01",endDate:"2026-12-30"};
  let last;
  return {
    id:"t1505-publishing-daily-workspace-100",
    async run() {
      last=base?await app.get(ctx,g,win):await app.getWorkspace(ctx,g,win);
      return last.workspace;
    },
    check(w){
      if(base){assert.equal(last.error,null);assert.equal(last.scheduleReminderReadState.state,"ready");}
      assert.equal(w.groupId,g);assert.equal(w.publicationCount,10);assert.equal(w.contentCount,10);
      assert.equal(w.videoViews,9600);assert.equal(w.articleReads,null);
      assert.equal(w.platforms.find(v=>v.platform==="douyin")?.sampleCount,9);
      assert.equal(w.accounts.length,1);assert.equal(w.accounts[0].id,accountId);
      assert.equal(w.startDate,win.startDate);assert.equal(w.endDate,win.endDate);
    },
  };
}

// 40 条已取消历史，均无结果。只计本地数据路径，不计浏览器布局和 IPC。
// 基线复现编辑器原顺序，先读取清单，再每批 8 条取任务和文件证明。
// 新版调用实际编辑器的 createTaskViewReader，命中摘要时无需再取任务或空结果。
async function canvasCase({base,load,fromRoot,deps,ctx}){
  const {createCreativeCanvasService}=await load("modules/creative-canvas/creative-canvas.service");
  const {createAiService}=await load("modules/ai/ai.service");
  const {aiTasks}=await load("schema/ai");
  const {canvasGenerationLinks}=await load("schema/creative-canvas");
  const {canvasGenerationLinkResource}=await fromRoot("contract/src/resources/creative-canvas.ts");
  const {canvasMaterialSelectionResource}=await fromRoot("contract/src/resources/canvas-material-selection.ts");
  const createReader=base?null:(await fromRoot("frontend/src/features/creative-canvas/canvas-task-views.ts")).createTaskViewReader;
  const aiFor=db=>createAiService({...deps,db});
  const canvas=createCreativeCanvasService(deps.db,{
    now:deps.now,resolveCapability:async()=>({provider:"minimax",model:"image-01"}),
    readTask:(c,id,db)=>aiFor(db).getTask(c,id),
    readTaskResults:(c,id,db)=>aiFor(db).listResults(c,id),
  });
  const created=await canvas.create(ctx,{title:"合成画布"});
  const nodeId="test-node";
  const doc={schemaVersion:1,viewport:{x:0,y:0,zoom:1},edges:[],nodes:[
    {id:nodeId,type:"image_generation",position:{x:0,y:0},label:"镜头",prompt:"山间日出",mode:"text_to_image"},
  ]};
  const saved=await canvas.save(ctx,created.id,{expectedRevision:created.revision,document:doc});
  const snapshot=await canvas.prepareGenerateProposal(ctx,created.id,{baseRevision:saved.revision,nodeId});
  const input=snapshot.inputData;
  const scope={userId:ctx.userId,accountId:null,groupId:ctx.groupId,
    groupVersion:input.canvasOwner.groupVersion,membershipVersion:input.canvasOwner.membershipVersion};
  const samples=Array.from({length:40},(_,i)=>({id:"gen-"+i,taskId:"task-"+i,attemptId:"fixture-attempt-"+String(i).padStart(4,"0"),at:iso(-i)}));
  await deps.db.insert(aiTasks).values(samples.map(row=>({
    ...scope,id:row.taskId,taskType:"asset.generate",status:"cancelled",attemptId:row.attemptId,
    idempotencyKey:row.attemptId,inputData:input,requestedAt:row.at,completedAt:row.at,
  })));
  await deps.db.insert(canvasGenerationLinks).values(samples.map(row=>({
    ...scope,id:row.id,canvasId:created.id,nodeId,attemptId:row.attemptId,taskId:row.taskId,
    inputDigest:snapshot.inputDigest,inputRevision:saved.revision,inputJson:input,createdAt:row.at,updatedAt:row.at,
  })));
  const ai=aiFor(deps.db);
  let taskReads=0,selectorReads=0;
  const client={
    getTask:({params})=>{taskReads++;return ai.getTask(ctx,params.taskId);},
    getCanvasGenerationMaterial:({params})=>{selectorReads++;return canvas.getGenerationMaterial(ctx,params.canvasId,params.generationLinkId);},
  };
  const parse=canvasGenerationLinkResource.array();
  return {
    id:"t1505-canvas-40",
    async run(){
      taskReads=0;selectorReads=0;
      const rows=parse.parse(await canvas.listTasks(ctx,created.id,!base));
      const reader=createReader?.(client,created.id,()=>{},cause=>String(cause));
      const out=[];
      for(let offset=0;offset<rows.length;offset+=8){
        out.push(...await Promise.all(rows.slice(offset,offset+8).map(async row=>{
          let view;
          if(base){
            const task=await client.getTask({params:{taskId:row.taskId}});
            const selection=canvasMaterialSelectionResource.parse(await client.getCanvasGenerationMaterial({
              params:{canvasId:created.id,generationLinkId:row.id},
            }));
            view={status:task.status,runtimeStatus:task.runtimeStatus,errorCode:task.errorCode,
              prompt:task.inputData.prompt,mode:task.inputData.mode,
              assetId:selection.status==="available"?selection.file.assetId:null,
              resultId:selection.status==="available"?selection.origin.resultId:null};
          }else view=await reader(row,"preview");
          return {link:row.id,taskId:row.taskId,status:view.status,runtimeStatus:view.runtimeStatus??null,
            errorCode:view.errorCode??null,prompt:view.prompt,mode:view.mode,assetId:view.assetId,resultId:view.resultId};
        })));
      }
      return out;
    },
    check(rows){
      assert.equal(taskReads,base?40:0);assert.equal(selectorReads,base?40:0);
      assert.equal(rows.length,samples.length);
      for(const [i,row] of rows.entries()){
        assert.equal(row.taskId,samples[i].taskId);assert.equal(row.link,samples[i].id);
        assert.equal(row.status,"cancelled");assert.equal(row.assetId,null);assert.equal(row.resultId,null);
        assert.equal(row.prompt,doc.nodes[0].prompt);assert.equal(row.mode,doc.nodes[0].mode);
      }
    },
  };
}

export async function prepare({base,require,root}){
  const fromRoot=file=>import(pathToFileURL(require.resolve(join(root,file))).href);
  const load=part=>fromRoot("backend/src/"+part+".ts");
  const {createDb}=await load("db");
  const {createAccountGroupService,createPlatformAccountService}=await load("modules/platform-account/index");
  const {createProjectsService}=await load("modules/projects/projects.service");
  const {createProjectsTransport}=await load("modules/projects/projects.transport");
  const {createProjectRepository}=await load("modules/projects/projects.repository");
  const {createAssetsService}=await load("modules/assets/assets.service");
  const {createAssetRepository}=await load("modules/assets/assets.repository");
  const {createPageReadRevisionReader}=await load("application/page-read-revision");
  const {ENDPOINTS}=await fromRoot("contract/src/index.ts");
  const cases=await materialCases(load);
  const {db,client}=await createDb();
  try {
    let sequence=0,tick=0,patches=0;
    const deps={db,now:()=>time,nextId:p=>p+"-"+(++sequence)};
    const groups=createAccountGroupService(deps),accounts=createPlatformAccountService(deps);
    const initial=await groups.create(owner,{name:"合成组",idempotencyKey:"bench-t1505-group"});
    const ctx={...owner,groupId:initial.id,accountId:null,groupVersion:initial.version};
    const account=await accounts.createAccount(ctx,{platform:"douyin",accountHandle:"甲",externalAccountId:"synthetic-account"});
    ctx.groupVersion=(await groups.get(ctx,initial.id)).version;
    const assets=createAssetsService(createAssetRepository(db,deps),async()=>{throw Error("不得读取外部对象");},deps);
    const repo=createProjectRepository(db);
    const projects=createProjectsService(repo,{...deps,now:()=>iso(++tick),
      assertPrimaryAssetOwned:(c,id)=>assets.getAsset(c,id)});
    const workspace=await groupCase({base,load,deps,ctx,client,groups,accounts,projects,accountId:account.id});
    const canvas=await canvasCase({base,load,fromRoot,deps,ctx});
    // 用已真实关联的成片演练服务端收到重复 PATCH 的情况，未测前端已跳过 PATCH 的快路径。
    await client.exec(`
      INSERT INTO assets(id,user_id,group_id,account_id,asset_type,name,created_at,updated_at)
        VALUES ('asset','u','${ctx.groupId}',NULL,'video','合成成片','${time}','${time}');
      INSERT INTO material_links(id,user_id,group_id,account_id,project_id,content_output_id,entity_type,entity_id,role,stage,created_at)
        VALUES ('link','u','${ctx.groupId}',NULL,'p0','o0','asset','asset','final','production','${time}');
      UPDATE content_outputs SET primary_asset_id='asset' WHERE id='o0';
    `);
    const readRevision=createPageReadRevisionReader(db),start=Number(await readRevision());
    const transport=createProjectsTransport(()=>({service:projects,repo}));
    const ep=ENDPOINTS.patchOutput;
    const input={params:{outputId:"o0"},query:undefined,body:{primaryAssetId:"asset"}};
    cases.push({
      id:"t1505-same-primary",
      async run(){
        const result=ep.response.parse((await transport.request(ep,input,ctx)).data);
        patches++;
        return {id:result.id,title:result.title,primaryAssetId:result.primaryAssetId};
      },
      check(value){assert.deepEqual(value,{id:"o0",title:"成片0",primaryAssetId:"asset"});},
    },canvas,workspace);
    return {cases,async close(){
      try{
        const count=Number((await client.query("SELECT count(*) AS n FROM project_activities WHERE event_type='output_primary_asset_set'")).rows[0].n);
        const delta=Number(await readRevision())-start;
        assert.equal(count,base?patches:0,"重复关联活动数");
        assert.equal(delta,base?patches:0,"页面版本增量");
      } finally {await client.close();}
    }};
  }catch(error){await client.close();throw error;}
}
