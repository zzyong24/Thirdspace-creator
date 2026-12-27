/** 安装包预检回归。按 README 在隔离目录用随包 Node 执行，网络只连本机。 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { readFile, realpath, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { codexAssembly, codexSpec, isolate, respond } from "../t1497/loopback.mts";

assert.equal(process.argv[2], "--isolated");
assert(process.env.CREATOROS_RUNTIME_ROOT);
for (const key of ["CREATOROS_DB_DIR", "DATABASE_URL", "PGHOST", "PGDATABASE"]) {
  assert(!process.env[key], "请使用独立内存库");
}
const rt = await realpath(process.env.CREATOROS_RUNTIME_ROOT);
const entryPath = join(rt, "frontend/runtime/execution-worker.cjs");
const workerHash = createHash("sha256").update(await readFile(entryPath)).digest("hex");
const answer = "48 除以 6 等于 8。";
let requests = 0;
const server = createServer((req, res) => {
  req.resume();
  req.on("end", () => {
    if (req.method !== "POST" || req.url !== "/v1/responses") return res.writeHead(404).end();
    requests++;
    res.writeHead(200, { "content-type": "text/event-stream" });
    respond(res, answer, () => {});
  });
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const address = server.address();
assert(address && typeof address !== "string");
const cleanup = await isolate(address.port);
try {
  const config = join(process.env.CODEX_HOME!, "config.toml");
  const valid = await readFile(config, "utf8");
  assert(valid.includes("http://127.0.0.1:" + address.port + "/v1"));
  // 只破坏新建临时配置的语法，不接触日用配置、真实账户或远端模型。
  await writeFile(config, valid + "\ninvalid_fixture = [\n");
  const { createDb, executionCalls, executionTasks, eq } = await import("../../../backend/src/index.ts");
  const { createAiRepository } = await import("../../../backend/src/modules/ai/ai.repository.ts");
  const { createChatProductionRuntime } = await import("../../../backend/src/modules/ai-runtime/chat-production-runtime.ts");
  const { createPersistentTaskService } = await import("../../../backend/src/modules/execution/persistent-task.service.ts");
  const { chatExecutionResponse } = await import("../../../frontend/src/server/chat-execution-stream.ts");
  const { db, client } = await createDb();
  const ctx = { userId: "fixture", accountId: "isolated", requestId: "t1509", source: "user" };
  let time = Date.now(), serial = 0;
  const now = () => new Date(time).toISOString();
  const errors: string[] = [];
  const makeHost = () => createChatProductionRuntime(db, {
    entryPath, now, workerId: "t1509-" + ++serial, modelConcurrency: 2,
    budget: { maxCalls: 48, maxTokens: 1e6, deadlineMs: 600000 },
    onError: (code: string) => errors.push(code),
    assertProject: async () => {}, resolveTools: async () => ({}),
    resolveModelCredential: async () => codexSpec,
  });
  let host = makeHost();
  const repo = createAiRepository(db, { ...ctx, now, nextId: (prefix: string) => prefix + ++serial });
  const service = createPersistentTaskService(db, { now });
  const submit = async () => {
    const c = await repo.createConversation({ title: "配置检查", projectId: null, scope: "global" });
    const m = await repo.createMessage(c.id, { role: "user", content: "48 除以 6 是多少？", attachments: [], modelMetadata: {} });
    const params = { conversationId: c.id, sourceMessageId: m.id };
    const task = await host.submit(ctx, params, async () => ({
      ...codexAssembly, capability: "copilot.assist", system: "本地测试",
      messages: [{ role: "user", content: m.content }], tools: [], maxSteps: 6, maxOutputTokens: 128,
    }));
    return { params, task };
  };
  const calls = (id: string) => db.select().from(executionCalls).where(eq(executionCalls.executionTaskId, id));
  try {
    const { params, task } = await submit();
    const id = task.executionTaskId;
    const signal = AbortSignal.timeout(120000);
    while (["queued", "running"].includes((await host.get(ctx, id)).status)) await delay(75, null, { signal });
    const code = "CODEX_SESSION_PRECHECK_REJECTED";
    const states = [];
    for (let i = 0; i < 3; i++) {
      if (i) {
        await host.stop();
        await writeFile(config, valid);
        time += 65_000;
        await service.recoverExpiredLeases({ includeSafeUnknownResults: true, kinds: ["ai_task"] });
        assert.equal(await service.claimTask({ taskId: id, workerId: "unattended" }), null);
        host = makeHost();
        const replay = await host.submit(ctx, params, async () => assert.fail("不应重新装配"));
        assert(replay.replayed && replay.executionTaskId === id);
      }
      const state = await host.get(ctx, id);
      // 对外的任务列表只有 blocked，原任务和 SSE 使用 waiting_user。
      const [taskState] = await db.select().from(executionTasks).where(eq(executionTasks.id, id));
      assert.equal(taskState.status, "waiting_user");
      assert.equal(taskState.attempt, 1);
      assert.equal(state.status, "blocked");
      assert.equal(state.errorCode, code);
      const ledger = await calls(id);
      assert.equal(ledger.length, 1);
      const [call] = ledger;
      assert.equal(call.kind, "external_agent");
      assert.equal(call.status, "rejected");
      assert.match(call.rejectionCode, /^CODEX_[A-Z_]+$/);
      assert(!call.providerResult?.sessionId && !call.providerResult?.providerTurnId);
      const response = chatExecutionResponse(host, ctx, { ...task, conversationId: params.conversationId }, signal);
      const text = await response.text();
      assert(text.includes("本地 Codex 会话预检查未通过") && text.includes("waiting_user"));
      assert(!text.includes("invalid_fixture") && !text.includes("config.toml"));
      assert.equal(requests, 0);
      states.push({ status: taskState.status, publicStatus: state.status, code, rejection: call.rejectionCode, ledger: ledger.length, requests });
    }
    await service.command(ctx, { taskIds: [id], command: "cancel", idempotencyKey: "cancel-fixture" });
    assert.equal((await host.get(ctx, id)).status, "cancelled");
    // 另开一条明确提交的任务，确认配置恢复后服务可用。
    const next = await submit();
    assert.notEqual(next.task.executionTaskId, id);
    const response = chatExecutionResponse(host, ctx, { ...next.task, conversationId: next.params.conversationId }, signal);
    const body = await response.text();
    assert(body.includes(answer));
    assert.equal((await host.get(ctx, next.task.executionTaskId)).status, "succeeded");
    assert.equal((await calls(next.task.executionTaskId)).length, 1);
    assert.equal(requests, 1);
    assert.equal(errors.length, 0);
    console.log("PREFLIGHT1511", JSON.stringify({ os: process.platform, workerHash, states, afterCancel: "cancelled", newTask: "succeeded", requests }));
  } finally {
    await host.stop();
    await client.close();
  }
} finally {
  server.closeAllConnections();
  server.close();
  await cleanup();
}
