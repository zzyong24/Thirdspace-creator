import {writeFileSync} from 'node:fs';
import {drizzle} from 'drizzle-orm/pglite';
import type {Db} from '../../db';
import { describe, expect, it } from "vitest";

import { createDb, executionTasks, userPreferences, eq } from "@creatoros/backend";
import type { RequestContext } from "@creatoros/contract";
import { createContinuousExecutionBudget,createExecutionRoute } from "@creatoros/contract/execution-worker";
import {
  createPersistentTaskService,
  type PersistentTaskService,
} from "./persistent-task.service";

const ctxA: RequestContext = {
  userId: "user-a",
  accountId: "account-a",
  requestId: "request-a",
  source: "user",
};
const ctxB: RequestContext = {
  userId: "user-a",
  accountId: "account-b",
  requestId: "request-b",
  source: "user",
};

function fixture(
  now = "2026-07-23T12:00:00.000Z",
): {
  clock: { value: string };
  nextId: (prefix: string) => string;
} {
  let serial = 0;
  const clock = { value: now };
  return {
    clock,
    nextId: (prefix) => `${prefix}-${++serial}`,
  };
}

async function enqueue(
  service: PersistentTaskService,
  ctx: RequestContext = ctxA,
  suffix = "one",
) {
  return service.enqueue(ctx, {
    kind: "source_sync",
    ownerType: "source",
    ownerId: `source-${suffix}`,
    idempotencyKey: `sync-${suffix}`,
    payload: { page: 1, sourceId: `source-${suffix}` },
    priority: 10,
    maxAttempts: 2,
  });
}

it("大量历史任务分页不会读出全部payload并破坏后续数据库查询", async () => {
 const {db,client}=await createDb();const service=createPersistentTaskService(db);
 try {
  const seed=await enqueue(service);
  const [row]=await db.select().from(executionTasks).where(eq(executionTasks.id,seed.id));
  for(let batch=0;batch<6;batch++)await db.insert(executionTasks).values(Array.from({length:50},(_,i)=>({...row!,id:`large-${batch}-${i}`,ownerId:`large-${batch}-${i}`,idempotencyKey:`large-${batch}-${i}`,payload:{content:"中文历史任务".repeat(5000)}})));
  await enqueue(service,ctxB,"other-account");
  const result=await service.list(ctxA,{limit:2,offset:1});
  expect(result.rows).toHaveLength(2);expect(result.total).toBe(301);
  expect((await client.query("select 1 as healthy")).rows).toEqual([{healthy:1}]);
 } finally {await client.close().catch(()=>{});}
},30000);

describe("T-482 持久执行任务状态机", () => {
  it("T1403 私有入队绑定失败时整笔回滚，不暴露可领取的无绑定任务", async () => {
    const { db, client } = await createDb(), service = createPersistentTaskService(db);
    try {
      await expect(service.enqueue(ctxA, {
        kind: "source_sync", ownerType: "source", ownerId: "bind-source", idempotencyKey: "bind-failed", payload: { sourceId: "bind-source" },
      }, async () => { throw new Error("模拟领域绑定写入失败"); })).rejects.toThrow("模拟领域绑定写入失败");
      expect((await service.list(ctxA)).rows).toEqual([]);
      expect(await service.claimNext({ workerId: "binding-observer", kinds: ["source_sync"] })).toBeNull();
    } finally { await client.close(); }
  });

  it("[T-1022] 无调用账本的连续选题任务可自动等待并沿原任务再次领取", async () => {
    const { db, client } = await createDb();
    const f = fixture();
    const service = createPersistentTaskService(db, { now: () => f.clock.value, nextId: f.nextId });
    try {
      const task = await service.enqueue(ctxA, {
        kind: "topic_preview",
        ownerType: "transform",
        ownerId: "transform-recovery",
        idempotencyKey: "topic-recovery",
        payload: {},
        executionBudget: createContinuousExecutionBudget(),
      });
      const first = await service.claimTask({ taskId: task.id, workerId: "topic-worker", leaseSeconds: 30 });
      expect(first).not.toBeNull();
      const waiting = await service.finish({
        taskId: task.id,
        workerId: "topic-worker",
        attempt: first!.lease.attempt,
        fenceToken: first!.lease.fenceToken,
        status: "retry_wait",
        retryAfterMs: 1_000,
        errorCode: "TOPIC_PREVIEW_TIMEOUT",
        errorMessage: "模型响应超时，系统正在自动恢复",
      });
      expect(waiting).toMatchObject({ status: "queued", runtimeStatus: "retry_wait" });
      expect(await service.claimTask({ taskId: task.id, workerId: "too-early" })).toBeNull();
      f.clock.value = "2026-07-23T12:00:01.000Z";
      const resumed = await service.claimTask({ taskId: task.id, workerId: "topic-worker-next" });
      expect(resumed?.task.id).toBe(task.id);
      expect(resumed?.lease.attempt).toBe(2);
    } finally {
      await client.close();
    }
  });
  it("研究恢复水位不可由入队调用者注入，宿主恢复后原入队请求仍幂等",async()=>{
    const {db,client}=await createDb();const service=createPersistentTaskService(db);
    const input={kind:"ai_task" as const,ownerType:"ai_task" as const,ownerId:"research-resume",idempotencyKey:"research-resume",payload:{modelInput:{kind:"agentic.run",goal:"冻结目标"}}};
    try{
      await expect(service.enqueue(ctxA,{...input,payload:{...input.payload,researchBlockedAcknowledgedThroughSequence:999}})).rejects.toMatchObject({name:"ExecutionValidationError"});
      await expect(service.enqueue(ctxA,{...input,payload:{...input.payload,researchBlockedAcknowledgedCallIds:["forged"]}})).rejects.toMatchObject({name:"ExecutionValidationError"});
      const task=await service.enqueue(ctxA,input);
      await db.update(executionTasks).set({status:"waiting_user"}).where(eq(executionTasks.id,task.id));
      await service.command(ctxA,{taskIds:[task.id],command:"resume",idempotencyKey:"explicit-resume"});
      const [stored]=await db.select().from(executionTasks).where(eq(executionTasks.id,task.id));
      expect(stored?.payload).toEqual({...input.payload,executionRoute:createExecutionRoute("pi"),researchBlockedAcknowledgedThroughSequence:0,researchBlockedAcknowledgedCallIds:[]});
      expect((await service.enqueue(ctxA,input)).id).toBe(task.id);
      await expect(service.enqueue(ctxA,{...input,payload:{modelInput:{kind:"agentic.run",goal:"篡改目标"}}})).rejects.toMatchObject({name:"ConflictError"});
    }finally{await client.close();}
  });
  it("T-517:同一个 scheduled_job 同时至多一个活跃 automation_sync", async () => {
    const { db, client } = await createDb();
    const f = fixture();
    const service = createPersistentTaskService(db, {
      now: () => f.clock.value,
      nextId: f.nextId,
    });
    try {
      await service.enqueue(ctxA, {
        kind: "automation_sync",
        ownerType: "scheduled_job",
        ownerId: "job-one",
        idempotencyKey: "job-one:tick-one",
        payload: { handler: "scheduled_collection" },
      });
      await expect(
        service.enqueue(ctxA, {
          kind: "automation_sync",
          ownerType: "scheduled_job",
          ownerId: "job-one",
          idempotencyKey: "job-one:tick-two",
          payload: { handler: "scheduled_collection" },
        }),
      ).rejects.toMatchObject({ name: "ConflictError" });
    } finally {
      await client.close();
    }
  });

  it("同账号幂等创建复用任务，幂等键同名但请求不同会拒绝", async () => {
    const { db, client } = await createDb();
    const f = fixture();
    const service = createPersistentTaskService(db, {
      now: () => f.clock.value,
      nextId: f.nextId,
    });
    try {
      const first = await enqueue(service);
      const same = await enqueue(service);
      expect(same.id).toBe(first.id);

      await expect(
        service.enqueue(ctxA, {
          kind: "source_sync",
          ownerType: "source",
          ownerId: "source-one",
          idempotencyKey: "sync-one",
          payload: { page: 2 },
        }),
      ).rejects.toMatchObject({ name: "ConflictError" });
    } finally {
      await client.close();
    }
  });

  it("并发 claim 只能有一个 worker 获得同一任务", async () => {
    const { db, client } = await createDb();
    const f = fixture();
    const service = createPersistentTaskService(db, {
      now: () => f.clock.value,
      nextId: f.nextId,
    });
    try {
      const task = await enqueue(service);
      const claims = await Promise.all([
        service.claimNext({ workerId: "worker-a", leaseSeconds: 30 }),
        service.claimNext({ workerId: "worker-b", leaseSeconds: 30 }),
      ]);
      const won = claims.filter((claim) => claim !== null);
      expect(won).toHaveLength(1);
      expect(won[0]?.task.id).toBe(task.id);
      expect(won[0]?.task.attempt).toBe(1);
    } finally {
      await client.close();
    }
  });

  it("租约持有者可心跳和保存 checkpoint，旧 attempt 与其他 worker 均被拒绝", async () => {
    const { db, client } = await createDb();
    const f = fixture();
    const service = createPersistentTaskService(db, {
      now: () => f.clock.value,
      nextId: f.nextId,
    });
    try {
      await enqueue(service);
      const claim = await service.claimNext({
        workerId: "worker-a",
        leaseSeconds: 30,
      });
      expect(claim).not.toBeNull();
      if (!claim) throw new Error("expected claim");

      f.clock.value = "2026-07-23T12:00:10.000Z";
      const heartbeat = await service.heartbeat({
        taskId: claim.task.id,
        workerId: "worker-a",
        attempt: claim.task.attempt,
        leaseSeconds: 30,
      });
      expect(heartbeat.heartbeatAt).toBe(f.clock.value);

      const saved = await service.saveCheckpoint({
        taskId: claim.task.id,
        workerId: "worker-a",
        attempt: claim.task.attempt,
        checkpoint: { cursor: "page-2" },
      });
      expect(saved.checkpoint).toEqual({ cursor: "page-2" });

      await expect(
        service.heartbeat({
          taskId: claim.task.id,
          workerId: "worker-b",
          attempt: claim.task.attempt,
          leaseSeconds: 30,
        }),
      ).rejects.toMatchObject({ name: "ConflictError" });
      await expect(
        service.saveCheckpoint({
          taskId: claim.task.id,
          workerId: "worker-a",
          attempt: 0,
          checkpoint: {},
        }),
      ).rejects.toMatchObject({ name: "ConflictError" });
    } finally {
      await client.close();
    }
  });

  it("暂停、恢复、取消与重试只允许合法迁移", async () => {
    const { db, client } = await createDb();
    const f = fixture();
    const service = createPersistentTaskService(db, {
      now: () => f.clock.value,
      nextId: f.nextId,
    });
    try {
      const task = await enqueue(service);
      const claim = await service.claimNext({
        workerId: "worker-a",
        leaseSeconds: 30,
      });
      if (!claim) throw new Error("expected claim");

      const [pauseRequested] = await service.command(ctxA, {
        taskIds: [task.id],
        command: "pause",
        idempotencyKey: "pause-1",
      });
      expect(pauseRequested?.status).toBe("pause_requested");

      const paused = await service.acknowledgeControl({
        taskId: task.id,
        workerId: "worker-a",
        attempt: claim.task.attempt,
      });
      expect(paused.status).toBe("paused");

      const [resumed] = await service.command(ctxA, {
        taskIds: [task.id],
        command: "resume",
        idempotencyKey: "resume-1",
      });
      expect(resumed?.status).toBe("queued");
      const [afterResume] = await db.select().from(executionTasks).where(eq(executionTasks.id, task.id));
      expect(afterResume?.payload).not.toHaveProperty("researchBlockedAcknowledgedThroughSequence");

      const [cancelled] = await service.command(ctxA, {
        taskIds: [task.id],
        command: "cancel",
        idempotencyKey: "cancel-1",
      });
      expect(cancelled?.status).toBe("cancelled");
      await expect(
        service.command(ctxA, {
          taskIds: [task.id],
          command: "retry",
          idempotencyKey: "retry-invalid",
        }),
      ).rejects.toMatchObject({ name: "ConflictError" });

      const failedTask = await enqueue(service, ctxA, "failed");
      const failedClaim = await service.claimNext({
        workerId: "worker-a",
        leaseSeconds: 30,
      });
      if (!failedClaim || failedClaim.task.id !== failedTask.id) {
        throw new Error("expected failed task claim");
      }
      const failed = await service.finish({
        taskId: failedTask.id,
        workerId: "worker-a",
        attempt: failedClaim.task.attempt,
        status: "failed",
        errorCode: "UPSTREAM_TIMEOUT",
        errorMessage: "上游超时",
      });
      expect(failed).toMatchObject({
        status: "failed",
        errorCode: "UPSTREAM_TIMEOUT",
        errorMessage: "上游超时",
      });
      const [retried] = await service.command(ctxA, {
        taskIds: [failedTask.id],
        command: "retry",
        idempotencyKey: "retry-1",
      });
      expect(retried?.status).toBe("queued");
      const retryInput={taskIds:[failedTask.id],command:"retry" as const,idempotencyKey:"retry-1"};
      expect(await service.command(ctxA,retryInput)).toEqual([retried]);
      await expect(service.command(ctxA,{...retryInput,command:"cancel"})).rejects.toMatchObject({name:"ConflictError"});
      const secondClaim=await service.claimNext({workerId:"worker-a",leaseSeconds:30});
      if(!secondClaim||secondClaim.task.id!==failedTask.id)throw Error("重试原任务未被领取");
      await service.finish({taskId:failedTask.id,workerId:"worker-a",attempt:secondClaim.task.attempt,status:"failed",errorCode:"UPSTREAM_TIMEOUT",errorMessage:"再次超时"});
      expect(await service.command(ctxA,retryInput)).toEqual([retried]);
      expect((await service.get(ctxA,failedTask.id)).status).toBe("failed");
      await expect(service.command(ctxB,retryInput)).rejects.toMatchObject({name:"OwnershipError"});
    } finally {
      await client.close();
    }
  });

  it("批量命令先校验全部归属，混入跨账号任务时零写入", async () => {
    const { db, client } = await createDb();
    const f = fixture();
    const service = createPersistentTaskService(db, {
      now: () => f.clock.value,
      nextId: f.nextId,
    });
    try {
      const owned = await enqueue(service, ctxA, "owned");
      const foreign = await enqueue(service, ctxB, "foreign");

      await expect(
        service.command(ctxA, {
          taskIds: [owned.id, foreign.id],
          command: "cancel",
          idempotencyKey: "cancel-mixed",
        }),
      ).rejects.toMatchObject({ name: "OwnershipError" });

      expect((await service.get(ctxA, owned.id)).status).toBe("queued");
      expect((await service.get(ctxB, foreign.id)).status).toBe("queued");
    } finally {
      await client.close();
    }
  });

  it("启动恢复按重试预算重新入队，耗尽预算则失败", async () => {
    const { db, client } = await createDb();
    const f = fixture();
    const service = createPersistentTaskService(db, {
      now: () => f.clock.value,
      nextId: f.nextId,
    });
    try {
      const requeue = await enqueue(service, ctxA, "requeue");
      await service.claimNext({ workerId: "worker-a", leaseSeconds: 10 });

      const exhausted = await service.enqueue(ctxA, {
        kind: "transcribe",
        ownerType: "item",
        ownerId: "item-exhausted",
        idempotencyKey: "transcribe-exhausted",
        payload: {},
        maxAttempts: 1,
      });
      await service.claimNext({
        workerId: "worker-b",
        kinds: ["transcribe"],
        leaseSeconds: 10,
      });

      f.clock.value = "2026-07-23T12:00:11.000Z";
      const report = await service.recoverExpiredLeases();
      expect(report).toEqual({ requeued: 1, failed: 1, paused: 0, cancelled: 0, unknownResult: 0 });
      expect((await service.get(ctxA, requeue.id)).status).toBe("queued");
      expect((await service.get(ctxA, exhausted.id)).status).toBe("failed");

      const [row] = await db
        .select()
        .from(executionTasks)
        .where(eq(executionTasks.id, exhausted.id));
      expect(row?.lastErrorCode).toBe("LEASE_EXPIRED");
    } finally {
      await client.close();
    }
  });
});

it("领取过滤精确到用户和账号，剩余任务仍按真实优先级领取",async()=>{
 const {db,client}=await createDb();const tasks=createPersistentTaskService(db);
 try{
  const a=await enqueue(tasks,ctxA,'exclude-a');
  const b=await enqueue(tasks,ctxB,'lower-b');
  const other={...ctxA,userId:'other-user'};
  const high=await enqueue(tasks,other,'high-other-owner');
  await db.update(executionTasks).set({priority:50}).where(eq(executionTasks.id,high.id));
  const filter={workerId:'filtered',excludeAccounts:[{userId:ctxA.userId,accountId:ctxA.accountId!}]};
  expect((await tasks.claimNext(filter))?.task.id).toBe(high.id);
  expect((await tasks.claimNext(filter))?.task.id).toBe(b.id);
  expect(await tasks.claimNext(filter)).toBeNull();
  expect((await tasks.get(ctxA,a.id)).status).toBe('queued');
  await expect(tasks.claimNext({...filter,excludeAccounts:[{userId:ctxA.userId,accountId:''}]})).rejects.toThrow('完整属主');
 }finally{await client.close();}
});

it('默认路由冻结不破坏原入队幂等；切偏好保持原任务，显式换引擎拒绝',async()=>{
 const {db,client}=await createDb(),service=createPersistentTaskService(db),input={kind:'source_sync' as const,ownerType:'source' as const,ownerId:'route-owner',idempotencyKey:'frozen-route',payload:{page:1}};
 try{
  const original=await service.enqueue(ctxA,input);
  await db.insert(userPreferences).values({userId:ctxA.userId,defaultHome:'dashboard',defaultCreationMode:'guided',defaultVisibility:'private',assistantExecutionEngine:'codex'}).onConflictDoUpdate({target:userPreferences.userId,set:{assistantExecutionEngine:'codex'}});
  expect((await service.enqueue(ctxA,input)).id).toBe(original.id);
  const [stored]=await db.select().from(executionTasks).where(eq(executionTasks.id,original.id));expect((stored!.payload as {executionRoute:unknown}).executionRoute).toEqual(createExecutionRoute('pi'));
  await expect(service.enqueue(ctxA,{...input,payload:{...input.payload,executionRoute:createExecutionRoute('codex')}})).rejects.toMatchObject({name:'ConflictError'});
 }finally{await client.close();}
},180000);

it('持久模型新根在事务前prepare，事务内只核；重放和显式冻结不调用新prepare',async()=>{
 const {db,client}=await createDb();const events:string[]=[];let allow=false;
 const service=createPersistentTaskService(db,{prepareModelAuthority:async()=>{events.push('fresh');return async tx=>{expect(tx).not.toBe(db);events.push('check');if(!allow)throw Error('合成授权变化');};}});
 const input={kind:'topic_preview' as const,ownerType:'transform' as const,ownerId:'renew-owner',idempotencyKey:'renew-preflight',payload:{}};
 try{
  await expect(service.enqueue(ctxA,input)).rejects.toThrow('合成授权变化');expect(await db.select().from(executionTasks)).toHaveLength(0);expect(events).toEqual(['fresh','check']);
  allow=true;const first=await service.enqueue(ctxA,input);expect((await service.enqueue(ctxA,input)).id).toBe(first.id);expect(events).toEqual(['fresh','check','fresh','check','check']);
  await service.enqueue(ctxA,{...input,idempotencyKey:'known-route',payload:{executionRoute:createExecutionRoute('pi')}});expect(events).toEqual(['fresh','check','fresh','check','check']);
 }finally{await client.close();}
},180000);


it("空闲领取先排除大payload历史任务，所有执行模式不读取历史TOAST",async()=>{
 const {db,client}=await createDb();const queries:Array<{sql:string,params:unknown[]}>=[];const plans:unknown[]=[];
 try{
  const service=createPersistentTaskService(db);await enqueue(service);const [seed]=await db.select().from(executionTasks);
  const payload={modelInput:{kind:'chat.run',body:'历史正文需要完整保留，但空闲轮询不应反复解析。'.repeat(4000)}};
  for(let batch=0;batch<60;batch++)await db.insert(executionTasks).values(Array.from({length:5},(_,i)=>({...seed!,id:`idle-history-${batch}-${i}`,ownerId:`idle-history-${batch}-${i}`,idempotencyKey:`idle-history-${batch}-${i}`,kind:'ai_task',ownerType:'ai_task',status:'succeeded',payload})));
  const logged=drizzle(client,{logger:{logQuery(sql,params){if(sql.includes('from "execution_tasks"')&&sql.includes('order by')&&sql.includes('limit'))queries.push({sql,params});}}});
  const tasks=createPersistentTaskService(logged as unknown as Db);
  for(const executionMode of ['model','model.generate','chat.run','agentic.run','scheduled.flywheel','benchmark.transcribe'] as const){
   expect(await tasks.claimNext({workerId:'idle-worker',kinds:['ai_task'],executionMode})).toBeNull();const query=queries.at(-1)!;
   const result=await client.query('EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) '+query.sql,query.params);
   const plan=(result.rows[0] as {'QUERY PLAN':Array<{Plan:{'Actual Rows':number;'Shared Hit Blocks':number;'Shared Read Blocks':number}}>})['QUERY PLAN'][0];
   if(!plan)throw new Error('EXPLAIN 未返回实际计划');plans.push({executionMode,...plan});
   writeFileSync(process.env.T1418_IDLE_PLAN_OUTPUT??'../docs/verification/t1418/idle-queue-plan-current.json',JSON.stringify({count:301,payloadBytes:Buffer.byteLength(JSON.stringify(payload)),plans},null,2)+'\n');
   expect(plan.Plan['Actual Rows']).toBe(0);expect(plan.Plan['Shared Hit Blocks']+plan.Plan['Shared Read Blocks']).toBeLessThan(100);
  }
  expect((await client.query('select count(*)::int as count from execution_tasks')).rows).toEqual([{count:301}]);
 }finally{await client.close().catch(()=>{});}
},30000);

it("执行模式领取保持资格、优先级和原任务attempt，跳过未来重试/过期/升级/受保护子任务",async()=>{
 const {db,client}=await createDb();const now='2026-10-26T00:00:00.000Z';
 try{
  const service=createPersistentTaskService(db,{now:()=>now});await enqueue(service);const [seed]=await db.select().from(executionTasks);
  const modes=['model.generate','chat.run','agentic.run','scheduled.flywheel','benchmark.transcribe'] as const;
  for(const mode of modes){
   const row={...seed!,kind:'ai_task',ownerType:'ai_task',status:'queued',payload:{modelInput:{kind:mode}},priority:50};
   const variants=[{id:'ready',priority:5},{id:'later-priority',priority:1},{id:'future',status:'retry_wait',retryAt:'2026-10-27T00:00:00.000Z'},{id:'expired',deadlineAt:'2026-10-25T00:00:00.000Z'},{id:'upgraded',lastErrorCode:'SYSTEM_UPGRADED'},{id:'child',payload:{...row.payload,__scheduledChild:true}},{id:'finished',status:'succeeded'}];
   await db.insert(executionTasks).values(variants.map(v=>({...row,...v,id:`${mode}-${v.id}`,ownerId:`${mode}-${v.id}`,idempotencyKey:`${mode}-${v.id}`})));
   const claimed=await service.claimNext({workerId:'mode-worker',kinds:['ai_task'],executionMode:mode});expect(claimed?.task.id).toBe(`${mode}-ready`);expect(claimed?.lease.attempt).toBe(1);expect(claimed?.payload).toEqual(row.payload);
   expect((await service.claimNext({workerId:'mode-worker',kinds:['ai_task'],executionMode:mode}))?.task.id).toBe(`${mode}-later-priority`);
   expect(await service.claimNext({workerId:'mode-worker',kinds:['ai_task'],executionMode:mode})).toBeNull();
  }
  for(const kind of ['model.structured','asset.generate','transcribe.douyin','asset.asr']){
   const id=`generic-${kind}`;await db.insert(executionTasks).values({...seed!,id,ownerId:id,idempotencyKey:id,kind:'ai_task',ownerType:'ai_task',status:'queued',payload:{modelInput:{kind}}});
   expect((await service.claimNext({workerId:'model-worker',kinds:['ai_task'],executionMode:'model'}))?.task.id).toBe(id);
  }
 }finally{await client.close().catch(()=>{});}
});

it("更新检查跨同一数据库的服务实例暂停领取和入队，既有任务继续结算", async () => {
  const { db, client } = await createDb();
  const worker = createPersistentTaskService(db);
  let paused = false,
    active = 0;
  const root = createPersistentTaskService(db, {
    tryBeginTask: () => {
      if (paused) return;
      active++;
      return () => {
        active--;
      };
    },
  });
  try {
    const first = await enqueue(root);
    const pending = worker.claimTask({ workerId: "old", taskId: first.id });
    const entering = active;
    const claim = await pending;
    expect(entering).toBe(1);
    expect(active).toBe(0);
    expect(claim).toBeTruthy();
    const next = await enqueue(worker, ctxB, "next");
    paused = true;
    expect(await root.claimNext({ workerId: "new" })).toBeNull();
    expect(await worker.claimTask({ workerId: "new", taskId: next.id })).toBeNull();
    await expect(enqueue(worker, ctxB, "later")).rejects.toThrow("更新");
    await worker.heartbeat({ taskId: first.id, workerId: "old", attempt: claim!.lease.attempt });
    expect(await worker.hasActiveTasks(ctxA)).toBe(true);
    paused = false;
    const retry = worker.claimNext({ workerId: "new" });
    const enteringNext = active;
    expect((await retry)?.task.id).toBe(next.id);
    expect(enteringNext).toBe(1);
    await expect(
      worker.enqueue(
        ctxB,
        {
          kind: "source_sync",
          ownerType: "source",
          ownerId: "bad-write",
          idempotencyKey: "bad-write",
          payload: {},
        },
        async () => {
          throw Error("绑定失败");
        },
      ),
    ).rejects.toThrow("绑定失败");
    expect(active).toBe(0);
  } finally {
    await client.close();
  }
});
