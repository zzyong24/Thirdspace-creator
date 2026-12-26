/** 从候选 backend 运行 node --import tsx path/idle-read.mts <原版根> <候选根>。
 * 两份服务读同一份内存快照，每轮交换顺序。只记录耗时和计数。 */
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
const roots = process.argv.slice(2).map((r) => resolve(r, "backend/src"));
assert.equal(roots.length, 2);
const load = (i: number, file: string) =>
  import(pathToFileURL(resolve(roots[i], file + ".ts")).href);
const service = (i: number, name: string) =>
  load(i, "modules/execution/" + name + ".service");
const { createDb, executionTasks, executionStreamEvents, eq } = await load(
  1,
  "index",
);
const { createPersistentTaskService } = await service(1, "persistent-task");
const { createExecutionCallLedgerService } = await service(
  1,
  "execution-call-ledger",
);
const { db, client } = await createDb();
const report: any = {
  platform: process.platform,
  node: process.version,
  n: 60,
  warmup: 6,
  pairs: {},
};
const now = () => "2026-09-05T00:00:00.000Z";
const ctx = { userId: "u", accountId: "a", requestId: "t1507", source: "user" };
let transactions = 0;
const monitored = new Proxy(db, {
  get(target, key) {
    if (key === "transaction")
      return (...args) => {
        transactions++;
        return target.transaction(...args);
      };
    return Reflect.get(target, key, target);
  },
});
try {
  const tasks = createPersistentTaskService(db, { now });
  const task = await tasks.enqueue(ctx, {
    kind: "ai_task",
    ownerType: "ai_task",
    ownerId: "timing",
    idempotencyKey: "timing",
    payload: {},
  });
  const claim = await tasks.claimTask({ taskId: task.id, workerId: "w" });
  const ref = {
    executionTaskId: task.id,
    attempt: claim.lease.attempt,
    fenceToken: claim.lease.fenceToken,
  };
  const ledger = createExecutionCallLedgerService(db, {
    now,
    budget: { maxCalls: 2, maxTokens: 1000, deadlineMs: 60000 },
  });
  const call = await ledger.reserve(ref, {
    operationKey: "stream",
    kind: "model",
    inputDigest: "sha256:" + "2".repeat(64),
    reservedTokens: 100,
  });
  await ledger.start(ref, call.id);
  const variants = [];
  for (const i of [0, 1]) {
    const { createExecutionStreamService } = await service(
      i,
      "execution-stream",
    );
    const { createExecutionLeaseService } = await service(i, "execution-lease");
    const stream = createExecutionStreamService(monitored, { now }),
      leases = createExecutionLeaseService(monitored, { now });
    variants.push({
      status: () =>
        leases.readStatus
          ? leases.readStatus(ref)
          : leases.withLease(ref, "settlement", async ({ task }) => ({
              status: task.status,
              deadlineAt: task.deadlineAt,
            })),
      page: (afterSequence: number) =>
        stream.read(ctx, task.id, { afterSequence }),
    });
  }
  async function sample(
    name: string,
    action: (v: any) => Promise<any>,
    check: (r: any) => void,
  ) {
    const pairs = [];
    for (let i = -report.warmup; i < report.n; i++) {
      const values = [],
        ms = [],
        tx = [];
      for (const k of i % 2 ? [1, 0] : [0, 1]) {
        transactions = 0;
        const t = performance.now();
        values[k] = await action(variants[k]);
        ms[k] = +(performance.now() - t).toFixed(4);
        tx[k] = transactions;
      }
      assert.deepEqual(values[1], values[0]);
      check(values[1]);
      if (i >= 0) pairs.push([...ms, ...tx]);
    }
    report.pairs[name] = pairs;
  }
  await sample(
    "empty",
    (v) => v.page(0),
    (p) => assert(p.status === "running" && !p.events.length && !p.hasMore),
  );
  for (const bytes of [2048, 400000]) {
    await db
      .update(executionTasks)
      .set({ payload: { frozen: "x".repeat(bytes) } })
      .where(eq(executionTasks.id, task.id));
    await sample(
      "status" + bytes,
      (v) => v.status(),
      (r) => assert.equal(r.status, "running"),
    );
  }
  const count = 4096;
  for (let j = 0; j < count; j += 256) {
    await db.insert(executionStreamEvents).values(
      Array.from({ length: 256 }, (_, k) => ({
        executionTaskId: task.id,
        sequence: j + k + 1,
        callId: call.id,
        callIndex: j + k,
        chunk: { type: "text-delta", id: "reply", delta: String(j + k) },
        createdAt: now(),
      })),
    );
  }
  await sample(
    "historyFirst",
    (v) => v.page(0),
    (p) => assert(p.events.length === 64 && p.hasMore && p.nextSequence === 64),
  );
  await sample(
    "historyTail",
    (v) => v.page(count),
    (p) => assert(!p.events.length && !p.hasMore && p.nextSequence === count),
  );
  await db
    .update(executionTasks)
    .set({ status: "succeeded" })
    .where(eq(executionTasks.id, task.id));
  await sample(
    "done",
    (v) => v.page(count - 1),
    (p) =>
      assert(
        p.status === "succeeded" &&
          p.events.length === 1 &&
          p.nextSequence === count,
      ),
  );
  console.log(JSON.stringify(report));
} finally {
  await client.close();
}
