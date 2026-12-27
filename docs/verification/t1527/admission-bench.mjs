// 在 backend 目录运行 node --import tsx ../docs/verification/t1527/admission-bench.mjs
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { aiMessages, aiTasks, createDb, eq } from "../../../backend/src/index.ts";
import { createChatFixtureService } from "../../../backend/src/modules/execution/chat-submission.fixture.ts";
import { createChatTurnSubmissionService } from "../../../backend/src/modules/ai/chat-turn-submission.service.ts";
import { freezeSelectedModelRoutes } from "../../../backend/src/modules/ai-runtime/capability-model-routing.ts";
import { createPersistentTaskService } from "../../../backend/src/modules/execution/persistent-task.service.ts";
import { createExecutionLeaseService } from "../../../backend/src/modules/execution/execution-lease.service.ts";

const sourceFile = new URL("../../../backend/src/modules/scheduling/private-collector-admission.service.ts", import.meta.url);
const source = createHash("sha256").update(readFileSync(sourceFile, "utf8").replaceAll("\r\n", "\n")).digest("hex");
const warmup = 5, count = 31, batch = 5;
let seq = 0;
const nextId = prefix => prefix + "-" + String(++seq).padStart(5, "0");
const now = () => "2026-12-28T00:00:00.000Z";
const { db, client } = await createDb();
const ai = createChatFixtureService({ db, now, nextId });
const tasks = createPersistentTaskService(db, { now });
const leases = createExecutionLeaseService(db, { now });

// 用真实聊天提交器与领取服务生成关联任务。历史消息仅用于产生不同长度的冻结 ID，计时从准入开始。
async function prepare(engine, history) {
  const ctx = { userId: nextId("user"), accountId: nextId("account"), requestId: "probe", source: "user" };
  const conversation = await ai.createConversation(ctx, { title: "测试", projectId: null, scope: "global" });
  if (history) {
    await db.insert(aiMessages).values(Array.from({ length: history }, (_, i) => ({
      id: nextId("history"), conversationId: conversation.id, role: i % 2 ? "assistant" : "user",
      content: "历史消息", createdAt: new Date(Date.parse(now()) - history + i).toISOString(),
    })));
  }
  const message = await ai.createMessage(ctx, conversation.id, { content: "你好" });
  const route = engine === "pi" ? null : await freezeSelectedModelRoutes({
    choices: { text: "codex", vision: "codex", image: "self", video: "self", audio: "local", embed: "self" },
    revision: 1, main: { mode: "text", capability: "copilot.assist" },
    read: async entry => entry.routeKey === "text:copilot.assist"
      ? { status: "ready", identity: { protocolKind: "codex-app-server", runtimeVersion: "0.159.3", requestedModel: "fixture" } }
      : { status: "unavailable", reasonCode: "MODEL_NOT_CONFIGURED" },
  });
  const submission = await createChatTurnSubmissionService(db, {
    nextId, now,
    assemble: async () => ({
      capability: "copilot.assist", system: "诊断", messages: [{ role: "user", content: "你好" }], tools: [],
      maxSteps: 4, maxOutputTokens: 64, executionEngine: engine,
      ...(route ? { executionRoute: route, chatModelMode: "text" } : {}),
    }),
  }).submit(ctx, { conversationId: conversation.id, sourceMessageId: message.id, executionEngine: engine });
  const executionTaskId = submission.executionTaskId;
  const { lease } = await tasks.claimTask({ taskId: executionTaskId, workerId: "worker" });
  const [row] = await db.select().from(aiTasks).where(eq(aiTasks.executionTaskId, executionTaskId));
  assert.equal(row.inputData.historyMessageIds.length, history + 1);
  const routes = Object.keys(row.runtimeData.executionRoute.routes ?? {}).length;
  assert.equal(routes > 0, engine === "codex");
  return { engine, history, routes, ref: { executionTaskId, attempt: lease.attempt, fenceToken: lease.fenceToken } };
}

// 独立一轮探针只记录 SQL 次数和结果行 JSON 字节。PGlite 返回数组，未计字段描述、协议或数据库内部开销。
async function observe(ref) {
  let sqlCount = 0, allRowBytes = 0, locks = 0;
  const admissionBytes = [];
  const original = client.transaction;
  client.transaction = callback => original.call(client, async tx => {
    const query = tx.query.bind(tx);
    tx.query = async (...args) => {
      const result = await query(...args);
      sqlCount++;
      const bytes = Buffer.byteLength(JSON.stringify(result.rows));
      allRowBytes += bytes;
      if (/from "execution_tasks".*for update/is.test(args[0])) locks++;
      if (/from "ai_tasks"/i.test(args[0]) && result.fields.some(field => field.name === "membership_version")) {
        assert.equal(result.rows.length, 1);
        admissionBytes.push(bytes);
      }
      return result;
    };
    return callback(tx);
  });
  try { await leases.validate(ref, "admission"); }
  finally { client.transaction = original; }
  assert.equal(locks, 1);
  assert.equal(admissionBytes.length, 2);
  return { sqlCount, allRowBytes, admissionBytes, locks };
}

async function run(engine, history) {
  const { ref, routes } = await prepare(engine, history);
  const ms = [];
  for (let i = 0; i < warmup + count; i++) {
    const start = performance.now();
    for (let j = 0; j < batch; j++) await leases.validate(ref, "admission");
    if (i >= warmup) ms.push(+((performance.now() - start) / batch).toFixed(4));
  }
  const sorted = [...ms].sort((a, b) => a - b);
  const row = await observe(ref);
  await assert.rejects(leases.validate({ ...ref, fenceToken: "stale" }, "admission"), /执行凭证已失效/);
  return { engine, history, routes, ...row, ms, p50: sorted[Math.floor(count / 2)], p95: sorted[Math.ceil(count * .95) - 1] };
}

try {
  const rows = [await run("pi", 0), await run("codex", 0), await run("codex", 500)];
  console.log(JSON.stringify({ source, node: process.version, os: process.platform, arch: process.arch, warmup, count, batch, rows }));
} finally {
  await client.close();
}
