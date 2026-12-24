/** 最近任务读取的第二段，核对 1/6/24 个业务条目对应的真实执行状态，含工作区校验。 */
import assert from "node:assert/strict";
import { aiTasks, createDb } from "../../../backend/src/index.ts";
import { createPersistentTaskService } from "../../../backend/src/modules/execution/persistent-task.service.ts";
import { projectExecutionTasks } from "../../../backend/src/modules/ai/execution-task-projection.ts";
const { db, client } = await createDb();
const ctx = {
  userId: "fixture",
  accountId: "a",
  requestId: "timing",
  source: "user" as const,
};
const now = () => "2026-12-24T11:11:11.000Z",
  tasks = createPersistentTaskService(db, { now });
const entries = [],
  sizes = [],
  rows = [];
try {
  const tools = Array.from({ length: 128 }, (_, i) => ({
    name: "tool" + i,
    description: "任务工具的参数定义".repeat(20),
    parameters: {
      type: "object",
      properties: { ["param" + i]: { type: "string" } },
    },
  }));
  for (let i = 0; i < 24; i++) {
    const id = "task-" + i;
    const payload = { aiTaskId: id, modelInput: { kind: "chat.run", tools } };
    const task = await tasks.enqueue(ctx, {
      kind: "ai_task",
      ownerType: "ai_task",
      ownerId: id,
      idempotencyKey: id,
      payload,
    });
    sizes.push(Buffer.byteLength(JSON.stringify(payload)));
    const [business] = await db
      .insert(aiTasks)
      .values({
        id,
        userId: ctx.userId,
        accountId: ctx.accountId,
        taskType: "copilot.assist",
        status: "queued",
        requestedAt: now(),
        idempotencyKey: id,
        executionTaskId: task.id,
        inputData: {
          kind: "chat.run",
          conversationId: "chat-" + i,
          sourceMessageId: "prompt-" + i,
        },
      })
      .returning();
    entries.push(business);
  }
  for (let i = -5; i < 40; i++)
    for (let k = 0; k < 3; k++) {
      const n = [1, 6, 24][(k + i + 6) % 3],
        list = entries.slice(0, n);
      const start = performance.now();
      const projected = await projectExecutionTasks(db, ctx, list);
      const ms = performance.now() - start;
      assert.equal(projected.length, n);
      assert(
        projected.every(
          (row, j) =>
            row.id === list[j].id &&
            row.executionTaskId === list[j].executionTaskId &&
            row.status === "queued" &&
            row.runtimeStatus === "queued" &&
            row.errorMessage === null,
        ),
      );
      if (i >= 0)
        rows.push([n, sizes.slice(0, n).reduce((a, b) => a + b, 0), ms]);
    }
  console.log(
    JSON.stringify({ columns: ["count", "payloadBytes", "ms"], rows }),
  );
} finally {
  await client.close();
}
