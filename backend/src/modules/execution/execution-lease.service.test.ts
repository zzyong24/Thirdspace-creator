import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { aiTasks, createDb, eq, executionTasks, inArray, jobRuns, scheduledJobs, sql, type Db } from "@creatoros/backend";
import { createPersistentTaskService } from "./persistent-task.service";
import { createExecutionLeaseService } from "./execution-lease.service";

const ctx = {
  userId: "lease-user",
  accountId: "lease-account",
  requestId: "test",
  source: "user" as const,
};
describe("T-915 持久执行租约", () => {
  let db: Db;
  let close: () => Promise<void>;
  beforeAll(async () => {
    const connection = await createDb();
    db = connection.db;
    close = () => connection.client.close();
  });
  afterAll(async () => close?.());
  async function fixture(id: string) {
    const clock = { stamp: "2026-09-05T00:00:00.000Z" };
    const tasks = createPersistentTaskService(db, { now: () => clock.stamp });
    const task = await tasks.enqueue(ctx, {
      kind: "source_sync",
      ownerType: "source",
      ownerId: id,
      idempotencyKey: id,
      payload: {},
    });
    const claim = await tasks.claimTask({
      taskId: task.id,
      workerId: "worker",
      leaseSeconds: 10,
    });
    if (!claim) throw new Error("claim missing");
    const lease = createExecutionLeaseService(db, { now: () => clock.stamp });
    const ref = {
      executionTaskId: task.id,
      attempt: claim.lease.attempt,
      fenceToken: claim.lease.fenceToken,
    };
    return { clock, tasks, task, lease, ref };
  }
  it("控制状态只用一次查询，核对任务、尝试次数和凭证，不申请写锁",async()=>{
    const f=await fixture("status-only");
    const select=vi.spyOn(db,"select"),transaction=vi.spyOn(db,"transaction");
    try{
      expect(await f.lease.readStatus(f.ref)).toEqual({status:"running",deadlineAt:null});
      expect(select).toHaveBeenCalledOnce();
      await expect(f.lease.readStatus({...f.ref,attempt:f.ref.attempt+1})).rejects.toMatchObject({name:"ConflictError"});
      await expect(f.lease.readStatus({...f.ref,fenceToken:"another"})).rejects.toMatchObject({name:"ConflictError"});
      expect(transaction).not.toHaveBeenCalled();
    }finally{select.mockRestore();transaction.mockRestore();}
  });
  it("同一次事务内从任务恢复归属并校验随机fence，旧fence不能执行写入", async () => {
    const f = await fixture("fence");
    expect(f.ref.fenceToken).toEqual(expect.any(String));
    await f.lease.withLease(
      f.ref,
      "admission",
      async ({ tx, task, context }) => {
        expect(context).toMatchObject({
          userId: ctx.userId,
          accountId: ctx.accountId,
        });
        await tx
          .update(executionTasks)
          .set({ checkpoint: { receipt: "real" } })
          .where(eq(executionTasks.id, task.id));
      },
    );
    let invoked = false;
    await expect(
      f.lease.withLease(
        { ...f.ref, fenceToken: "stale" },
        "admission",
        async () => {
          invoked = true;
        },
      ),
    ).rejects.toMatchObject({ name: "ConflictError" });
    expect(invoked).toBe(false);
  });
  it("暂停或取消后拒绝新动作，但保留同租约已执行动作的结算入口", async () => {
    const f = await fixture("control");
    await f.tasks.command(ctx, {
      taskIds: [f.task.id],
      command: "pause",
      idempotencyKey: "pause",
    });
    expect(await f.lease.readStatus(f.ref)).toEqual({status:"pause_requested",deadlineAt:null});
    await expect(
      f.lease.withLease(f.ref, "admission", async () => {}),
    ).rejects.toMatchObject({ name: "ConflictError" });
    await expect(
      f.lease.withLease(f.ref, "settlement", async () => "receipt"),
    ).resolves.toBe("receipt");
    await f.tasks.acknowledgeControl({
      taskId: f.task.id,
      workerId: "worker",
      attempt: f.ref.attempt,
    });
    await expect(
      f.lease.withLease(f.ref, "admission", async () => {}),
    ).rejects.toMatchObject({ name: "ConflictError" });
    await f.tasks.command(ctx, {
      taskIds: [f.task.id],
      command: "resume",
      idempotencyKey: "resume",
    });
    const fresh = await f.tasks.claimTask({
      taskId: f.task.id,
      workerId: "worker",
    });
    expect(fresh?.lease.fenceToken).not.toBe(f.ref.fenceToken);
    await expect(f.lease.readStatus(f.ref)).rejects.toMatchObject({name:"ConflictError"});
    await expect(
      f.lease.withLease(f.ref, "settlement", async () => {}),
    ).rejects.toMatchObject({ name: "ConflictError" });
  });
  it("到期租约在回收前也不能启动新调用", async () => {
    const f = await fixture("expired");
    f.clock.stamp = "2026-09-05T00:00:11.000Z";
    // 轮询只观察同一租约的持久状态，不能给过期租约发放新的执行权。
    expect(await f.lease.readStatus(f.ref)).toEqual({status:"running",deadlineAt:null});
    await expect(f.lease.readStatus({...f.ref,fenceToken:"old"})).rejects.toMatchObject({name:"ConflictError"});
    await expect(
      f.lease.withLease(f.ref, "admission", async () => {}),
    ).rejects.toMatchObject({ name: "ConflictError" });
    await expect(
      f.lease.withBudgetLease(f.ref, "admission", async () => {}),
    ).rejects.toMatchObject({ name: "ConflictError" });
  });
  it("预算回调只收到预算字段，父子行锁覆盖回调事务，异常回滚且父级停用后拒绝新动作", async () => {
    const id = "budget-parent", aiId = "budget-child";
    const f = await fixture(aiId);
    const stamp = f.clock.stamp;
    await db.insert(scheduledJobs).values({
      id, userId:ctx.userId, accountId:ctx.accountId, name:"每日", sourceKind:id,
      schedule:"* * * * *", createdAt:stamp, updatedAt:stamp,
    });
    const parent = await f.tasks.enqueue(ctx,{
      kind:"automation_sync", ownerType:"scheduled_job", ownerId:id, idempotencyKey:id,
      payload:{job:{id},scheduledFor:stamp},
    });
    await db.insert(aiTasks).values({
      id:aiId, userId:ctx.userId, accountId:ctx.accountId, taskType:"scheduled.topic.daily",
      idempotencyKey:aiId, requestedAt:stamp, executionTaskId:f.task.id,
    });
    await db.insert(jobRuns).values({
      id:"budget-run", userId:ctx.userId, jobId:id, aiTaskId:aiId, scheduledFor:stamp, startedAt:stamp,
    });
    const payload = {aiTaskId:aiId,parentExecutionTaskId:parent.id,modelInput:{kind:"scheduled.topic.daily"}};
    await db.update(executionTasks).set({kind:"ai_task",ownerType:"ai_task",payload}).where(eq(executionTasks.id,f.task.id));
    await expect(f.lease.withBudgetLease(f.ref,"admission",async ({tx,task}) => {
      expect(task).toEqual({id:f.task.id,createdAt:stamp,executionBudget:null,deadlineAt:null});
      const locks = await tx.select({locked:sql<boolean>`xmax::text = pg_current_xact_id()::text`})
        .from(executionTasks).where(inArray(executionTasks.id,[parent.id,task.id]));
      expect(locks).toEqual([{locked:true},{locked:true}]);
      await tx.update(executionTasks).set({deadlineAt:stamp}).where(eq(executionTasks.id,task.id));
      throw new Error("预算写入中断");
    })).rejects.toThrow("预算写入中断");
    const state = await f.lease.withBudgetLease(f.ref,"settlement",async ({task})=>task);
    expect(state).toEqual({id:f.task.id,createdAt:stamp,executionBudget:null,deadlineAt:null});
    await db.update(executionTasks).set({status:"paused"}).where(eq(executionTasks.id,parent.id));
    await expect(f.lease.withBudgetLease(f.ref,"admission",async ()=>{})).rejects.toThrow("调度父任务已停止");
    await db.update(executionTasks).set({payload:{...payload,parentExecutionTaskId:"other"}}).where(eq(executionTasks.id,f.task.id));
    await expect(f.lease.withBudgetLease(f.ref,"admission",async ()=>{})).rejects.toThrow("每日父任务绑定不一致");
  });
  it("聊天端口预检保留控制与归属约束，写入仍收到完整冻结输入", async () => {
    const f = await fixture("lease-check");
    const payload = {
      aiTaskId: "lease-check",
      modelInput: { kind: "chat.run", system: "长对话".repeat(20000) },
    };
    await db
      .update(executionTasks)
      .set({ kind: "ai_task", ownerType: "ai_task", payload })
      .where(eq(executionTasks.id, f.task.id));
    await expect(f.lease.validate(f.ref, "admission")).resolves.toBeUndefined();
    const actual = await f.lease.withLease(
      f.ref,
      "admission",
      async ({ task }) => task.payload,
    );
    expect(actual).toEqual(payload);
    await expect(
      f.lease.validate({ ...f.ref, fenceToken: "old" }, "admission"),
    ).rejects.toMatchObject({ name: "ConflictError" });
    f.clock.stamp = "2026-09-05T00:00:11.000Z";
    await expect(f.lease.validate(f.ref, "admission")).rejects.toThrow(
      "租约到期",
    );
    await expect(
      f.lease.validate(f.ref, "settlement"),
    ).resolves.toBeUndefined();
    await expect(
      f.lease.validate({ ...f.ref, attempt: f.ref.attempt + 1 }, "settlement"),
    ).rejects.toMatchObject({ name: "ConflictError" });
  });
  it("准备父证明缺损不能通过聊天端口预检或写入校验", async () => {
    const f = await fixture("bad-proof");
    const payload = {
      aiTaskId: "bad-proof",
      modelInput: { kind: "chat.run" },
      preparationParentProof: null,
    };
    await db
      .update(executionTasks)
      .set({ kind: "ai_task", ownerType: "ai_task", payload })
      .where(eq(executionTasks.id, f.task.id));
    await expect(f.lease.validate(f.ref, "admission")).rejects.toMatchObject({
      name: "ZodError",
    });
    await expect(
      f.lease.withLease(f.ref, "admission", async () => "unsafe"),
    ).rejects.toMatchObject({ name: "ZodError" });
    await expect(
      f.lease.withBudgetLease(f.ref, "admission", async () => "unsafe"),
    ).rejects.toMatchObject({ name: "ZodError" });
  });
  it("旧心跳不能复活已经到期的租约", async () => {
    const f = await fixture("expired-heartbeat");
    f.clock.stamp = "2026-09-05T00:00:11.000Z";
    await expect(
      f.tasks.heartbeat({
        taskId: f.task.id,
        workerId: "worker",
        attempt: f.ref.attempt,
      }),
    ).rejects.toMatchObject({ name: "ConflictError" });
  });
});
