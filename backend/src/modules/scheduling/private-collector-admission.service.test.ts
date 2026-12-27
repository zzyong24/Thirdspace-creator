import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { aiTasks, createDb, eq, scheduledJobs, type Db } from "@creatoros/backend";
import { accountGroupMemberships, accountGroups } from "../../schema/account-groups";
import { platformAccounts } from "../../schema/platform-account";
import { createExecutionLeaseService } from "../execution/execution-lease.service";
import { createPersistentTaskService } from "../execution/persistent-task.service";
import { assertAiTaskWorkspaceAdmission } from "./private-collector-admission.service";

const now = () => "2026-12-28T00:00:00.000Z";
let db: Db, client: Awaited<ReturnType<typeof createDb>>["client"], seq = 0;
beforeAll(async () => { ({ db, client } = await createDb()); });
afterAll(async () => client?.close());

async function fixture(taskType = "scheduled.self.metrics") {
  const jobId = String(++seq + 700);
  const userId = "user-" + jobId, accountId = "account-" + jobId, groupId = "group-" + jobId;
  const scope = { userId, accountId, groupId, membershipVersion: 3, groupVersion: 2 };
  const stamp = { createdAt: now(), updatedAt: now() };
  const id = "ai-" + jobId;
  await db.insert(platformAccounts).values({ id: accountId, userId, platform: "douyin", accountHandle: id, ...stamp });
  await db.insert(accountGroups).values({ id: groupId, userId, name: id, version: 2, ...stamp });
  await db.insert(accountGroupMemberships).values({ id, userId, groupId, accountId, version: 3, joinedAt: now() });
  await db.insert(scheduledJobs).values({
    id: jobId, ...scope, name: id, sourceKind: "self.metrics", schedule: "0 9 * * *", ...stamp,
  });
  const tasks = createPersistentTaskService(db, { now });
  const task = await tasks.enqueue({ ...scope, requestId: id, source: "user" }, {
    kind: "ai_task", ownerType: "ai_task", ownerId: id, idempotencyKey: id,
    payload: { aiTaskId: id, modelInput: { kind: taskType === "copilot.assist" ? "chat.run" : "scheduled.flywheel" } },
  });
  await db.insert(aiTasks).values({
    ...scope, id, taskType, executionTaskId: task.id, requestedAt: now(), idempotencyKey: id,
    inputData: { jobId, unused: "i".repeat(64_000) }, runtimeData: { executionRoute: "r".repeat(64_000) },
  });
  const claim = await tasks.claimTask({ taskId: task.id, workerId: "worker" });
  if (!claim) throw new Error("未领取隔离任务");
  const ref = { executionTaskId: task.id, attempt: claim.lease.attempt, fenceToken: claim.lease.fenceToken };
  const lease = createExecutionLeaseService(db, { now });
  return {
    id, jobId, userId, accountId, groupId,
    validate: () => lease.validate(ref, "admission"),
    archive: () => db.update(accountGroups).set({ status: "archived" }).where(eq(accountGroups.id, groupId)),
    change: (patch: Partial<typeof aiTasks.$inferInsert>) => db.update(aiTasks).set(patch).where(eq(aiTasks.id, id)),
  };
}

it.each(["copilot.assist", "scheduled.self.metrics"])(
  "%s 在任务行锁前后都重验工作区，不将路由与无关输入带回应用",
  async taskType => {
    const f = await fixture(taskType);
    if (taskType === "scheduled.self.metrics") await f.archive();
    const trace: string[] = [], bytes: number[] = [];
    const transaction = client.transaction.bind(client);
    const spy = vi.spyOn(client, "transaction").mockImplementation(callback =>
      transaction(async tx => {
        const query = tx.query.bind(tx);
        tx.query = async <T>(...args: Parameters<typeof query>) => {
          const result = await query<T>(...args);
          if (/from "execution_tasks".*for update/is.test(args[0])) trace.push("lock");
          if (/from "ai_tasks"/i.test(args[0]) && result.fields.some(field => field.name === "membership_version")) {
            trace.push("membership");
            bytes.push(Buffer.byteLength(JSON.stringify(result.rows)));
          }
          return result;
        };
        return callback(tx);
      }),
    );
    try { await f.validate(); }
    finally { spy.mockRestore(); }
    expect(trace).toEqual(["membership", "lock", "membership"]);
    expect(Math.max(...bytes)).toBeLessThan(1024);
  },
);

it("私有作业仅按原字符串 ID 取证，旧数据的解码与完整业务任务一致", async () => {
  const f = await fixture();
  await f.archive();
  // 数字形式的字符串是有效 ID。数据库中的数字不能因文本提取而获得同一权限。
  const valid = [{ jobId: f.jobId }, JSON.stringify({ jobId: f.jobId })];
  const invalid = [
    { jobId: Number(f.jobId) },
    { jobId: true }, { jobId: null }, { jobId: [f.jobId] }, { jobId: { id: f.jobId } },
    { jobId: "missing" }, {}, [{ jobId: f.jobId }], false, "invalid",
  ];
  for (const [i, inputData] of [...valid, ...invalid].entries()) {
    await f.change({ inputData });
    const [full] = await db.select().from(aiTasks).where(eq(aiTasks.id, f.id));
    for (const check of [() => db.transaction(tx => assertAiTaskWorkspaceAdmission(tx, full!)), f.validate]) {
      if (i < valid.length) await expect(check()).resolves.toBeUndefined();
      else await expect(check()).rejects.toThrow(
        typeof inputData === "object" && "jobId" in inputData && inputData.jobId === "missing"
          ? "采集作业与当前真实账号归属不符" : "账号组不可用",
      );
    }
  }
});

it("业务映射缺失或错配时仍按执行任务核对工作区，不能继承归档豁免", async () => {
  for (const patch of [
    { executionTaskId: null }, { groupVersion: 1 }, { membershipVersion: 2 }, { userId: "other" },
    { accountId: "other" }, { groupId: "other" }, { taskType: "copilot.assist" },
  ]) {
    const f = await fixture();
    await f.change(patch);
    await expect(f.validate()).resolves.toBeUndefined();
    await f.archive();
    await expect(f.validate()).rejects.toThrow("账号组不可用");
  }
  const f = await fixture();
  await db.delete(aiTasks).where(eq(aiTasks.id, f.id));
  await expect(f.validate()).resolves.toBeUndefined();
  await f.archive();
  await expect(f.validate()).rejects.toThrow("账号组不可用");
});

it("同租约重验当前作业、真实账号和成员，拒绝过期授权", async () => {
  const f = await fixture();
  await f.archive();
  const job = eq(scheduledJobs.id, f.jobId);
  await f.validate();
  await db.update(scheduledJobs).set({ membershipVersion: 1 }).where(job);
  await expect(f.validate()).rejects.toThrow("采集作业与当前真实账号归属不符");
  await db.update(scheduledJobs).set({ membershipVersion: 3, sourceKind: "comments" }).where(job);
  await expect(f.validate()).rejects.toThrow("采集作业与当前真实账号归属不符");
  await db.update(scheduledJobs).set({ sourceKind: "self.metrics" }).where(job);
  await f.validate();
  await db.update(accountGroupMemberships).set({ version: 4 }).where(eq(accountGroupMemberships.id, f.id));
  await expect(f.validate()).rejects.toThrow("账号归属已改变");
  const otherGroup = f.groupId + "-other";
  await db.insert(accountGroups).values({
    id: otherGroup, userId: f.userId, name: "其他组", createdAt: now(), updatedAt: now(),
  });
  await db.update(accountGroupMemberships).set({ version: 3, groupId: otherGroup }).where(eq(accountGroupMemberships.id, f.id));
  await expect(f.validate()).rejects.toThrow("账号归属已改变");
  await db.update(platformAccounts).set({ status: "archived" }).where(eq(platformAccounts.id, f.accountId));
  await expect(f.validate()).rejects.toThrow("平台账号不可用");
});
