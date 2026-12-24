import { createDb } from "../../../backend/src/index.ts";
import { createPersistentTaskService } from "../../../backend/src/modules/execution/persistent-task.service.ts";
import { createChatWorkerDispatcher } from "../../../backend/src/modules/execution/model-worker-dispatcher.ts";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
const { db, client } = await createDb(),
  ctx = {
    userId: "fixture",
    accountId: "a",
    requestId: "timing",
    source: "user",
  },
  tasks = createPersistentTaskService(db);
const now = () => performance.now(),
  diff = (a, b) => +(a - b).toFixed(2);
let out = {
  ts: new Date().toISOString(),
  columns: ["offset", "enqueuedMs", "pickedMs", "waitMs"],
  rows: [],
};
const within = async (promise) => {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise(
        (_, rej) =>
          (timer = setTimeout(() => rej(new Error("deadline")), 4200)),
      ),
    ]);
  } finally {
    clearTimeout(timer);
  }
};
try {
  for (const [i, offset] of [
    0, 1000, 500, 1500, 1950, 250, 1250, 750, 1750, 0, 1000, 500, 1500,
  ].entries()) {
    const initial = Promise.withResolvers(),
      claimed = Promise.withResolvers();
    let empty = 0,
      anchor = null,
      tid = null;
    const observed = new Proxy(db, {
      get(target, prop) {
        if (prop === "transaction")
          return async (...args) => {
            const r = await target.transaction(...args);
            if (r === null && ++empty === 2) {
              anchor = now();
              initial.resolve();
            }
            if (tid && r?.task?.id === tid && r?.lease?.attempt === 1)
              claimed.resolve(now());
            return r;
          };
        return Reflect.get(target, prop, target);
      },
    });
    const host = createChatWorkerDispatcher(observed, {
      entryPath: "/nonexistent/diagnostic-no-worker",
      workerId: "probe-" + i,
      budget: { maxCalls: 48, maxTokens: 1000000, deadlineMs: 600000 },
      modelConcurrency: 2,
      tools: {},
      resolveModelCredential: async () => {
        throw new Error("not available");
      },
    });
    try {
      host.start();
      await within(initial.promise);
      if (offset) await delay(offset);
      const t = await tasks.enqueue(ctx, {
        kind: "ai_task",
        ownerType: "ai_task",
        ownerId: "probe-" + i,
        idempotencyKey: "diag-" + i,
        payload: { modelInput: { kind: "chat.run" } },
      });
      tid = t.id;
      const enqueued = now();
      (host.wake ?? host.start)();
      const picked = await within(claimed.promise);
      out.rows.push([
        offset,
        diff(enqueued, anchor),
        diff(picked, anchor),
        diff(picked, enqueued),
      ]);
    } finally {
      await host.stop();
    }
  }
  console.log(JSON.stringify(out));
} catch (e) {
  console.error(
    "FAILED",
    out.rows,
    e.message.slice(0, 250),
    e.stack.split("\n").slice(1, 4),
  );
  process.exitCode = 1;
} finally {
  await client.close();
}
