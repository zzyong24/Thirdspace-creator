// 在 backend 目录执行 node --import tsx ../docs/verification/t1528/identity-bench.mjs
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createDb, eq, executionTasks } from "../../../backend/src/index.ts";
import { createChatFixtureService } from "../../../backend/src/modules/execution/chat-submission.fixture.ts";
import { createChatTurnSubmissionService } from "../../../backend/src/modules/ai/chat-turn-submission.service.ts";
import { freezeSelectedModelRoutes } from "../../../backend/src/modules/ai-runtime/capability-model-routing.ts";
import { createPersistentTaskService } from "../../../backend/src/modules/execution/persistent-task.service.ts";
import { createExecutionModelIdentityService } from "../../../backend/src/modules/execution/execution-model-identity.service.ts";

const file = new URL("../../../backend/src/modules/execution/execution-model-identity.service.ts", import.meta.url);
const source = createHash("sha256").update(readFileSync(file, "utf8").replaceAll("\r\n", "\n")).digest("hex");
const warmup = 3, count = 21;
const now = () => "2026-12-28T00:00:00.000Z";
let seq = 0;
const nextId = prefix => prefix + "-probe-" + String(++seq).padStart(5, "0");
const capability = "copilot.assist";
const routeIdentity = { protocolKind: "codex-app-server", runtimeVersion: "0.159.3", requestedModel: "fixture" };
const credential = { engine: "codex", ...routeIdentity };
const modelIdentity = { ...credential, schemaVersion: 1, capability };
const { db, client } = await createDb();
const ai = createChatFixtureService({ db, now, nextId });
const tasks = createPersistentTaskService(db, { now });
const service = createExecutionModelIdentityService(db, { now });

// 另用一个任务计数，避免采集 SQL 参数影响延时。不记录输入正文和参数内容。
async function observe(run, expectedWrites) {
  const stats = { queries: 0, locks: 0, writes: 0, writeBytes: 0 };
  const original = client.transaction;
  client.transaction = callback => original.call(client, async tx => {
    const query = tx.query.bind(tx);
    tx.query = async (...args) => {
      const sql = args[0].trim();
      stats.queries++;
      if (/from "execution_tasks"[\s\S]*order by [\s\S]*"id" asc for update/i.test(sql)) stats.locks++;
      if (/^update "execution_tasks" set "payload"/i.test(sql)) {
        stats.writes++;
        for (const arg of args[1]) stats.writeBytes += Buffer.byteLength(arg);
      }
      return query(...args);
    };
    return callback(tx);
  });
  try { await run(); }
  finally { client.transaction = original; }
  assert.equal(stats.locks, 1);
  assert.equal(stats.writes, expectedWrites);
  return stats;
}

async function sample(content, mode, probe) {
  const ctx = { userId: nextId("user"), accountId: nextId("acct"), requestId: "local", source: "user" };
  const conversation = await ai.createConversation(ctx, { title: "probe", projectId: null, scope: "global" });
  const message = await ai.createMessage(ctx, conversation.id, { content: "你好" });
  const executionRoute = await freezeSelectedModelRoutes({
    choices: { text: "codex", vision: "codex", image: "self", video: "self", audio: "local", embed: "self" },
    revision: 1, main: { mode, capability },
    read: async (_, selected) => selected === "codex"
      ? { status: "ready", identity: routeIdentity }
      : { status: "unavailable", reasonCode: "MODEL_NOT_CONFIGURED" },
  });
  const { executionTaskId: id } = await createChatTurnSubmissionService(db, {
    nextId, now,
    assemble: async () => ({
      capability, system: "测试", messages: [{ role: "user", content }],
      maxSteps: 4, maxOutputTokens: 64, executionRoute, executionEngine: "codex", chatModelMode: mode,
      tools: [{ name: "context.projects", version: "1", description: "项目", parameters: { type: "object" }, effect: "none" }],
    }),
  }).submit(ctx, { conversationId: conversation.id, sourceMessageId: message.id, executionEngine: "codex" });
  const { lease } = await tasks.claimTask({ taskId: id, workerId: "worker" });
  const ref = { executionTaskId: id, attempt: lease.attempt, fenceToken: lease.fenceToken };
  const readRow = async () => (await db.select().from(executionTasks).where(eq(executionTasks.id, id)))[0];
  const expected = await readRow();
  assert.equal(expected.payload.modelIdentity, undefined);
  assert.deepEqual(expected.payload.modelInput.messages[0].content, content);
  expected.payload.modelIdentity = modelIdentity;
  const pin = () => service.pin(ref, capability, credential);
  let result;
  if (probe) {
    const check = async () => assert.deepEqual(await pin(), credential);
    const first = await observe(check, 1);
    const replay = await observe(check, 0);
    const conflict = await observe(() => assert.rejects(service.pin(ref, capability,
      { ...credential, requestedModel: "changed" }), /MODEL_ROUTE_IDENTITY_CHANGED/), 0);
    assert.deepEqual(await service.read(ref), modelIdentity);
    result = { first, replay, conflict };
  } else {
    const start = performance.now();
    const returned = await pin();
    const pinned = performance.now();
    const saved = await service.read(ref);
    const end = performance.now();
    assert.deepEqual(returned, credential);
    assert.deepEqual(saved, modelIdentity);
    result = { pin: +(pinned - start).toFixed(3), read: +(end - pinned).toFixed(3) };
  }
  assert.deepEqual(await readRow(), expected);
  return result;
}

function summary(ms) {
  const sorted = [...ms].sort((a, b) => a - b);
  return { p50: sorted[Math.floor(count / 2)], p95: sorted[Math.ceil(count * .95) - 1], ms };
}

async function run(bytes) {
  const content = [{ type: "text", text: "你好" }];
  if (bytes) {
    const data = createHash("shake256", { outputLength: bytes * 3 / 4 }).update("T-1528").digest("base64");
    assert.equal(data.length, bytes);
    content.push({ type: "image", image: "data:image/png;base64," + data });
  }
  const mode = bytes ? "vision" : "text";
  const timings = [];
  for (let i = 0; i < warmup + count; i++) {
    const row = await sample(content, mode, false);
    if (i >= warmup) timings.push(row);
  }
  const sql = await sample(content, mode, true);
  return { bytes, writeBytes: sql.first.writeBytes, pin: summary(timings.map(t => t.pin)),
    read: summary(timings.map(t => t.read)), sql };
}

const rows = [];
try {
  for (const bytes of [0, 131072, 4194304]) rows.push(await run(bytes));
} finally {
  await client.close();
}
console.log(JSON.stringify({ source, node: process.version, os: process.platform, arch: process.arch, warmup, count, rows }));
