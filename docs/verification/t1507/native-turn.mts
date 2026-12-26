/** 可选真实线路。仅运行公开算术题，不给工具、素材、真实业务库或文件。登录和要求的官方地址须事先通过同机检查。 */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { codexAssembly, codexSpec } from "../t1497/loopback.mts";

const root = resolve(process.argv[2] || "..");
const engine = "codex";
assert.equal(process.argv[3], "--live-default");
const count = Number(process.argv[4] || 5);
assert(Number.isInteger(count) && count > 0 && count <= 6);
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
const route = await backend("execution/execution-chat-route.service");
const { db, client } = await createDb();
const ctx = {
  userId: "fixture",
  accountId: "timing-only",
  requestId: "t1507",
  source: "user",
};
const now = () => performance.now();
const round = (v: number) => +v.toFixed(3);
const question =
  process.argv[5] === "--second-set"
    ? "把54条素材平均分给6组"
    : "把63条素材平均分给7组";
const message =
  question +
  "，每组分到几条？请严格按格式「每组分到N条素材。」作答，N换成阿拉伯数字，不要引号、空格、解释或其他内容。";
const answer = "每组分到9条素材。";
let seq = 0,
  rec,
  host;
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
const errors: string[] = [];
let model = "";
try {
  const { createControlledCodexSession } = await loadModule(
    "ai-worker/src/execution/codex-app-server.ts",
  );
  const tmp = await mkdtemp(join(tmpdir(), "creatoros-1507-live-"));
  try {
    const check = await createControlledCodexSession(
      tmp,
      AbortSignal.timeout(120000),
      undefined,
      false,
      true,
    );
    try {
      const { config } = await check.rpc.request("config/read", {
        includeLayers: false,
        cwd: tmp,
      });
      assert(
        check.defaultModelEndpoint &&
          check.loginStatus === "authenticated" &&
          (!config.model_provider || config.model_provider === "openai"),
      );
      const catalog = await check.rpc.request("model/list", {
        includeHidden: false,
      });
      const defaults = catalog.data.filter(
        (m: { isDefault?: boolean }) => m.isDefault === true,
      );
      assert.equal(defaults.length, 1);
      assert.equal(typeof defaults[0].id, "string");
      assert(/^gpt-[a-z0-9.-]+$/.test(defaults[0].id));
      model = defaults[0].id;
    } finally {
      await check.rpc.close();
    }
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
  const assembly = structuredClone(codexAssembly);
  assembly.executionRoute.routes[
    "text:copilot.assist"
  ].identity.requestedModel = model;
  const selectedSpec = { ...codexSpec, requestedModel: model };
  host = createChatProductionRuntime(watched, {
    entryPath: resolve(root, "ai-worker/dist/execution-worker.cjs"),
    workerId: "t1507",
    budget: { maxCalls: 48, maxTokens: 1e6, deadlineMs: 600000 },
    modelConcurrency: 2,
    onError: (code: string) => errors.push(code),
    assertProject: async () => {},
    resolveTools: async () => ({}),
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
      return selectedSpec;
    },
  });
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
      ...assembly,
      capability: "copilot.assist",
      system: "请直接回答用户的算术题，不调用任何工具。",
      messages: [{ role: "user", content: message }],
      maxSteps: 6,
      maxOutputTokens: 128,
      tools: [],
    });
    rec = { selects: 0, auth: 0, tx: 0 };
    const cpu = process.cpuUsage(),
      start = now();
    const submitted = await host.submit(ctx, params, assemble);
    const saved = now();
    rec.id = submitted.executionTaskId;
    const res = chatExecutionResponse(
      host,
      ctx,
      { ...submitted, conversationId: conversation.id },
      AbortSignal.timeout(180000),
    );
    const decoder = new TextDecoder();
    let content = "",
      first = 0;
    for await (const bytes of res.body) {
      content += decoder.decode(bytes, { stream: true });
      if (!first && content.includes(answer)) first = now();
    }
    const end = now(),
      elapsed = process.cpuUsage(cpu);
    const actual = await host.get(ctx, rec.id);
    if (actual.status !== "succeeded") {
      const code = /^[A-Z_]{3,70}$/.test(actual.errorCode)
        ? actual.errorCode
        : "UNAVAILABLE";
      rows.push({ elapsed: round(end - start), ok: false, code });
      break;
    }
    assert.ok(rec.claim);
    const replay = await host.submit(ctx, params, assemble);
    assert.ok(replay.replayed && replay.executionTaskId === rec.id);
    const messages = await db
      .select()
      .from(aiMessages)
      .where(eq(aiMessages.conversationId, conversation.id));
    assert.equal(messages.length, 2);
    const valid =
      first > 0 &&
      messages.filter(
        (m) => m.role === "assistant" && m.content.trim() === answer,
      ).length === 1;
    const ledger = await db
      .select()
      .from(executionCalls)
      .where(eq(executionCalls.executionTaskId, rec.id));
    assert.equal(ledger.length, 1);
    rows.push({
      submit: round(saved - start),
      claim: round(rec.claim - saved),
      first: valid ? round(first - start) : null,
      ok: valid,
      done: round(end - start),
      lookup: round(rec.auth),
      selects: rec.selects,
      transactions: rec.tx,
      ledger: ledger.length,
      hostCpu: round((elapsed.system + elapsed.user) / 1000),
      hostRssMiB: round(process.memoryUsage().rss / 2 ** 20),
    });
    rec = null;
  }
  console.log(
    JSON.stringify({
      os: process.platform,
      arch: process.arch,
      node: process.version,
      engine,
      model,
      batch: process.argv[5] === "--second-set" ? 2 : 1,
      errors: errors.length,
      rows,
    }),
  );
} catch (error) {
  console.log(
    JSON.stringify({
      os: process.platform,
      rows,
      fail: true,
      code: /^[A-Z_]{3,70}$/.test(error?.code) ? error.code : "TEST_FAILED",
    }),
  );
  process.exitCode = 1;
} finally {
  await host?.stop();
  await client.close();
}
