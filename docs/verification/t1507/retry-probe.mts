/** 只在自有构建与空用户目录执行。原入口 <root> pi|codex 保留对照行为。
 * 加 --fixed 时重建聊天宿主和 Worker，复用同一内存 PGlite，按受控时钟核对冷却边界。 */
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {once} from "node:events";
import {resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {setTimeout as wait} from "node:timers/promises";
import {codexAssembly, codexSpec, isolate} from "../t1497/loopback.mts";

const root=resolve(process.argv[2]), engine=process.argv[3];
assert(["pi","codex"].includes(engine));
const fixed=process.argv.slice(4).includes("--fixed");
const fault=process.argv.slice(4).find(s=>s.startsWith("--fault="))?.slice(8)??"429";
assert(fault==="429" || (fixed && engine==="pi" && ["503","reset","mixed"].includes(fault)));
const failureAt=(n:number)=>fault==="mixed"?["429","reset","503","reset"][n-1]:fault;
const answer="48 除以 6 等于 8。";
const checks={restartScope:"chat-runtime",restarts:0,earlyClaimsBlocked:0,resumes:0,observations:0};
const load=(file:string)=>import(pathToFileURL(resolve(root,file)).href);
const diagnostic=fixed?await load("contract/src/provider-error-detail.ts"):null;
const backend=(file:string)=>load("backend/src/modules/"+file+".ts");
const {createDb,executionTasks,executionCalls,aiMessages,eq}=await load("backend/src/index.ts");
const {createChatProductionRuntime}=await backend("ai-runtime/chat-production-runtime");
const {createAiRepository}=await backend("ai/ai.repository");
const {createPersistentTaskService}=await backend("execution/persistent-task.service");
const {chatExecutionResponse}=await load("frontend/src/server/chat-execution-stream.ts");
const {db,client}=await createDb();
const ctx={userId:"fixture",accountId:"isolated-retry",requestId:"t1507",source:"user"};
let n=0,time=Date.now(), requests=0, worker=0, credentialReads=0, host, cleanup;
const clock=()=>new Date(time).toISOString();
const codes:string[]=[], rows:any[]=[];
const repo=createAiRepository(db,{now:clock,nextId:(s:string)=>s+(++n),userId:ctx.userId,accountId:ctx.accountId});
const opts={
  entryPath:resolve(root,"ai-worker/dist/execution-worker.cjs"),
  modelConcurrency:2,
  now:clock,
  budget:{maxCalls:48,maxTokens:1e6,deadlineMs:600000},
  onError:(code:string)=>codes.push(code),
  assertProject:async()=>{},resolveTools:async()=>({}),
  resolveModelCredential:async()=>{
    credentialReads++;
    return engine==="codex"?codexSpec:{apiFormat:"openai_chat",baseUrl:"http://127.0.0.1:"+server.address().port+"/v1",model:"fixture",token:"fixture"};
  },
};
const makeHost=()=>createChatProductionRuntime(db,{...opts,workerId:"isolated-"+(++worker)});
const server=createServer((req,res)=>{
  req.resume();
  req.once("end",()=>{
    const path=engine==="codex"?"/v1/responses":"/v1/chat/completions";
    if(req.method!=="POST"||req.url!==path)return res.writeHead(404).end();
    requests++;
    if(fixed&&engine==="pi"&&requests===5){
      const frame=(delta:object,finish_reason:string|null)=>"data: "+JSON.stringify({
        id:"fixture",object:"chat.completion.chunk",created:1,model:"fixture",
        choices:[{index:0,delta,finish_reason}],
        ...(finish_reason?{usage:{prompt_tokens:2,completion_tokens:3,total_tokens:5}}:{}),
      })+"\n\n";
      res.writeHead(200,{"content-type":"text/event-stream"});
      res.end(frame({content:answer},null)+frame({},"stop")+"data: [DONE]\n\n");
      return;
    }
    // 网络仅在回环。即使恢复出现失控，第九次由测试台保护性拒绝，结果视为失败。
    const failure=failureAt(requests);
    if(requests<=8 && failure==="reset"){
      // 请求体已读完，在首个响应字节前断开。与已经交付部分正文的故障分开。
      req.socket.destroy();
      return;
    }
    if(requests<=8 && failure==="503"){
      res.writeHead(503,{"content-type":"application/json","retry-after":"3"});
      res.end(JSON.stringify({error:{type:"server_error",code:"service_unavailable",message:"local-503-probe"}}));
      return;
    }
    res.writeHead(requests<=8?429:400,{"content-type":"application/json","retry-after":"3"});
    res.end(JSON.stringify({error:{type:"rate_limit_error",code:"rate_limit_exceeded",message:"local-rate-probe"}}));
  });
});
try{
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  if(engine==="codex")cleanup=await isolate(server.address().port);
  const conv=await repo.createConversation({title:"local-fixture",projectId:null,scope:"global"});
  const m=await repo.createMessage(conv.id,{role:"user",content:"48 除以 6 是多少？",attachments:[],modelMetadata:{}});
  const params={conversationId:conv.id,sourceMessageId:m.id};
  const assemble=async()=>({
    ...(engine==="codex"?codexAssembly:{}),
    capability:"copilot.assist",system:"本机受控实验",messages:[{role:"user",content:m.content}],maxSteps:6,maxOutputTokens:128,tools:[],
  });
  host=makeHost();
  const input=await host.submit(ctx,params,assemble);
  const id=input.executionTaskId;
  const snapshot=async()=> (await db.select().from(executionTasks).where(eq(executionTasks.id,id)))[0];
  const inspect=async()=>{
    const r=await snapshot();
    const calls=await db.select().from(executionCalls).where(eq(executionCalls.executionTaskId,id));
    assert(!calls.some(c=>c.kind==="tool"));
    return {attempt:r.attempt,status:r.status,reason:r.lastErrorCode,requests,ledger:calls.length,
      retryMs:r.retryAt?Date.parse(r.retryAt)-time:null,
      budget:[r.executionBudget.maxCalls,r.executionBudget.maxAttempts??null,r.deadlineAt],
      onlyModels:calls.every(c=>["model","external_agent"].includes(c.kind)),
      tools:calls.filter(c=>c.kind==="tool").length};
  };
  const observe=async(status?:string)=>{
    const before=requests;
    const res=chatExecutionResponse(host,ctx,{...input,conversationId:conv.id},AbortSignal.timeout(10000));
    const decoder=new TextDecoder();
    let content="";
    for await(const bytes of res.body)content+=decoder.decode(bytes,{stream:true});
    assert(!content.includes("local-rate-probe")&&!content.includes("local-503-probe"));
    if(fixed){
      assert.equal(requests,before,"订阅不应触发模型请求");
      assert.equal(res.headers.get("x-execution-task-id"),id);
      const frames=content.trim().split(/\r?\n\r?\n/);
      assert.equal(frames.pop(),"data: [DONE]");
      const events=frames.map(frame=>JSON.parse(frame.replace(/^data: /,"")));
      assert.equal(events[0]?.messageId,"chat:"+m.id);
      assert.deepEqual(events.findLast(e=>e.type==="message-metadata")?.messageMetadata.execution,
        {executionTaskId:id,status,...(status==="waiting_user"?{attempt:requests}:{})});
      const errors=events.filter(e=>e.type==="error").map(e=>e.errorText);
      const success=status==="succeeded";
      assert.deepEqual(errors,success?[]:[engine==="pi"?diagnostic.CHAT_MODEL_RETRY_PAUSED_MESSAGE:"CODEX_MODEL_RATE_LIMITED"]);
      assert.equal(events.filter(e=>e.type==="text-delta").map(e=>e.delta).join(""),success?answer:"");
      checks.observations++;
      return success?"answer":engine==="pi"?"paused":"limited";
    }
    return /CODEX_MODEL_RATE_LIMITED/.test(content)?"limited":/CHAT_RESULT_UNCONFIRMED/.test(content)?"unconfirmed":"other";
  };
  const run=async(previous:number)=>{
    const deadline=Date.now()+45000;
    for(;;){
      const r=await snapshot();
      if(r.attempt>previous&&!["queued","running"].includes(r.status))break;
      assert(Date.now()<deadline,"未收到新回执 "+r.status);
      await wait(75);
    }
    const row=await inspect();
    if(row.status==="unknown_result"||row.status==="waiting_user"||(fixed&&row.status==="succeeded"))row.stream=await observe(row.status);
    rows.push(row);
    await host.stop(); host=undefined;
  };
  await run(0);
  const service=createPersistentTaskService(db,{now:clock});
  if(fixed){
    const scan=()=>service.recoverExpiredLeases({includeSafeUnknownResults:true,kinds:["ai_task"]});
    const cannotClaim=async(workerId:string)=>{
      assert.equal(await service.claimTask({taskId:id,workerId}),null);
      assert.equal(await service.claimNext({kinds:["ai_task"],workerId}),null);
    };
    const verify=async(round:number,status:string)=>{
      const r=await snapshot();
      assert.equal(r.status,status);
      assert.equal(r.attempt,round);
      assert.equal(requests,round,"每轮只允许一个本地请求");
      const calls=await db.select().from(executionCalls).where(eq(executionCalls.executionTaskId,id));
      calls.sort((a,b)=>a.sequence-b.sequence);
      assert.equal(calls.length,round);
      if(engine==="codex"){
        assert.equal(r.lastErrorCode,"CODEX_MODEL_RATE_LIMITED");
        assert.equal(r.lastErrorMessage,diagnostic.CODEX_TURN_STOP_MESSAGES.CODEX_MODEL_RATE_LIMITED);
        assert.deepEqual(calls.map(c=>[c.kind,c.status,c.startedAttempt]),[["external_agent","unknown",1]]);
      }else{
        for(const [index,call] of calls.entries()){
          assert.equal(call.kind,"model");
          assert.equal(call.startedAttempt,index+1);
          assert.equal(call.operationKey,r.payload.modelInput.operationKey+"/model/1");
          assert.equal(call.retryOfCallId,calls[index-1]?.id??null);
          if(index===4)assert.equal(call.status,"settled");
          else assert(call.status==="superseded" || (call.status==="rejected"&&call.rejectionCode==="CHAT_MODEL_RETRYABLE_REJECTION"));
        }
        if(status!=="succeeded")assert.equal(r.retryOfCallId,calls.at(-1).id);
        if(status==="waiting_user"){
          assert.equal(r.lastErrorCode,"CHAT_MODEL_RETRY_PAUSED");
          assert.equal(r.lastErrorMessage,diagnostic.CHAT_MODEL_RETRY_PAUSED_MESSAGE);
        }
      }
      return r;
    };
    const restart=async(round:number,status:string)=>{
      const before=await verify(round,status);
      await scan();
      await cannotClaim("unattended-restart");
      host=makeHost();
      const replay=await host.submit(ctx,params,async()=>assert.fail("重复提交不能重新装配"));
      assert(replay.replayed&&replay.executionTaskId===id&&replay.sourceMessageId===m.id);
      const stream=await observe(status);
      await host.stop();host=undefined;
      const after=await verify(round,status);
      assert.equal(after.retryAt,before.retryAt);
      assert.equal(after.retryOfCallId,before.retryOfCallId);
      rows.push({...await inspect(),stream,restart:++checks.restarts});
    };
    if(engine==="codex"){
      for(let i=0;i<3;i++){
        time+=65000;
        await restart(1,"unknown_result");
      }
    }else{
      const resume=async(round:number)=>service.command(ctx,{taskIds:[id],command:"resume",idempotencyKey:"continue-"+round});
      for(let round=1;round<=4;round++){
        const status=round<3?"retry_wait":"waiting_user";
        const r=await verify(round,status);
        const due=Date.parse(r.retryAt);
        if(failureAt(round)==="reset")assert(due>time,"断开后仍需退避");
        else assert(due-time>=3000,"未完整保存上游三秒冷却");
        if(round===4){
          // 重放上一轮命令和超时重启都不应放行第五轮。
          await resume(3);
          time=due+65000;
          await restart(round,status);
        }else if(round===3){
          await restart(round,status);
        }
        if(round>=3){
          await resume(round);
          checks.resumes++;
          const queued=await snapshot();
          assert.equal(queued.status,"queued");
          assert.equal(queued.retryAt,r.retryAt);
          assert.equal(queued.retryOfCallId,r.retryOfCallId);
        }
        if(time<due){
          time=due-1;
          await scan();
          await cannotClaim("cooldown-1ms");
          checks.earlyClaimsBlocked++;
          time=due;
        }
        host=makeHost();host.start();
        await run(round);
      }
      await verify(5,"succeeded");
    }
  }else if(engine==="codex"){
    for(let i=0;i<2;i++){
      time+=65000;
      await service.recoverExpiredLeases({includeSafeUnknownResults:true,kinds:["ai_task"]});
      const r=await snapshot();
      host=makeHost();
      if(r.status==="queued"){host.start();await run(r.attempt);}
      else{
        rows.push({...await inspect(),stream:await observe()});
        await host.stop();host=undefined;
      }
    }
  }else{
    for(let i=1;i<6;i++){
      const r=await snapshot();
      if(r.status!=="retry_wait")break;
      assert(r.retryAt && Date.parse(r.retryAt)>time);
      const due=Date.parse(r.retryAt);
      time=due-1;
      await service.recoverExpiredLeases({includeSafeUnknownResults:true,kinds:["ai_task"]});
      assert.equal(await service.claimTask({taskId:id,workerId:"too-early"}),null);
      time=due+1;
      host=makeHost();host.start();
      await run(r.attempt);
    }
  }
  const last=await snapshot();
  const messages=await db.select().from(aiMessages).where(eq(aiMessages.conversationId,conv.id));
  if(fixed){
    assert.equal(messages.length,engine==="pi"?2:1);
    assert.equal(messages.filter(row=>row.id===m.id&&row.role==="user"&&row.content===m.content).length,1);
    if(engine==="pi")assert.equal(messages.filter(row=>row.role==="assistant"&&row.content===answer).length,1);
  }else{
    assert.equal(messages.length,1);
    assert.equal(messages[0].role,"user");
  }
  if(["retry_wait","waiting_user","unknown_result"].includes(last.status)){
    await service.command(ctx,{taskIds:[id],command:"cancel",idempotencyKey:"end-test"});
    time+=300000;
    assert.equal(await service.claimTask({taskId:id,workerId:"after-cancel"}),null);
    assert.equal((await snapshot()).status,"cancelled");
  }
  if(fixed)assert.equal(requests,engine==="pi"?5:1);
  console.log(JSON.stringify({engine,os:process.platform,node:process.version,credentialReads,requests,rows,errors:codes.length,after:(await snapshot()).status,
    ...(fault==="429"?{}:{fault}),...(fixed?{mode:"fixed",checks,messages:messages.length}:{})}));
  assert(codes.length===0&&requests>0&&requests<=8);
}finally{
  await host?.stop();
  server.closeAllConnections();server.close();
  await client.close();await cleanup?.();
}
