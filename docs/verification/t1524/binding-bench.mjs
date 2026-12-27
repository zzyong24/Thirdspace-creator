// 在 backend 目录运行 node --import tsx ../docs/verification/t1524/binding-bench.mjs
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createDb, eq, executionCalls, executionTasks } from "../../../backend/src/index.ts";
import { createChatFixtureService } from "../../../backend/src/modules/execution/chat-submission.fixture.ts";
import { createChatTurnSubmissionService } from "../../../backend/src/modules/ai/chat-turn-submission.service.ts";
import { createExternalChatTurnService } from "../../../backend/src/modules/ai/external-chat-turn.service.ts";
import { freezeSelectedModelRoutes } from "../../../backend/src/modules/ai-runtime/capability-model-routing.ts";
import { createPersistentTaskService } from "../../../backend/src/modules/execution/persistent-task.service.ts";
import { createExecutionCodexCallService } from "../../../backend/src/modules/execution/execution-codex-call.service.ts";

const file = new URL("../../../backend/src/modules/execution/execution-codex-call.service.ts", import.meta.url);
const source = createHash("sha256").update(readFileSync(file, "utf8").replaceAll("\r\n", "\n")).digest("hex");
const warmup = 3;
const count = 21;
const now = () => "2026-12-27T00:00:00.000Z";
let seq = 0;
const nextId = prefix => prefix + "-probe-" + String(++seq).padStart(5, "0");
const { db, client } = await createDb();
const ai = createChatFixtureService({ db, now, nextId });
const tasks = createPersistentTaskService(db, { now });
const external = createExternalChatTurnService(db, { budget: { maxCalls: 48, maxTokens: 1000000, deadlineMs: 600000 }, now });
const native = createExecutionCodexCallService(db, { now });

// 一次独立观测只统计写回 execution_tasks 的参数，排除探针本身对计时的干扰。
async function writeSize(run) {
  const sizes = [];
  const original = client.transaction;
  client.transaction = callback => original.call(client, async tx => {
    const query = tx.query.bind(tx);
    tx.query = async (...args) => {
      if (/^update "execution_tasks" set "payload"/i.test(args[0].trim())) {
        sizes.push(args[1].reduce((bytes, arg) => bytes + Buffer.byteLength(arg), 0));
      }
      return query(...args);
    };
    return callback(tx);
  });
  try { await run(); }
  finally { client.transaction = original; }
  assert.equal(sizes.length, 1);
  return sizes[0];
}

async function sample(bytes, content, record) {
  const mode = bytes ? "vision" : "text";
  const ctx = { userId: nextId("user"), accountId: nextId("acct"), requestId: "local", source: "user" };
  const conversation = await ai.createConversation(ctx, { title: "probe", projectId: null, scope: "global" });
  const message = await ai.createMessage(ctx, conversation.id, { content: "你好" });
  const executionRoute = await freezeSelectedModelRoutes({
    choices: { text: "codex", vision: "codex", image: "self", video: "self", audio: "local", embed: "self" },
    revision: 1, main: { mode, capability: "copilot.assist" },
    read: async (_, selected) => selected === "codex"
      ? { status: "ready", identity: { protocolKind: "codex-app-server", runtimeVersion: "0.159.3", requestedModel: "fixture" } }
      : { status: "unavailable", reasonCode: "MODEL_NOT_CONFIGURED" },
  });
  const { executionTaskId: id } = await createChatTurnSubmissionService(db, {
    nextId, now,
    assemble: async () => ({
      capability: "copilot.assist", system: "测试", messages: [{ role: "user", content }],
      maxSteps: 4, maxOutputTokens: 64, executionRoute, executionEngine: "codex", chatModelMode: mode,
      tools: [{ name: "context.projects", version: "1", description: "项目", parameters: { type: "object" }, effect: "none" }],
    }),
  }).submit(ctx, { conversationId: conversation.id, sourceMessageId: message.id, executionEngine: "codex" });
  const { lease } = await tasks.claimTask({ taskId: id, workerId: "worker" });
  const ref = { executionTaskId: id, attempt: lease.attempt, fenceToken: lease.fenceToken };
  const { callId } = await external.reserve(ref, {});
  const threadId = nextId("thread"), turnId = nextId("turn");
  const start = { callId, sessionId: threadId, protocolKind: "codex-app-server", protocolVersion: 1 };
  await external.prepareThread(ref, start);
  await external.start(ref, start);
  await external.recordProviderTurn(ref, { callId, providerTurnId: turnId });

  const read = async () => (await db.select().from(executionTasks).where(eq(executionTasks.id, id)))[0];
  const expected = await read();
  assert(!expected.payload.codexCalls);
  const binding = {};
  expected.payload.codexCalls = { [callId]: binding };
  const tool = { callId, toolCallId: "test-tool", toolName: "context_projects", input: "{}" };
  const observedUsage = { inputTokens: 7, outputTokens: 3, totalTokens: 10 };
  const modelFacts = { model: "fixture", modelProvider: "openai" };
  const bind = patch => native.invoke(ref, "bindCodexCall", { callId, ...patch });
  for (const [name, patch] of [
    ["thread", { threadId, turnId }], ["tool", { tools: { [tool.toolCallId]: tool } }],
    ["usage", { observedUsage }], ["facts", { modelFacts }],
  ]) {
    const run = () => name === "tool" ? native.invoke(ref, "recordCodexToolCall", tool) : bind(patch);
    const result = await record(name, run);
    Object.assign(binding, patch);
    assert.deepEqual(result, name === "tool" ? binding : { ...binding, budgetExceeded: false });
    assert.deepEqual(await read(), expected);
  }
  assert.deepEqual(await native.invoke(ref, "readCodexCall", { callId }), binding);
  const [call] = await db.select().from(executionCalls).where(eq(executionCalls.id, callId));
  assert.equal(call.status, "started");
  assert.equal(call.totalTokens, 10);
  assert.deepEqual(call.usage, observedUsage);
}

async function run(bytes) {
  const content = [{ type: "text", text: "你好" }];
  if (bytes) {
    const data = createHash("shake256", { outputLength: bytes * 3 / 4 }).update("T-1524").digest("base64");
    assert.equal(data.length, bytes);
    content.push({ type: "image", image: "data:image/png;base64," + data });
  }
  const results = {};
  for (let i = 0; i <= warmup + count; i++) {
    await sample(bytes, content, async (name, invoke) => {
      const item = results[name] ??= { ms: [] };
      if (i === warmup + count) {
        let value;
        item.writeBytes = await writeSize(async () => { value = await invoke(); });
        return value;
      }
      const t = performance.now();
      const value = await invoke();
      const elapsed = performance.now() - t;
      if (i >= warmup) item.ms.push(+elapsed.toFixed(3));
      return value;
    });
  }
  for (const item of Object.values(results)) {
    const sorted = [...item.ms].sort((a, b) => a - b);
    item.p50 = sorted[Math.floor(count / 2)];
    item.p95 = sorted[Math.ceil(count * .95) - 1];
  }
  return { bytes, ...results };
}

try {
  const rows = [];
  for (const bytes of [0, 131072, 4194304]) rows.push(await run(bytes));
  console.log(JSON.stringify({ source, node: process.version, os: process.platform, arch: process.arch, count, warmup, rows }));
} finally {
  await client.close();
}
