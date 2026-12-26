/** 自愿联网诊断。仅一轮新算术题，禁止重放，只输出枚举、计数与时间。 */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
const load = (name: string) =>
  import(
    pathToFileURL(
      resolve(process.argv[2], "ai-worker/src/execution/" + name + ".ts"),
    ).href
  );
assert.equal(process.argv[3], "--live-default");
const { createControlledCodexSession, CodexRpcSession } =
  await load("codex-app-server");
const { runCodexNativeTurn } = await load("codex-native-turn");
const cwd = await mkdtemp(join(tmpdir(), "creatoros-1507-observe-"));
const signal = AbortSignal.timeout(150000);
const start = performance.now();
const ms = () => Math.round(performance.now() - start);
const report: any = {
  os: process.platform,
  retries: 0,
  deltas: 0,
  errors: [],
  events: [],
  rpc: [],
};
const known = (x: unknown, names: string[]) =>
  names.includes(String(x)) ? x : "other";
// 仅记录独立探针进程的阶段耗时。没有入参、响应、对话正文或账号标识。
const proto = CodexRpcSession.prototype,
  original = proto.request;
proto.request = async function (method: string, ...args: unknown[]) {
  const begin = ms();
  try {
    return await original.call(this, method, ...args);
  } finally {
    report.rpc.push([
      known(method, [
        "initialize",
        "config/read",
        "account/read",
        "model/list",
        "thread/start",
        "turn/start",
      ]),
      begin,
      ms(),
    ]);
  }
};
const classify = (e: any) => {
  const info = e?.codexErrorInfo;
  const kind = typeof info === "string" ? info : Object.keys(info ?? {})[0];
  const status = info?.[kind]?.httpStatusCode;
  const msg = String(e?.message ?? "");
  const tags = Object.entries({
    proxy: /proxy/i,
    tls: /tls|certificate/i,
    invalid: /invalid/i,
    schema: /schema/i,
    model: /model/i,
    unsupported: /unsupported|not supported/i,
    unavailable: /unavailable/i,
    http: /status/i,
    routing: /region|country|workspace/i,
    quota: /usage limit|quota|rate limit/i,
    network: /connection|stream|timeout|network/i,
    authentication: /auth|login/i,
  })
    .filter(([, r]) => r.test(msg))
    .map(([k]) => k);
  return {
    kind: known(kind, [
      "contextWindowExceeded",
      "usageLimitExceeded",
      "serverOverloaded",
      "cyberPolicy",
      "httpConnectionFailed",
      "responseStreamConnectionFailed",
      "internalServerError",
      "unauthorized",
      "badRequest",
      "threadRollbackFailed",
      "sandboxError",
      "responseStreamDisconnected",
      "responseTooManyFailedAttempts",
      "activeTurnNotSteerable",
      "modelCap",
      "other",
    ]),
    status: Number.isInteger(status) ? status : null,
    tags,
  };
};
let owned;
try {
  owned = await createControlledCodexSession(
    cwd,
    signal,
    undefined,
    false,
    true,
  );
  report.session = ms();
  const { rpc, mcpNames } = owned;
  const { config } = await rpc.request("config/read", {
    includeLayers: false,
    cwd,
  });
  assert(
    owned.defaultModelEndpoint &&
      owned.loginStatus === "authenticated" &&
      (!config.model_provider || config.model_provider === "openai"),
  );
  const list = await rpc.request("model/list", { includeHidden: false });
  const defaults = list.data.filter((m) => m.isDefault === true);
  assert(
    defaults.length === 1 &&
      typeof defaults[0].id === "string" &&
      /^gpt-[a-z0-9.-]+$/.test(defaults[0].id),
  );
  const model = (report.model = defaults[0].id);
  const observer = new Proxy(rpc, {
    set(target, key, value) {
      if (key !== "onNotification" || !value)
        return Reflect.set(target, key, value);
      return Reflect.set(target, key, (method: string, p: any) => {
        if (method === "error") {
          if (p?.willRetry) report.retries++;
          report.errors.push(classify(p?.error));
        }
        if (method === "turn/completed") {
          report.completed = ms();
          const t = p?.turn;
          report.terminal = {
            turnStatus: known(t?.status, [
              "completed",
              "failed",
              "interrupted",
              "inProgress",
            ]),
            view: known(t?.itemsView, ["summary", "full", "notLoaded"]),
            n: t?.items?.length ?? null,
            ...(t?.error ? classify(t.error) : {}),
          };
        }
        if (method === "item/completed")
          report.events.push(
            known(p?.item?.type, [
              "agentMessage",
              "userMessage",
              "reasoning",
              "plan",
              "toolCall",
              "dynamicToolCall",
            ]),
          );
        if (method === "item/agentMessage/delta") {
          report.deltas++;
          report.firstDelta ??= ms();
        }
        if (
          method === "item/completed" &&
          p?.item?.type === "agentMessage" &&
          p.item.phase === "final_answer"
        )
          report.finalAnswer = ms();
        return value(method, p);
      });
    },
    get(target, key) {
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const res = await runCodexNativeTurn({
    rpc: observer,
    cwd,
    mcpNames,
    signal,
    model,
    tools: [],
    prompt: "计算 96 除以 8 的商，只回复阿拉伯数字。",
    onThread: async () => {
      report.thread = ms();
    },
    onAdmission: async () => {
      report.admit = ms();
    },
    onTurn: async () => {
      report.ack = ms();
    },
    onTool: async () => {
      throw Error("no tools");
    },
    onText: async () => {
      report.first ??= ms();
    },
  });
  report.ok = res.text.trim() === "12";
} catch (e) {
  report.ok = false;
  report.code = /^CODEX_[A-Z_]+$/.test(e?.code) ? e.code : "QA_FAILURE";
} finally {
  report.done = ms();
  proto.request = original;
  try {
    await owned?.rpc.close();
  } finally {
    await rm(cwd, {
      recursive: true,
      force: true,
      maxRetries: 4,
      retryDelay: 150,
    });
  }
  console.log(JSON.stringify(report));
}
