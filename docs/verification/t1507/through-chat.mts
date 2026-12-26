/** 从目标仓库 frontend 下用 node --import tsx 运行。只提交到内存库、只连接本机假上游。 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
const root = resolve(process.argv[2] || "..");
const engine = process.argv[3];
assert(["pi", "codex"].includes(engine));
const count = Number(process.argv[4] || 5);
assert(Number.isInteger(count) && count > 0 && count <= 64);
// 仅供独立长序列诊断，不与首段耗时实验混算。只对测试宿主的堆做回收。
const retained = process.argv[5] === "--retained" ? ([] as object[]) : null;
const phases = process.argv[5] === "--phases" ? ([] as object[]) : null;
function sample(phase:string) {
  if(!phases)return;
  const {rss,heapUsed,external,arrayBuffers}=process.memoryUsage();
  phases.push({phase,rss,heapUsed,external,arrayBuffers,maxRSSKiB:process.resourceUsage().maxRSS});
}
if (retained) {
  assert.equal(
    typeof globalThis.gc,
    "function",
    "内存复核需显式使用 --expose-gc",
  );
  assert.equal(count, 45);
} else if (phases) {
  assert.equal(count, 1);
} else {
  assert.equal(process.argv[5], undefined);
}
sample("loader");
const { codexAssembly, codexSpec, isolate, respond } = await import("../t1497/loopback.mts");
sample("fixture");
const loadModule = (file: string) =>
  import(pathToFileURL(resolve(root, file)).href);
const backend = (file: string) =>
  loadModule("backend/src/modules/" + file + ".ts");
const { createDb, eq, executionCalls, aiMessages } = await loadModule(
  "backend/src/index.ts",
);
const { createAiRepository } = await backend("ai/ai.repository");
const { createAiService } = await backend("ai/ai.service");
const { createChatProductionRuntime } = await backend(
  "ai-runtime/chat-production-runtime",
);
const { chatExecutionResponse } = await loadModule(
  "frontend/src/server/chat-execution-stream.ts",
);
const { prepareChatToolDefinitions } = await backend(
  "ai-runtime/chat-tool-definitions",
);
const { buildChatTools } = await backend("ai-runtime/chat-tools");
const route = await backend("execution/execution-chat-route.service");
sample("modules");
const { db, client } = await createDb();
sample("database");
const ctx = {
  userId: "fixture",
  accountId: "timing-only",
  requestId: "t1507",
  source: "user",
};
const now = () => performance.now();
const round = (v: number) => +v.toFixed(3);
const message = "把 48 条素材平均分给 6 组，每组分到几条？";
const answer = "48 除以 6 等于 8，每组分到 8 条素材。";
let seq = 0,
  rec,
  host,
  cleanup;
const clients = {
  now: () => new Date().toISOString(),
  nextId: (p: string) => p + "-" + ++seq,
};
const repo = createAiRepository(db, {
  ...clients,
  userId: ctx.userId,
  accountId: ctx.accountId,
});
const rows = [];
const server = createServer(async (req, res) => {
  req.resume();
  await new Promise((ok) => req.once("end", ok));
  if (
    req.url !== (engine === "codex" ? "/v1/responses" : "/v1/chat/completions")
  ) {
    res.writeHead(404).end();
    return;
  }
  const row = rec;
  row.requests++;
  res.writeHead(200, { "content-type": "text/event-stream" });
  row.wrote = now();
  if (engine === "codex")
    return respond(res, answer, () => {
      row.finished = now();
    });
  const emit = (delta, finish_reason, usage?) =>
    "data: " +
    JSON.stringify({
      id: "fixture",
      object: "chat.completion.chunk",
      created: 1,
      model: "fixture",
      choices: [{ index: 0, delta, finish_reason }],
      usage,
    }) +
    "\n\n";
  res.write(emit({ content: answer }, null));
  setTimeout(() => {
    row.finished = now();
    res.end(
      emit({}, "stop", {
        prompt_tokens: 2,
        completion_tokens: 3,
        total_tokens: 5,
      }) + "data: [DONE]\n\n",
    );
  }, 550);
});
const watched = new Proxy(db, {
  get(target, prop) {
    if (prop === "transaction")
      return async (...args) => {
        const result = await target.transaction(...args);
        if (rec) {
          rec.tx++;
          if (
            result?.task?.id === rec.id &&
            result?.lease?.attempt === 1 &&
            !rec.claim
          )
            rec.claim = now();
        }
        return result;
      };
    return Reflect.get(target, prop, target);
  },
});
const credentialDb = new Proxy(db, {
  get(target, prop) {
    if (prop === "select")
      return (...args) => {
        rec.selects++;
        return target.select(...args);
      };
    return Reflect.get(target, prop, target);
  },
});
const ai = createAiService({ db: credentialDb, ...clients });
const definitions = async () =>
  (
    await prepareChatToolDefinitions(buildChatTools(["material.gather"], {}), {
      workerResearch: true,
    })
  ).definitions;
const errors: string[] = [];
try {
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  if (engine === "codex") cleanup = await isolate(server.address().port);
  host = createChatProductionRuntime(watched, {
    entryPath: resolve(root, "ai-worker/dist/execution-worker.cjs"),
    workerId: "t1507",
    budget: { maxCalls: 48, maxTokens: 1e6, deadlineMs: 600000 },
    modelConcurrency: 2,
    onError: (code: string) => errors.push(code),
    assertProject: async () => {},
    resolveTools: async () => {
      const [tool] = await definitions();
      assert.equal(tool.execution, "worker.research");
      return {
        [tool.name]: {
          ...tool,
          approve: () => {
            throw Error("本次不调用工具");
          },
        },
      };
    },
    resolveModelCredential: async (c, _capability, owner) => {
      const start = now();
      let saved;
      if (route.readFrozenChatExecutionRuntime) {
        saved = await route.readFrozenChatExecutionRuntime(
          credentialDb,
          c,
          owner,
        );
      } else {
        const engine = await route.readFrozenChatExecutionEngine(
          credentialDb,
          c,
          owner,
        );
        assert.equal(
          (await ai.getTask(c, owner.aiTaskId)).executionTaskId,
          owner.executionTaskId,
        );
        saved = {
          engine,
          runtime: await ai.getTaskRuntimeData(c, owner.aiTaskId),
        };
      }
      assert.equal(saved.engine, engine);
      assert.ok(saved.runtime.executionRoute);
      rec.auth += now() - start;
      return engine === "codex"
        ? codexSpec
        : {
            apiFormat: "openai_chat",
            baseUrl: "http://127.0.0.1:" + server.address().port + "/v1",
            model: "fixture",
            token: "fixture",
          };
    },
  });
  sample("host");
  for (let i = 0; i < count; i++) {
    const conversation = await repo.createConversation({
      title: "local-fixture",
      projectId: null,
      scope: "global",
    });
    const source = await repo.createMessage(conversation.id, {
      role: "user",
      content: message,
      attachments: [],
      modelMetadata: {},
    });
    const params = {
      conversationId: conversation.id,
      sourceMessageId: source.id,
    };
    const assemble = async () => ({
      ...(engine === "codex" ? codexAssembly : {}),
      capability: "copilot.assist",
      system: "本机隔离诊断",
      messages: [{ role: "user", content: message }],
      maxSteps: 6,
      maxOutputTokens: 128,
      tools: await definitions(),
    });
    rec = { requests: 0, selects: 0, auth: 0, tx: 0 };
    sample("input");
    const cpu = process.cpuUsage(),
      start = now();
    const submitted = await host.submit(ctx, params, assemble);
    const saved = now();
    sample("submitted");
    rec.id = submitted.executionTaskId;
    const res = chatExecutionResponse(
      host,
      ctx,
      { ...submitted, conversationId: conversation.id },
      AbortSignal.timeout(30000),
    );
    const decoder = new TextDecoder();
    let content = "",
      first = 0;
    for await (const bytes of res.body) {
      content += decoder.decode(bytes, { stream: true });
      if (!first && content.includes(answer)) {
        first = now();
        sample("reply");
      }
    }
    const end = now(),
      elapsed = process.cpuUsage(cpu);
    sample("done");
    const actual = await host.get(ctx, rec.id);
    assert.equal(actual.status, "succeeded", String(actual.errorCode));
    assert.equal(rec.requests, 1);
    assert.ok(first && rec.claim && rec.wrote && rec.finished);
    assert.equal(content.split(answer).length, 2);
    const replay = await host.submit(ctx, params, assemble);
    assert.ok(replay.replayed && replay.executionTaskId === rec.id);
    const messages = await db
      .select()
      .from(aiMessages)
      .where(eq(aiMessages.conversationId, conversation.id));
    assert.equal(messages.length, 2);
    assert.equal(
      messages.filter((m) => m.role === "assistant" && m.content === answer)
        .length,
      1,
    );
    const ledger = await db
      .select()
      .from(executionCalls)
      .where(eq(executionCalls.executionTaskId, rec.id));
    assert.equal(ledger.length, 1);
    assert.equal(rec.requests, 1);
    rows.push(
      [
        saved - start,
        rec.claim - saved,
        rec.wrote - start,
        rec.finished - rec.wrote,
        first - rec.wrote,
        first - start,
        end - start,
        rec.auth,
        rec.selects,
        rec.tx,
        rec.requests,
        ledger.length,
        (elapsed.system + elapsed.user) / 1000,
        process.memoryUsage().rss / 2 ** 20,
      ].map(round),
    );
    rec = null;
    sample("replay");
    if (retained && (i + 1) % 10 === 5) {
      await new Promise<void>((ok) => setImmediate(ok));
      globalThis.gc!();
      const { rss, heapUsed, external, arrayBuffers } = process.memoryUsage();
      retained.push({
        turn: i + 1,
        rss,
        heapUsed,
        external,
        arrayBuffers,
        maxRSSKiB: process.resourceUsage().maxRSS,
      });
    }
  }
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      os: process.platform,
      arch: process.arch,
      node: process.version,
      engine,
      ...(retained ? { retained } : {}),
      ...(phases ? { phases } : {}),
      columns: [
        "submit",
        "claim",
        "toUpstream",
        "untilStop",
        "fromUpstream",
        "first",
        "done",
        "lookup",
        "selects",
        "transactions",
        "requests",
        "ledger",
        "hostCpu",
        "hostRssMiB",
      ],
      rows,
    }),
  );
} catch (error) {
  console.error("失败轮次", rows.length, errors, String(error).slice(0, 170));
  throw error;
} finally {
  await host?.stop();
  server.closeAllConnections();
  server.close();
  await client.close();
  await cleanup?.();
}
