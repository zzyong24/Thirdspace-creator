/** 在空的落盘 PGlite 目录依次启动三个宿主。只用本地服务和临时账号。
 * 以新版为入口，--seed-from=/absolute/old 还能覆盖旧程序入队、新程序接手。 */
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, basename, dirname } from "node:path";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const here = resolve(import.meta.dirname, "../../..");
const codex = process.argv.includes("--codex"),
  engine = codex ? "codex" : "pi";
const option = (key) =>
  process.argv
    .find((s) => s.startsWith("--" + key + "="))
    ?.slice(key.length + 3);
const stage = option("stage"),
  phases = ["seed", "resume", "reread"];

async function run() {
  const root = await mkdtemp(join(tmpdir(), "creatoros-1497-restart-"));
  try {
    const rows = [];
    for (const which of phases) {
      const base =
        which === "seed" && option("seed-from")
          ? resolve(option("seed-from"))
          : here;
      const entry = join(base, "docs/verification/t1497/restart.mts");
      const result = spawnSync(
        process.execPath,
        [
          "--import",
          "tsx",
          entry,
          "--stage=" + which,
          "--root=" + root,
          ...(codex ? ["--codex"] : []),
        ],
        { cwd: join(base, "frontend"), encoding: "utf8", timeout: 80000 },
      );
      if (result.status !== 0)
        throw (
          result.error ??
          Error(
            which +
              " " +
              result.stderr.slice(-1600) +
              " " +
              result.stdout.slice(-300),
          )
        );
      rows.push(JSON.parse(result.stdout.trim().split("\n").at(-1)));
    }
    console.log(
      JSON.stringify({ engine, upgrade: Boolean(option("seed-from")), rows }),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function test() {
  const root = option("root");
  assert(
    phases.includes(stage) &&
      root &&
      dirname(root) === resolve(tmpdir()) &&
      /^creatoros-1497-restart-[a-z0-9]{6}$/i.test(basename(root)),
  );
  const { createDb, eq, executionCalls, aiMessages } =
    await import("../../../backend/src/index.ts");
  const { createChatProductionRuntime } =
    await import("../../../backend/src/modules/ai-runtime/chat-production-runtime.ts");
  const { createChatTurnSubmissionService } =
    await import("../../../backend/src/modules/ai/chat-turn-submission.service.ts");
  const { createAiRepository } =
    await import("../../../backend/src/modules/ai/ai.repository.ts");
  const { chatExecutionResponse } =
    await import("../../../frontend/src/server/chat-execution-stream.ts");
  const { isolate, respond, codexAssembly, codexSpec } =
    await import("./loopback.mts");
  const state = join(root, "tasks.json"),
    ctx = {
      userId: "restart",
      accountId: "fixture",
      requestId: randomUUID(),
      source: "user",
    };
  const { db, client } = await createDb({ dataDir: join(root, "db") });
  const counts = [0, 0, 0, 0, 0, 0];
  const text = (n) => "测试编号 " + n + "，每组分到 8 条素材。";
  let busy = 0,
    maxBusy = 0,
    detached = 0,
    replayed = 0,
    streams = 0,
    successful = 0,
    cancelled = 0;
  const active = new Set();
  const arrived = Promise.withResolvers(),
    released = Promise.withResolvers();
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const b of req) raw += b;
    if (codex && req.url !== "/v1/responses") {
      res.writeHead(404);
      res.end();
      return;
    }
    const markers = [...new Set(raw.match(/CHECK-[0-5]-END/g))];
    assert.equal(markers.length, 1);
    const n = Number(markers[0].split("-")[1]);
    counts[n]++;
    active.add(n);
    maxBusy = Math.max(maxBusy, ++busy);
    res.once("close", () => {
      active.delete(n);
      busy--;
    });
    if (stage === "resume") {
      if (busy === 2) arrived.resolve();
      await released.promise;
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    if (codex) {
      respond(res, text(n), () => {});
      return;
    }
    const chunk = (delta, finish_reason) =>
      "data: " +
      JSON.stringify({
        id: "local-" + n,
        object: "chat.completion.chunk",
        created: 1,
        model: "fixture",
        choices: [{ index: 0, delta, finish_reason }],
        ...(finish_reason
          ? {
              usage: {
                prompt_tokens: 3,
                completion_tokens: 2,
                total_tokens: 5,
              },
            }
          : {}),
      }) +
      "\n\n";
    res.write(chunk({ content: text(n) }, null));
    setTimeout(() => res.end(chunk({}, "stop") + "data: [DONE]\n\n"), 550);
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const cleanup = codex ? await isolate(server.address().port) : null;
  const host = createChatProductionRuntime(db, {
    entryPath: join(here, "ai-worker/dist/execution-worker.cjs"),
    workerId: "restart-" + stage,
    budget: { maxCalls: 48, maxTokens: 1000000, deadlineMs: 600000 },
    modelConcurrency: 2,
    tools: {},
    assertProject: async () => {},
    resolveModelCredential: async () =>
      codex
        ? codexSpec
        : {
            apiFormat: "openai_chat",
            baseUrl: "http://127.0.0.1:" + server.address().port + "/v1",
            model: "fixture",
            token: "fixture",
          },
  });
  const repo = createAiRepository(db, {
    userId: ctx.userId,
    accountId: ctx.accountId,
    now: () => new Date().toISOString(),
    nextId: (p) => p + "-" + randomUUID(),
  });
  const fixture = async (n) => {
    const { id: conversationId } = await repo.createConversation({
      title: "test",
      projectId: null,
      scope: "global",
    });
    const content =
      "CHECK-" + n + "-END 把 48 条素材平均分给 6 组，每组分到几条？";
    const { id: sourceMessageId } = await repo.createMessage(conversationId, {
      role: "user",
      content,
      attachments: [],
      modelMetadata: {},
    });
    const assemble = async () => ({
      ...(codex ? codexAssembly : {}),
      capability: "copilot.assist",
      system: "本机隔离诊断",
      messages: [{ role: "user", content }],
      maxSteps: 6,
      maxOutputTokens: 128,
      tools: [],
    });
    const params = { conversationId, sourceMessageId };
    // 本阶段只入队，模拟已提交后退出。取消发生在任何 Worker 开始之前。
    const submitted = await createChatTurnSubmissionService(db, {
      assemble,
    }).submit(ctx, params);
    return { n, ...params, executionTaskId: submitted.executionTaskId };
  };
  const replay = async ({
    conversationId,
    sourceMessageId,
    executionTaskId,
  }) => {
    const result = await host.submit(
      ctx,
      { conversationId, sourceMessageId },
      async () => assert.fail("已有任务不应重新装配"),
    );
    assert(result.replayed && result.executionTaskId === executionTaskId);
    replayed++;
  };
  const collect = async (row) => {
    const stream = chatExecutionResponse(
      host,
      ctx,
      row,
      AbortSignal.timeout(20000),
    );
    const body = await stream.text();
    assert(
      !body.includes('"type":"error"') && body.includes("[DONE]"),
      body.slice(-190),
    );
    assert.equal(body.split(text(row.n)).length, 2);
    streams++;
  };
  const check = async (row, status) => {
    const task = await host.get(ctx, row.executionTaskId);
    assert.equal(task.status, status);
    const messages = await db
      .select()
      .from(aiMessages)
      .where(eq(aiMessages.conversationId, row.conversationId));
    const ledger = await db
      .select()
      .from(executionCalls)
      .where(eq(executionCalls.executionTaskId, row.executionTaskId));
    const ok = status === "succeeded";
    assert.equal(ledger.length, ok ? 1 : 0);
    assert.equal(messages.length, ok ? 2 : 1);
    assert.equal(
      messages.filter((m) => m.id === row.sourceMessageId && m.role === "user")
        .length,
      1,
    );
    if (ok) {
      assert.equal(ledger[0].status, "settled");
      assert.equal(
        messages.filter(
          (m) => m.role === "assistant" && m.content === text(row.n),
        ).length,
        1,
      );
      successful++;
    }
    if (status === "cancelled") cancelled++;
  };
  let stopped = false;
  try {
    if (stage === "seed") {
      const rows = [await fixture(0)];
      host.start();
      await collect(rows[0]);
      await check(rows[0], "succeeded");
      await host.stop();
      stopped = true;
      for (let n = 1; n <= 5; n++) rows.push(await fixture(n));
      await host.command(ctx, rows[1].executionTaskId, "cancel");
      await check(rows[1], "cancelled");
      for (const row of rows.slice(2)) await check(row, "queued");
      assert.deepEqual(counts, [1, 0, 0, 0, 0, 0]);
      await writeFile(state, JSON.stringify(rows));
    } else {
      const rows = JSON.parse(await readFile(state, "utf8"));
      const runnable = rows.filter((row) => row.n !== 1);
      if (stage === "resume") {
        for (const row of rows.slice(2)) await check(row, "queued");
        host.start();
        const deadline = AbortSignal.timeout(18000);
        await Promise.race([
          arrived.promise,
          new Promise((_, fail) =>
            deadline.addEventListener("abort", () => fail(Error("双槽未就绪"))),
          ),
        ]);
        assert.equal(active.size, 2);
        // 两个槽均忙时关闭两条观察连接。对每个未完成任务各重放四次相同提交，再从原事件接回。
        for (const n of active) {
          const reader = chatExecutionResponse(
            host,
            ctx,
            rows[n],
            AbortSignal.timeout(5000),
          ).body.getReader();
          assert(!(await reader.read()).done);
          assert(!(await reader.read()).done);
          await reader.cancel();
          detached++;
        }
        for (const row of rows.slice(2))
          for (let i = 0; i < 4; i++) await replay(row);
        assert.equal(
          counts.reduce((a, b) => a + b, 0),
          2,
        );
        released.resolve();
      }
      for (const row of runnable) await replay(row);
      await Promise.all(runnable.map(collect));
      for (const row of runnable) await check(row, "succeeded");
      await check(rows[1], "cancelled");
      assert.deepEqual(
        counts,
        stage === "resume" ? [0, 0, 1, 1, 1, 1] : [0, 0, 0, 0, 0, 0],
      );
      if (stage === "resume") assert.equal(maxBusy, 2);
    }
  } finally {
    released.resolve();
    if (!stopped) await host.stop();
    server.closeAllConnections();
    server.close();
    await client.close();
    await cleanup?.();
  }
  // 关闭后核实没有迟到的请求。
  assert.deepEqual(
    counts,
    {
      seed: [1, 0, 0, 0, 0, 0],
      resume: [0, 0, 1, 1, 1, 1],
      reread: [0, 0, 0, 0, 0, 0],
    }[stage],
  );
  console.log(
    JSON.stringify({
      stage,
      counts,
      maxBusy,
      streams,
      detached,
      replayed,
      successful,
      cancelled,
    }),
  );
}
if (stage) await test();
else await run();
