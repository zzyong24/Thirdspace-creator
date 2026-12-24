/** 对照同一占用大小的任务行。只读空游标，避免把真实推理或任务创建时间计入。 */
import assert from "node:assert/strict";
import { createDb } from "../../../backend/src/index.ts";
import { createPersistentTaskService } from "../../../backend/src/modules/execution/persistent-task.service.ts";
import { createExecutionStreamService } from "../../../backend/src/modules/execution/execution-stream.service.ts";

const { db, client } = await createDb();
const ctx = {
  userId: "fixture",
  accountId: "a",
  requestId: "timing",
  source: "user" as const,
};
const tasks = createPersistentTaskService(db);
const stream = createExecutionStreamService(db, {
  now: () => new Date().toISOString(),
});
const rows = [];
try {
  const cases = [];
  for (const bytes of [2130, 354306, 2072682]) {
    const prefix = { modelInput: { kind: "chat.run", system: "" } };
    prefix.modelInput.system = "测".repeat(
      Math.floor((bytes - Buffer.byteLength(JSON.stringify(prefix))) / 3),
    );
    prefix.modelInput.system += "x".repeat(
      bytes - Buffer.byteLength(JSON.stringify(prefix)),
    );
    assert.equal(Buffer.byteLength(JSON.stringify(prefix)), bytes);
    const task = await tasks.enqueue(ctx, {
      kind: "ai_task",
      ownerType: "ai_task",
      ownerId: "stream-" + bytes,
      idempotencyKey: "probe-" + bytes,
      payload: prefix,
    });
    cases.push({ bytes, id: task.id });
  }
  for (let i = -24; i < 102; i++) {
    for (let j = 0; j < cases.length; j++) {
      const { bytes, id } = cases[(i + j + 24) % cases.length]!;
      const t = performance.now();
      const result = await stream.read(ctx, id, { afterSequence: 0 });
      const elapsed = performance.now() - t;
      assert.deepEqual(result.events, []);
      assert(!result.hasMore && result.nextSequence === 0);
      if (i >= 0) rows.push([bytes, +elapsed.toFixed(4)]);
    }
  }
  console.log(
    JSON.stringify({
      ts: new Date().toISOString(),
      columns: ["bytes", "readMs"],
      rows,
    }),
  );
} finally {
  await client.close();
}
