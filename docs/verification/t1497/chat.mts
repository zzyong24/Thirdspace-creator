import {
  createDb,
  executionCalls,
  aiMessages,
  eq,
} from "../../../backend/src/index.ts";
import { createAiRepository } from "../../../backend/src/modules/ai/ai.repository.ts";
import { createChatProductionRuntime } from "../../../backend/src/modules/ai-runtime/chat-production-runtime.ts";
import { chatExecutionResponse } from "../../../frontend/src/server/chat-execution-stream.ts";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
import { isolate, respond, codexAssembly, codexSpec } from "./loopback.mts";
const codex = process.argv.includes("--codex");
const soak = process.argv.includes("--soak");
const steady = soak || process.argv.includes("--steady");
const period = soak ? 4000 : 3400;
let origin, initialCpu;
const snapshots = [];
function captureMemory(stage) {
  const memory = process.memoryUsage();
  const { maxRSS, fsRead, fsWrite } = process.resourceUsage();
  const cpu = process.cpuUsage(initialCpu);
  snapshots.push({
    stage,
    elapsed: r(now() - origin),
    rssMiB: r(memory.rss / 2 ** 20),
    heapMiB: r(memory.heapUsed / 2 ** 20),
    externalMiB: r(memory.external / 2 ** 20),
    maxMiB: r(maxRSS / 1024),
    userMs: r(cpu.user / 1000),
    systemMs: r(cpu.system / 1000),
    fsRead,
    fsWrite,
    timers: process.getActiveResourcesInfo().filter((s) => s === "Timeout")
      .length,
  });
}
const { db, client } = await createDb(),
  ctx = {
    userId: "fixture",
    accountId: "timing-only",
    requestId: "timing",
    source: "user",
  };
const now = () => performance.now(),
  r = (x) => +x.toFixed(2),
  // 隔离安装回归传入真实包根目录，原先两版对照仍使用各自的本地构建。
  runtime = process.argv.find((item) => item.startsWith("--runtime="))?.slice(10),
  entryPath = runtime
    ? resolve(runtime, "frontend/runtime/execution-worker.cjs")
    : resolve(import.meta.dirname, "../../../ai-worker/dist/execution-worker.cjs");
// 从安装目录首次启动还包含操作系统对原生程序的校验。这里只延长隔离实验的观察窗口。
const observeMs = runtime ? 120_000 : 9000;
let seq = 0;
const repo = createAiRepository(db, {
  userId: ctx.userId,
  accountId: ctx.accountId,
  now: () => new Date().toISOString(),
  nextId: (p) => p + "-" + ++seq,
});
const out = {
    ts: new Date().toISOString(),
    engine: codex ? "codex" : "pi",
    node: process.version,
    rows: [],
    columns: [
      "offset",
      "submitMs",
      "claimMs",
      "toProviderMs",
      "bodyDeliveryMs",
      "firstTextMs",
      "untilStopMs",
      "doneMs",
      "requests",
      "ledger",
      "messages",
      "transactions",
      "parentCpuMs",
      "parentRssMiB",
    ],
  },
  within = async (p, ms = observeMs + 500) => {
    let tid;
    try {
      return await Promise.race([
        p,
        new Promise((_, rej) => {
          tid = setTimeout(() => rej(Error("deadline")), ms);
        }),
      ]);
    } finally {
      clearTimeout(tid);
    }
  };
let rec, host;
const text = "48 除以 6 等于 8，每组分到 8 条素材。",
  encode = (data) =>
    "data: " +
    JSON.stringify({
      id: "fixture",
      object: "chat.completion.chunk",
      created: 1,
      model: "fixture",
      ...data,
    }) +
    "\n\n";
const server = createServer((req, res) => {
  req.resume();
  req.on("end", () => {
    if (codex && req.url !== "/v1/responses") {
      res.writeHead(404);
      res.end();
      return;
    }
    const v = rec;
    v.requests++;
    v.firstWrite = now();
    res.writeHead(200, { "content-type": "text/event-stream" });
    if (codex)
      return respond(res, text, () => {
        v.finishedWrite = now();
      });
    res.write(
      encode({
        choices: [{ index: 0, delta: { content: text }, finish_reason: null }],
      }),
    );
    setTimeout(() => {
      v.finishedWrite = now();
      res.end(
        encode({
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 },
        }) + "data: [DONE]\n\n",
      );
    }, 550);
  });
});
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const cleanup = codex ? await isolate(server.address().port) : null;
const seen = new Proxy(db, {
  get(target, prop) {
    if (prop === "transaction")
      return async (...args) => {
        const result = await target.transaction(...args);
        if (rec) {
          rec.transactions++;

          if (
            result?.task?.id === rec.id &&
            result?.lease?.attempt === 1 &&
            !rec.picked
          )
            rec.picked = now();
        }
        return result;
      };
    return Reflect.get(target, prop, target);
  },
});
try {
  // 首次启动与同一调度器连续发送分列。每条用独立会话，固定本地服务和两槽并发。
  const offsets = [
    0, 80, 250, 540, 900, 1250, 1740, 50, 530, 1050, 1400, 1950, 70, 280, 730,
  ];
  const schedule = soak
    ? [-1, ...Array(180).fill(0)]
    : [-1, ...offsets, ...offsets];
  for (const [i, offset] of schedule
    .slice(0, process.argv.includes("--probe") ? 1 : schedule.length)
    .entries()) {
    if (steady && i > 0) {
      // 发送间隔取同一时钟上的绝对时点，避免把新版提前结束观察当成额外内存。
      await delay(Math.max(0, origin + (i - 1) * period - now()));
      assert(now() - origin - (i - 1) * period < 100, "发起时点未对齐");
    } else if (offset >= 0) await delay(offset);
    const conversation = await repo.createConversation({
      title: "local-fixture",
      projectId: null,
      scope: "global",
    });
    const source = await repo.createMessage(conversation.id, {
      role: "user",
      content: "把 48 条素材平均分给 6 组，每组分到几条？",
      attachments: [],
      modelMetadata: {},
    });
    rec = {
      transactions: 0,
      requests: 0,
      firstWrite: 0,
      finishedWrite: 0,
      picked: 0,
    };
    host ??= createChatProductionRuntime(seen, {
      entryPath,
      workerId: "timing-" + i,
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
    const cpu = process.cpuUsage();
    const t0 = now(),
      params = {
        conversationId: conversation.id,
        sourceMessageId: source.id,
      };
    const assemble = async () => ({
      ...(codex ? codexAssembly : {}),
      capability: "copilot.assist",
      system: "本机隔离诊断",
      messages: [
        { role: "user", content: "把 48 条素材平均分给 6 组，每组分到几条？" },
      ],
      maxSteps: 6,
      maxOutputTokens: 128,
      tools: [],
    });
    const submitted = await host.submit(ctx, params, assemble);
    const ts = now();
    rec.id = submitted.executionTaskId;
    const consume = async () => {
      const signal = AbortSignal.timeout(observeMs),
        res = chatExecutionResponse(
          host,
          ctx,
          { ...submitted, conversationId: conversation.id },
          signal,
        );
      const decoder = new TextDecoder();
      let content = "",
        first = 0;
      for await (const bytes of res.body) {
        const frame = decoder.decode(bytes);
        if (!first && frame.includes('"type":"text-delta"')) first = now();
        content += frame;
      }
      const end = now(),
        actual = await host.get(ctx, rec.id);
      if (actual.status !== "succeeded")
        throw Error("state " + actual.status + " " + actual.errorCode);
      assert.equal(rec.requests, 1);
      assert.ok(first && rec.picked && rec.firstWrite && rec.finishedWrite);
      assert.equal(content.split(text).length, 2);
      const replay = await host.submit(ctx, params, assemble);
      assert(replay.replayed && replay.executionTaskId === rec.id);
      const saved = await db
        .select()
        .from(aiMessages)
        .where(eq(aiMessages.conversationId, conversation.id));
      assert.equal(saved.length, 2);
      assert.equal(
        saved.filter((x) => x.role === "assistant" && x.content === text)
          .length,
        1,
      );
      const ledger = await db
        .select()
        .from(executionCalls)
        .where(eq(executionCalls.executionTaskId, rec.id));
      assert.equal(ledger.length, 1);
      assert.equal(rec.requests, 1);
      out.rows.push([
        steady && i > 0 ? r(t0 - origin) : offset,
        r(ts - t0),
        r(rec.picked - ts),
        r(rec.firstWrite - rec.picked),
        r(first - rec.firstWrite),
        r(first - t0),
        r(rec.finishedWrite - first),
        r(end - t0),
        rec.requests,
        ledger.length,
        saved.length,
        rec.transactions,
        r((process.cpuUsage(cpu).system + process.cpuUsage(cpu).user) / 1e3),
        r(process.memoryUsage().rss / 2 ** 20),
      ]);
    };
    await within(consume());
    rec = null;
    if (steady) {
      if (!i) {
        assert.equal(typeof global.gc, "function");
        global.gc();
        origin = now();
        initialCpu = process.cpuUsage();
        captureMemory("start");
      } else {
        await delay(Math.max(0, origin + i * period - now() - 50));
        captureMemory(i);
      }
    }
  }
  if (steady) {
    global.gc();
    captureMemory("final");
    Object.assign(out, { period, snapshots });
    out.columns[0] = "submittedAtMs";
  }
  console.log(JSON.stringify(out));
} catch (e) {
  console.error(
    "failed",
    e.message.slice(0, 194),
    e.stack.split("\n").slice(1, 4),
    out.rows.length,
  );
  process.exitCode = 1;
} finally {
  await host?.stop();
  server.closeAllConnections();
  server.close();
  await client.close();
  await cleanup?.();
}
