// 从 backend 目录运行 node --import tsx ../docs/verification/t1516/stream-bench.mjs 。只用内存 PGlite。
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { createDb, eq, aiTasks, executionCalls } from "../../../backend/src/index.ts";
import { createPersistentTaskService } from "../../../backend/src/modules/execution/persistent-task.service.ts";
import { createExecutionCallLedgerService } from "../../../backend/src/modules/execution/execution-call-ledger.service.ts";
import { createExecutionStreamService } from "../../../backend/src/modules/execution/execution-stream.service.ts";

// 与服务加载同一份契约，用于额外样本中统计冻结输入被解析的次数。
const backendRequire = createRequire(new URL("../../../backend/package.json", import.meta.url));
const { chatWorkerInputSchema } = await import(pathToFileURL(backendRequire.resolve("@creatoros/contract/execution-worker")).href);

const ctx = { userId: "bench", accountId: "local", requestId: "probe", source: "user" };
const now = () => "2026-12-27T00:00:00.000Z";
const warmup = 9;
const count = 51;
const source = createHash("sha256");
for (const part of ["stream", "lease"]) {
  const file = new URL(`../../../backend/src/modules/execution/execution-${part}.service.ts`, import.meta.url);
  source.update(readFileSync(file, "utf8").replaceAll("\r\n", "\n"));
}
const { db, client } = await createDb();
const tasks = createPersistentTaskService(db, { now });
const ledger = createExecutionCallLedgerService(db, {
  now, budget: { maxCalls: 5, maxTokens: 1000, deadlineMs: 60000 },
});
const stream = createExecutionStreamService(db, { now });

async function run(bytes, path) {
  const tool = path === "tool";
  const id = `bench-${path}-${bytes}`;
  // 仅构造符合聊天输入结构的等长占位字段。没有真实图片、模型、网络或用户数据。
  const content = [{ type: "text", text: "hello" }];
  if (bytes) {
    // 按固定种子构造难以压缩的等长数据，避免数据库把重复字符压缩为极小的值。
    const base64 = createHash("shake256", { outputLength: bytes * 3 / 4 }).update("T-1516").digest("base64");
    assert.equal(base64.length, bytes);
    content.push({ type: "image", image: "data:image/png;base64," + base64 });
  }
  const modelInput = chatWorkerInputSchema.parse({
    executionEngine: "pi", kind: "chat.run", operationKey: "chat", capability: "agent.chat",
    userId: ctx.userId, accountId: ctx.accountId, conversationId: "c", sourceMessageId: "m",
    system: "", messages: [{ role: "user", content }], maxSteps: 4, maxOutputTokens: 100, tools: [],
  });
  const task = await tasks.enqueue(ctx, {
    kind: "ai_task", ownerType: "ai_task", ownerId: id, idempotencyKey: id, payload: { aiTaskId: id, modelInput },
  }, async (tx, execution) => {
    await tx.insert(aiTasks).values({
      id, userId: ctx.userId, accountId: ctx.accountId, executionTaskId: execution.id, requestedAt: now(),
      taskType: "copilot.assist", inputData: { kind: "chat.run" }, idempotencyKey: id,
    });
  });
  const { lease } = await tasks.claimTask({ taskId: task.id, workerId: "worker" });
  const ref = { executionTaskId: task.id, attempt: lease.attempt, fenceToken: lease.fenceToken };
  const call = await ledger.reserve(ref, {
    operationKey: "stream", kind: tool ? "tool" : "model", inputDigest: "sha256:" + "a".repeat(64), reservedTokens: 100,
  });
  await ledger.start(ref, call.id);
  if (tool) await db.update(executionCalls).set({ toolExecutionClaimId: "host" }).where(eq(executionCalls.id, call.id));

  const batch = startIndex => ({
    callId: call.id, startIndex, chunks: [{ type: "text-delta", id: "t", delta: "hi" }],
  });
  const progress = i => ({
    status: "running", operationId: call.id, progressCursor: "step-" + i,
    content: [{ type: "text", text: "hi" }], artifactRefs: [],
  });
  const append = tool ? input => stream.appendWorkbenchProgress(ref, call.id, input)
    : input => stream.append(ref, input);
  const inputAt = tool ? progress : batch;
  const ms = [];
  for (let i = 0; i < warmup + count; i++) {
    const input = inputAt(i);
    const start = performance.now();
    const saved = await append(input);
    const elapsed = performance.now() - start;
    if (i >= warmup) ms.push(+elapsed.toFixed(3));
    assert.deepEqual(saved, { nextIndex: i + 1, lastSequence: i + 1 });
  }
  // 单独样本观察驱动向宿主返回的结果序列化字节，不把观察开销计入上面的耗时。
  let statements = 0;
  let schemaChecks = 0;
  const originalParse = chatWorkerInputSchema.safeParse;
  const sizes = [];
  const transaction = client.transaction;
  client.transaction = callback => transaction.call(client, async tx => {
    const query = tx.query.bind(tx);
    tx.query = async (...args) => {
      statements++;
      const result = await query(...args);
      if (/from "execution_tasks"[^;]+for update/i.test(args[0])) {
        sizes.push(Buffer.byteLength(JSON.stringify(result.rows)));
      }
      return result;
    };
    return callback(tx);
  });
  chatWorkerInputSchema.safeParse = function (...args) {
    schemaChecks++;
    return originalParse.apply(this, args);
  };
  try { await append(inputAt(warmup + count)); }
  finally {
    client.transaction = transaction;
    chatWorkerInputSchema.safeParse = originalParse;
  }
  assert.equal(sizes.length, 1);
  const saved = await stream.read(ctx, task.id);
  assert.equal(saved.events.length, count + warmup + 1);
  assert.equal(saved.status, "running");
  saved.events.forEach(({ sequence, callId, callIndex, chunk }, i) => {
    assert.equal(callId, call.id);
    assert.equal(sequence, i + 1);
    assert.equal(callIndex, i);
    assert.deepEqual(chunk, tool ? {
      type: "data-workbench-progress", id: call.id,
      data: { operationId: call.id, progressCursor: progress(i).progressCursor, content: progress(i).content },
    } : batch(i).chunks[0]);
  });
  // 单独测内存中的校验，不将其与总耗时直接相加减。
  const control = [];
  if (!tool) for (let i = 0; i < warmup + count; i++) {
    const start = performance.now();
    const result = chatWorkerInputSchema.safeParse(modelInput);
    const elapsed = performance.now() - start;
    assert(result.success);
    if (i >= warmup) control.push(+elapsed.toFixed(3));
  }
  const schemaControlP50 = control.sort((a, b) => a - b)[Math.floor(count / 2)];
  const sorted = [...ms].sort((a, b) => a - b);
  return { path, bytes, statements, schemaChecks, schemaControlP50, lockRowBytes: sizes[0], rows: saved.events.length, ms,
    p50: sorted[Math.floor(count / 2)], p95: sorted[Math.ceil(count * .95) - 1] };
}

try {
  const rows = [];
  for (const path of ["model", "tool"]) {
    for (const bytes of [0, 131072, 1048576, 4194304]) rows.push(await run(bytes, path));
  }
  console.log(JSON.stringify({ node: process.version, os: process.platform, arch: process.arch,
    source: source.digest("hex"), warmup, count, rows }));
} finally {
  await client.close();
}
