import {chatWorkerInputSchema,createContinuousExecutionBudget,type ExecutionRef} from '@creatoros/contract/execution-worker';
import {CHAT_MODEL_RETRY_PAUSED,CHAT_MODEL_RETRY_PAUSED_MESSAGE} from "@creatoros/contract/provider-error-detail";
import { afterAll,beforeAll,describe,expect,it,vi } from "vitest";
import { createDb,executionCalls,executionTasks,eq,type Db } from "@creatoros/backend";
import { createPersistentTaskService } from "./persistent-task.service";
import { createExecutionCallLedgerService } from "./execution-call-ledger.service";
import { createExecutionChatFallbackService } from "./execution-chat-fallback.service";
import { createExecutionGenerationPorts } from "./execution-generation-ports.service";
import { createExecutionWorkerOutcomeService } from "./execution-worker-outcome.service";
const ctx={userId:"retry-user",accountId:"retry-account",requestId:"test",source:"user" as const};
describe("Pi 同一步连续失败的持久暂停",()=>{
  let db:Db;let client:Awaited<ReturnType<typeof createDb>>["client"];
  beforeAll(async()=>{({db,client}=await createDb());});afterAll(async()=>client?.close());
  const success={status:"settled" as const,usage:{totalTokens:2},providerResult:{
    content:[{type:"text",text:"已完成"}],finishReason:{unified:"stop"},usage:{inputTokens:{total:1},outputTokens:{total:1}},warnings:[],
  }};
  async function piFixture(id:string,limits:Parameters<typeof createContinuousExecutionBudget>[0]={}){
    let ms=Date.parse("2026-12-26T00:00:00.000Z");
    const now=()=>new Date(ms).toISOString(),budget=createContinuousExecutionBudget(limits);
    const tasks=createPersistentTaskService(db,{now}),ledger=createExecutionCallLedgerService(db,{now,budget});
    const ports=createExecutionGenerationPorts(db,{now,budget}),outcomes=createExecutionWorkerOutcomeService(db,{now,random:()=>0});
    const input=chatWorkerInputSchema.parse({kind:"chat.run",executionEngine:"pi",operationKey:id,capability:"copilot.assist",
      userId:ctx.userId,accountId:ctx.accountId,conversationId:id,sourceMessageId:id,system:"fixture",
      messages:[{role:"user",content:"fixture"}],maxSteps:3,maxOutputTokens:128,tools:[]});
    const task=await tasks.enqueue(ctx,{kind:"ai_task",ownerType:"ai_task",ownerId:id,idempotencyKey:id,
      payload:{aiTaskId:id,modelInput:input},executionBudget:budget});
    const claimArgs={taskId:task.id,workerId:id};
    async function claim():Promise<ExecutionRef>{
      const claimed=await tasks.claimTask(claimArgs);
      if(!claimed)throw new Error("未能领取原任务");
      return {executionTaskId:task.id,attempt:claimed.lease.attempt,fenceToken:claimed.lease.fenceToken};
    }
    const key=`${id}/model/1`;
    async function start(ref:ExecutionRef,operationKey=key){
      const call=await ports.reserveGenerationCall(ref,{operationKey,request:{maxOutputTokens:128,prompt:[]}});
      await ledger.start(ref,call.callId);
      return call.callId;
    }
    async function enableBackup(ref:ExecutionRef){
      await createExecutionChatFallbackService(db,{now,resolve:async()=>({
        apiFormat:"openai_chat",baseUrl:"https://unused.invalid",model:"fixture",token:"unused",
      })}).resolve(ref,key);
    }
    const fail=(ref:ExecutionRef,errorCode:string)=>outcomes.recordFailure(ref,{outcome:"retry_wait",errorCode,
      retryAfterMs:120000,errorMessage:"private-provider-detail"});
    return {now,tasks,task,claimArgs,claim,ledger,key,start,fail,ports,outcomes,enableBackup,advance:(delta=120000)=>{ms+=delta;}};
  }

  it.each(["主模型","备用模型"])("Pi %s 同一步第三轮暂停，继续遵守冷却，第四轮再失败立即暂停",async route=>{
    const f=await piFixture("pi-hold-"+route);
    const backup=route==="备用模型",resume={taskIds:[f.task.id],command:"resume" as const,idempotencyKey:"continue-"+f.task.id};
    let previous:string|null=null;
    for(let round=1;round<=4;round++){
      const ref=await f.claim();
      if(backup&&round===1){
        const main=await f.start(ref);
        await f.ledger.settle(ref,main,{status:"rejected",rejectionCode:"CHAT_MODEL_RETRYABLE_REJECTION"});
        await f.enableBackup(ref);
      }
      const callId=await f.start(ref,backup?`${f.key}/fallback/model/1`:f.key);
      const refused=!backup&&round%2===1;
      await f.ledger.settle(ref,callId,refused?{status:"rejected",rejectionCode:"CHAT_MODEL_RETRYABLE_REJECTION"}:{status:"superseded"});
      const calls=(await f.ledger.inspect(ref)).calls;
      expect(calls).toHaveLength(round+Number(backup));
      expect(calls.at(-1)).toMatchObject({id:callId,retryOfCallId:previous,startedAttempt:round});
      previous=callId;
      const retryAt=new Date(Date.parse(f.now())+120000).toISOString();
      const result=await f.fail(ref,refused?"http_429":round===2?"MODEL_TIMEOUT":"MODEL_STREAM_INTERRUPTED");
      expect(result).toEqual({status:round<3?"retry_wait":"waiting_user",retryAt});
      if(round<3){f.advance();continue;}
      const reopened=createPersistentTaskService(db,{now:f.now});
      expect(await reopened.get(ctx,f.task.id)).toMatchObject({id:f.task.id,status:"blocked",runtimeStatus:"waiting_user",
        errorCode:CHAT_MODEL_RETRY_PAUSED,errorMessage:CHAT_MODEL_RETRY_PAUSED_MESSAGE,retryAt});
      // 第三轮主动继续，第四轮重放同一命令回执不能再领。
      await reopened.command(ctx,resume);
      f.advance(119999);
      expect(await reopened.claimTask(f.claimArgs)).toBeNull();
      f.advance(1);
      if(round===4)expect(await reopened.claimTask(f.claimArgs)).toBeNull();
    }
  });

  it("Pi 上一步两次失败后成功，下一步首次失败仍自动退避",async()=>{
    const f=await piFixture("pi-next");
    for(let round=1;round<=2;round++){
      const ref=await f.claim();
      await f.ledger.settle(ref,await f.start(ref),{status:"superseded"});
      expect((await f.fail(ref,"MODEL_TIMEOUT")).status).toBe("retry_wait");
      f.advance();
    }
    const ref=await f.claim();
    await f.ledger.settle(ref,await f.start(ref),success);
    await f.ledger.settle(ref,await f.start(ref,"pi-next/model/2"),{status:"superseded"});
    expect((await f.fail(ref,"MODEL_TIMEOUT")).status).toBe("retry_wait");
    await f.tasks.command(ctx,{taskIds:[f.task.id],command:"cancel",idempotencyKey:"finish-next"});
  });

  it("Pi 第三轮耗尽既有预算仍终止，不授予继续",async()=>{
    const f=await piFixture("pi-limit",{maxCalls:3});
    for(let round=1;round<=3;round++){
      const ref=await f.claim();
      await f.ledger.settle(ref,await f.start(ref),{status:"superseded"});
      expect((await f.fail(ref,"MODEL_TIMEOUT")).status).toBe(round<3?"retry_wait":"failed");
      f.advance();
    }
    expect(await f.tasks.get(ctx,f.task.id)).toMatchObject({status:"failed",errorCode:"RETRY_BUDGET_EXHAUSTED",retryAt:null});
  });

  it.each(["main","backup"] as const)("失租前刚结算的 %s 掉线，前两轮仍沿同一步恢复，第三轮必须暂停",async route=>{
    const f=await piFixture("settled-lease-"+route);
    const key=route==="main"?f.key:f.key+"/fallback/model/1";
    const restart=createPersistentTaskService(db,{now:f.now});
    let previous:string|null=null;
    for(let round=1;round<=3;round++){
      const ref=await f.claim();
      if(route==="backup" && round===1){
        await f.ports.settleGenerationCall(ref,{callId:await f.start(ref),status:"rejected",rejectionCode:"CHAT_MODEL_RETRYABLE_REJECTION"});
        await f.enableBackup(ref);
      }
      const callId=await f.start(ref,key);
      const calls=(await f.ledger.inspect(ref)).calls;
      expect(calls.at(-1)).toMatchObject({id:callId,operationKey:key,startedAttempt:round,retryOfCallId:previous});
      expect(calls).toHaveLength(round+Number(route==="backup"));
      previous=callId;
      await f.ports.settleGenerationCall(ref,{callId,status:"superseded",retryAfterMs:300000});
      const retryAt=new Date(Date.parse(f.now())+300000).toISOString();
      // 这里没有调用 recordFailure。工作进程在两项提交之间退出。
      f.advance();
      const recover=()=>restart.recoverExpiredLeases({taskId:f.task.id,includeSafeUnknownResults:true});
      expect(await recover()).toMatchObject(round<3?{requeued:1,paused:0}:{requeued:0,paused:1});
      expect(await recover()).toMatchObject({requeued:0,paused:0});
      expect(await restart.get(ctx,f.task.id)).toMatchObject({retryAt,attempt:round});
      await expect(f.start(ref,key)).rejects.toThrow();
      f.advance(179999);
      expect(await restart.claimTask(f.claimArgs)).toBeNull();
      f.advance(1);
    }
    expect(await restart.claimTask(f.claimArgs)).toBeNull();
    expect(await restart.get(ctx,f.task.id)).toMatchObject({runtimeStatus:"waiting_user",errorCode:CHAT_MODEL_RETRY_PAUSED});
  });

  it("租约到期前 100 毫秒才断线，无服务端等待提示也从结算时退避",async()=>{
    const f=await piFixture("lease-backoff"),ref=await f.claim();
    const callId=await f.start(ref);
    const expires=(await f.tasks.get(ctx,f.task.id)).leaseExpiresAt!;
    f.advance(Date.parse(expires)-Date.parse(f.now())-100);
    const settled=Date.parse(f.now());
    await f.ports.settleGenerationCall(ref,{callId,status:"superseded"});
    f.advance(100);
    expect(await f.tasks.recoverExpiredLeases({taskId:f.task.id})).toMatchObject({requeued:1});
    const next=Date.parse((await f.tasks.get(ctx,f.task.id)).retryAt!);
    expect(next-settled).toBeGreaterThanOrEqual(500);
    expect(next-settled).toBeLessThanOrEqual(625);
    f.advance(next-Date.parse(f.now())-1);
    expect(await f.tasks.claimTask(f.claimArgs)).toBeNull();
    f.advance(1);
    const resumed=await f.claim();
    expect(await f.start(resumed)).not.toBe(callId);
  });

  it("失租前主路明确拒绝仍回放拒绝，由原步骤选择备路",async()=>{
    const f=await piFixture("lease-rejected"),ref=await f.claim();
    const callId=await f.start(ref),rejectionCode="CHAT_MODEL_RETRYABLE_REJECTION";
    await f.ports.settleGenerationCall(ref,{callId,status:"rejected",rejectionCode});
    f.advance();
    expect(await f.tasks.recoverExpiredLeases({taskId:f.task.id})).toMatchObject({requeued:1});
    const next=await f.claim();
    expect(await f.ports.reserveGenerationCall(next,{operationKey:f.key,request:{maxOutputTokens:128,prompt:[]}}))
      .toMatchObject({callId,status:"rejected",rejectionCode});
    expect((await f.ledger.inspect(next)).calls).toHaveLength(1);
  });

  it.each(["calls","deadline","inflight"] as const)("失租恢复时 %s 已无可用预算，不给无效的继续许可", async mode=>{
    const f=await piFixture("lease-budget-"+mode,mode==="deadline"?{}:{maxCalls:3});
    for(let n=1;n<=3;n++){
      const ref=await f.claim(),callId=await f.start(ref);
      if(mode==="inflight" && n===3)break;
      await f.ports.settleGenerationCall(ref,{callId,status:"superseded",retryAfterMs:n===3?300000:1000});
      if(n===3)break;
      await f.fail(ref,"MODEL_TIMEOUT");
      f.advance();
    }
    if(mode==="deadline")await db.update(executionTasks).set({
      deadlineAt:new Date(Date.parse(f.now())+300000).toISOString(),
    }).where(eq(executionTasks.id,f.task.id));
    f.advance();
    const restart=createPersistentTaskService(db,{now:f.now});
    expect(await restart.recoverExpiredLeases({taskId:f.task.id})).toMatchObject({failed:1,paused:0,requeued:0});
    expect(await restart.get(ctx,f.task.id)).toMatchObject({status:"failed",errorCode:"RETRY_BUDGET_EXHAUSTED",retryAt:null});
    f.advance(300000);
    expect(await restart.claimTask(f.claimArgs)).toBeNull();
  });

  it.each(["broken","group"] as const)("刚写入的失败记录 %s 不能证明原步骤时保留待核对",async mode=>{
    const f=await piFixture("lease-check-"+mode);
    const ref=await f.claim();
    const callId=await f.start(ref);
    await f.ports.settleGenerationCall(ref,{callId,status:"superseded"});
    if(mode==="broken")await db.update(executionCalls).set({operationKey:"foreign/model/1"}).where(eq(executionCalls.id,callId));
    else{
      const [task]=await db.select().from(executionTasks).where(eq(executionTasks.id,f.task.id));
      const payload=task!.payload as {modelInput:object};
      await db.update(executionTasks).set({payload:{...payload,modelInput:{...payload.modelInput,groupId:"other-group"}}})
        .where(eq(executionTasks.id,f.task.id));
    }
    f.advance();
    const recover=()=>f.tasks.recoverExpiredLeases({taskId:f.task.id,includeSafeUnknownResults:true});
    expect(await recover()).toMatchObject({unknownResult:1,requeued:0,paused:0});
    expect(await recover()).toMatchObject({requeued:0});
    expect(await f.tasks.claimTask(f.claimArgs)).toBeNull();
  });

  async function third(id:string, mode:"held"|"inflight"|"unreported"="held"){
    const f=await piFixture(id);
    for(let round=1;round<=3;round++){
      const ref=await f.claim(),callId=await f.start(ref);
      if(round===3 && mode==="inflight")break;
      await f.ledger.settle(ref,callId,{status:"superseded"});
      if(round===3 && mode==="unreported")break;
      await f.fail(ref,"MODEL_TIMEOUT");
      f.advance();
    }
    const tasks=createPersistentTaskService(db,{now:f.now});
    return {...f,tasks,resume:{taskIds:[f.task.id],command:"resume" as const,idempotencyKey:"manual-"+id}};
  }

  it.each(["queued","retry_wait"])("升级前已有三次失败，原 %s 任务在出网前暂停",async status=>{
    const f=await third("old-"+status);
    await db.update(executionTasks).set({status,lastErrorCode:"MODEL_TIMEOUT",lastErrorMessage:null})
      .where(eq(executionTasks.id,f.task.id));
    const claim=()=>status==="queued" ? f.tasks.claimTask(f.claimArgs)
      : f.tasks.claimNext({workerId:f.claimArgs.workerId,kinds:["ai_task"]});
    expect(await claim()).toBeNull();
    expect(await f.tasks.get(ctx,f.task.id)).toMatchObject({attempt:3,runtimeStatus:"waiting_user",errorCode:CHAT_MODEL_RETRY_PAUSED});
    await f.tasks.command(ctx,f.resume);
    const restart=createPersistentTaskService(db,{now:f.now});
    const [a,b]=await Promise.all([claim(),restart.claimTask(f.claimArgs)]);
    expect([a,b].filter(Boolean).map(v=>v?.lease.attempt)).toEqual([4]);
    expect((a??b)?.task.id).toBe(f.task.id);
  });

  it.each(["inflight","unreported"] as const)("第三次租约过期（%s）保留暂停，继续后进程重启不会丢弃尚未使用的许可",async mode=>{
    const f=await third("lease-"+mode,mode);
    f.advance();
    const recover=()=>f.tasks.recoverExpiredLeases({taskId:f.task.id,includeSafeUnknownResults:true});
    expect(await recover()).toMatchObject({requeued:0,paused:1});
    expect(await f.tasks.get(ctx,f.task.id)).toMatchObject({attempt:3,runtimeStatus:"waiting_user",errorCode:CHAT_MODEL_RETRY_PAUSED});
    expect(await f.tasks.claimTask(f.claimArgs)).toBeNull();
    await f.tasks.command(ctx,f.resume);
    await f.claim();
    f.advance(); // 点击后已领取，但尚未发起任何请求即退出
    expect(await recover()).toMatchObject({requeued:1,paused:0});
    const ref=await f.claim();
    await f.start(ref);
    f.advance();
    expect(await recover()).toMatchObject({requeued:0,paused:1});
    await f.tasks.command(ctx,f.resume);
    expect(await f.tasks.claimTask(f.claimArgs)).toBeNull();
  });

  it("历史审批或旧的核对请求在锁内遇到新暂停，不能获得继续许可",async()=>{
    const f=await third("implicit");
    await expect(f.tasks.command(ctx,{...f.resume,fromChatReplay:true})).rejects.toThrow(/手动/);
    expect(await f.tasks.claimTask(f.claimArgs)).toBeNull();
    await f.tasks.command(ctx,f.resume);
    expect((await f.tasks.claimTask(f.claimArgs))?.lease.attempt).toBe(4);
  });

  it.each(["primary","backup","broken"] as const)("第三轮已结算但进程中断（%s），只允许证明完整的同一步继续",async mode=>{
    const f=await piFixture("crash-"+mode);
    const key=mode==="backup"?f.key+"/fallback/model/1":f.key;
    let last="";
    for(let round=1;round<=3;round++){
      const ref=await f.claim();
      if(mode==="backup" && round===1){
        await f.ledger.settle(ref,await f.start(ref),{status:"rejected",rejectionCode:"CHAT_MODEL_RETRYABLE_REJECTION"});
        await f.enableBackup(ref);
      }
      last=await f.start(ref,key);
      await f.ports.settleGenerationCall(ref,{callId:last,...(round===3?{retryAfterMs:300000}:{}),...(mode==="backup"?{status:"superseded"}:{
        status:"rejected",rejectionCode:"CHAT_MODEL_RETRYABLE_REJECTION",errorDetail:"HTTP 429",
      })});
      if(round<3)await f.fail(ref,"http_429");
      f.advance();
    }
    if(mode==="broken")await db.update(executionCalls).set({retryOfCallId:null}).where(eq(executionCalls.id,last));
    const restart=createPersistentTaskService(db,{now:f.now});
    await restart.recoverExpiredLeases({taskId:f.task.id});
    const row=await restart.get(ctx,f.task.id);
    if(mode==="broken"){
      expect(row.runtimeStatus).toBe("unknown_result");
      expect(await restart.claimTask(f.claimArgs)).toBeNull();
      return;
    }
    expect(row).toMatchObject({runtimeStatus:"waiting_user",errorCode:CHAT_MODEL_RETRY_PAUSED,
      retryAt:new Date(Date.parse(f.now())+180000).toISOString()});
    await restart.command(ctx,{taskIds:[f.task.id],command:"resume",idempotencyKey:"continue-"+mode});
    f.advance(179999);
    expect(await restart.claimTask(f.claimArgs)).toBeNull();
    f.advance(1);
    const ref=await f.claim();
    const next=await f.start(ref,key);
    expect((await f.ledger.inspect(ref)).calls.at(-1)).toMatchObject({id:next,retryOfCallId:last,startedAttempt:4});
  });

  it.each(["shorter","longer","success"] as const)("主路冷却与同轮备路结算（%s）只影响原步骤，重复回执不续期",async mode=>{
    const f=await piFixture("settle-"+mode),ref=await f.claim();
    const main=await f.start(ref);
    const rejection={callId:main,status:"rejected",rejectionCode:"CHAT_MODEL_RETRYABLE_REJECTION",retryAfterMs:300000};
    await f.ports.settleGenerationCall(ref,rejection);
    const initial=new Date(Date.parse(f.now())+300000).toISOString();
    expect((await f.tasks.get(ctx,f.task.id)).retryAt).toBe(initial);
    f.advance(3000);
    await f.ports.settleGenerationCall(ref,rejection);
    expect((await f.tasks.get(ctx,f.task.id)).retryAt).toBe(initial);
    await f.enableBackup(ref);
    const callId=await f.start(ref,f.key+"/fallback/model/1");
    if(mode==="success"){
      await f.ports.settleGenerationCall(ref,{callId,...success});
      expect((await f.tasks.get(ctx,f.task.id)).retryAt).toBeNull();
      await f.ports.settleGenerationCall(ref,{callId:await f.start(ref,"settle-success/model/2"),status:"superseded",retryAfterMs:9000});
    }else{
      await f.ports.settleGenerationCall(ref,{callId,status:"superseded",retryAfterMs:mode==="longer"?360000:9000});
    }
    const retryAt=mode==="shorter"?initial:new Date(Date.parse(f.now())+(mode==="longer"?360000:9000)).toISOString();
    expect((await f.tasks.get(ctx,f.task.id)).retryAt).toBe(retryAt);
    expect(await f.outcomes.recordFailure(ref,{outcome:"retry_wait",errorCode:"http_429",retryAfterMs:9000}))
      .toEqual({status:"retry_wait",retryAt});
  });

  it.each([false,true])("成功结算只需原任务锁、原调用读取和一次写入（备路 %s）",async backup=>{
    const f=await piFixture("queries-"+backup),ref=await f.claim();
    let callId=await f.start(ref);
    if(backup){
      await f.ports.settleGenerationCall(ref,{callId,status:"rejected",rejectionCode:"CHAT_MODEL_RETRYABLE_REJECTION",retryAfterMs:300000});
      await f.enableBackup(ref);
      callId=await f.start(ref,f.key+"/fallback/model/1");
    }
    const transaction=client.transaction.bind(client),statements:string[]=[];
    const spy=vi.spyOn(client,"transaction").mockImplementation(callback=>transaction(async tx=>{
      const query=tx.query.bind(tx);
      tx.query=async <T>(...args:Parameters<typeof query>)=>{
        statements.push(args[0]);
        return query<T>(...args);
      };
      return callback(tx);
    }));
    try{await f.ports.settleGenerationCall(ref,{callId,...success});}finally{spy.mockRestore();}
    expect(statements).toEqual([expect.stringMatching(/from "execution_tasks".*for update/i),
      expect.stringMatching(/from "execution_calls"/i),expect.stringMatching(/update "execution_calls"/i)]);
    expect((await f.tasks.get(ctx,f.task.id)).retryAt).toBeNull();
  });

  it.each(["starting","unknown_result","waiting_user","cancel"] as const)("主路拒绝后备路处于 %s，恢复不能提前出网或越过取消",async mode=>{
    const f=await piFixture("interrupted-"+mode),ref=await f.claim();
    const retryAt=new Date(Date.parse(f.now())+300000).toISOString();
    await f.ports.settleGenerationCall(ref,{callId:await f.start(ref),status:"rejected",
      rejectionCode:"CHAT_MODEL_RETRYABLE_REJECTION",retryAfterMs:300000});
    await f.enableBackup(ref);
    const callId=await f.start(ref,f.key+"/fallback/model/1");
    if(mode==="unknown_result" || mode==="waiting_user"){
      const unknown=mode==="unknown_result";
      await f.ports.settleGenerationCall(ref,{callId,status:unknown?"unknown":"rejected"});
      await f.outcomes.recordFailure(ref,{outcome:mode,errorCode:unknown?"MODEL_RESULT_UNKNOWN":"auth_401"});
      if(!unknown)await f.tasks.command(ctx,{taskIds:[f.task.id],command:"resume",idempotencyKey:"resume-"+mode});
    }else if(mode==="cancel"){
      await f.tasks.command(ctx,{taskIds:[f.task.id],command:"cancel",idempotencyKey:"cancel-"+mode});
      await f.ports.settleGenerationCall(ref,{callId,status:"superseded",retryAfterMs:500000});
    }
    f.advance();
    const restart=createPersistentTaskService(db,{now:f.now});
    await restart.recoverExpiredLeases({taskId:f.task.id,includeSafeUnknownResults:true});
    expect((await restart.get(ctx,f.task.id)).retryAt).toBe(retryAt);
    f.advance(179999);
    expect(await restart.claimTask(f.claimArgs)).toBeNull();
    f.advance(1);
    if(mode==="cancel"){
      expect((await restart.get(ctx,f.task.id)).status).toBe("cancelled");
      expect(await restart.claimTask(f.claimArgs)).toBeNull();
    }else expect((await restart.claimTask(f.claimArgs))?.lease.attempt).toBe(2);
  });

  it("调用方不能预先声明用户已经继续",async()=>{
    const tasks=createPersistentTaskService(db);
    await expect(tasks.enqueue(ctx,{kind:"ai_task",ownerType:"ai_task",ownerId:"forged",idempotencyKey:"forged",
      payload:{piChatRetryAcknowledgedCallId:"other"}})).rejects.toThrow();
  });
  it("不同窗口发出的过期继续请求，不能解锁下一轮新暂停或另一目标",async()=>{
    const f=await third("stale-view");
    await f.tasks.command(ctx,f.resume);
    const ref=await f.claim();
    await f.ledger.settle(ref,await f.start(ref),{status:"superseded"});
    await f.fail(ref,"MODEL_TIMEOUT");
    f.advance();
    for(const key of ["pi-resume:v1:3:"+f.task.id,"pi-resume:v1:4:other"]){
      await expect(f.tasks.command(ctx,{...f.resume,idempotencyKey:key})).rejects.toThrow(/已变化/);
      expect(await f.tasks.claimTask(f.claimArgs)).toBeNull();
    }
    await f.tasks.command(ctx,{...f.resume,idempotencyKey:"pi-resume:v1:4:"+f.task.id});
    expect((await f.tasks.claimTask(f.claimArgs))?.lease.attempt).toBe(5);
  });
});
