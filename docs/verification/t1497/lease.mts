/** 对照只核验租约与带业务回调读取。时间包括同一事务的锁、归属和父任务核验。 */
import assert from "node:assert/strict";
import { createDb } from "../../../backend/src/index.ts";
import { createPersistentTaskService } from "../../../backend/src/modules/execution/persistent-task.service.ts";
import { createExecutionLeaseService } from "../../../backend/src/modules/execution/execution-lease.service.ts";

const { db, client } = await createDb();
const ctx = {
  userId: "fixture",
  accountId: "a",
  requestId: "timing",
  source: "user" as const,
};
const now = () => "2026-12-24T11:11:11.000Z",
  tasks = createPersistentTaskService(db, { now }),
  leases = createExecutionLeaseService(db, { now });
const rows = [];
try {
  const samples = [];
  for (const count of [1, 128, 640]) {
    const tools = Array.from({ length: count }, (_, i) => ({
      name: "fixture" + i,
      description: "工具说明".repeat(44),
      schema: {
        type: "object",
        properties: { ["option" + i]: { type: "string" } },
        additionalProperties: false,
      },
    }));
    const ownerId = "fixture-" + count;
    const payload = {
      aiTaskId: ownerId,
      modelInput: { kind: "chat.run", tools },
      hostContext: { surface: "topics" },
    };
    const task = await tasks.enqueue(ctx, {
      kind: "ai_task",
      ownerType: "ai_task",
      ownerId,
      idempotencyKey: ownerId,
      payload,
    });
    const claim = await tasks.claimTask({ taskId: task.id, workerId: "test" });
    assert(claim);
    const ref = {
      executionTaskId: task.id,
      attempt: claim.lease.attempt,
      fenceToken: claim.lease.fenceToken,
    };
    samples.push({
      count,
      bytes: Buffer.byteLength(JSON.stringify(payload)),
      ref,
    });
  }
  const modes = ["admission", "settlement"] as const;
  for (let i = -10; i < 40; i++) {
    for (let j = 0; j < samples.length; j++) {
      const { count, bytes, ref } = samples[(i + j + 12) % samples.length]!;
      for (const mode of modes)
        for (const checkOnly of i % 2 ? [true, false] : [false, true]) {
          const t = performance.now();
          if (checkOnly) {
            if (typeof leases.validate === "function")
              await leases.validate(ref, mode);
            else await leases.withLease(ref, mode, async () => {});
          } else {
            const n = await leases.withLease(
              ref,
              mode,
              async ({ task }) =>
                (task.payload as { modelInput: { tools: unknown[] } })
                  .modelInput.tools.length,
            );
            assert.equal(n, count);
          }
          if (i >= 0)
            rows.push([
              count,
              bytes,
              mode,
              checkOnly,
              +(performance.now() - t).toFixed(4),
            ]);
        }
    }
  }
  console.log(
    JSON.stringify({
      ts: new Date().toISOString(),
      columns: ["count", "bytes", "mode", "checkOnly", "ms"],
      rows,
    }),
  );
} finally {
  await client.close();
}
