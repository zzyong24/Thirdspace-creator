// 从 frontend 运行。只读诊断，不启动回合，不记录账号、地址、配置、模型名或 RPC 原文。
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";
import assert from "node:assert/strict";

const {
  CODEX_RUNTIME_VERSION, CodexRpcSession, createControlledCodexSession,
  codexThreadParameters, verifyCodexThreadMcp,
} = await import(pathToFileURL(resolve("../ai-worker/src/execution/codex-app-server.ts")).href);
assert.equal(process.argv[2], "--paired");
const n = Number(process.argv[3]);
assert(Number.isInteger(n) && n >= 1 && n <= 10);
const now = () => performance.now();
const ms = start => +(now() - start).toFixed(2);
const safe = e => /^CODEX_[A-Z_]+$/.test(e?.code) ? e.code : "OTHER";
const proto = CodexRpcSession.prototype;
const original = proto.request;
const allowed = new Set(["initialize", "config/read", "account/read",
  "model/list", "thread/start", "mcpServerStatus/list"]);
let row;
proto.request = async function (method, params, ...rest) {
  if (!allowed.has(method)) throw Error("unexpected method");
  const start = now();
  const step = { method };
  row.rpc.push(step);
  try {
    const result = await original.call(this, method, params, ...rest);
    if (method === "account/read") {
      assert.equal(params.refreshToken, false);
      step.loggedIn = Boolean(result.account);
      step.routed = Boolean(result.workspaceRouting);
    }
    return result;
  } catch (e) {
    step.error = safe(e);
    if (Number.isInteger(e.rpcCode)) step.rpcCode = e.rpcCode;
    throw e;
  } finally {
    step.ms = ms(start);
  }
};

async function measure(mode) {
  const dir = await mkdtemp(join(tmpdir(), "creatoros-1513-"));
  const cwd = join(dir, "workspace");
  const config = join(dir, "empty");
  row = { mode, rpc: [], ok: false };
  let session;
  try {
    await mkdir(cwd);
    await mkdir(config);
    const env = mode === "local" ? undefined : {
      ...process.env, HOME: dir, USERPROFILE: dir, CODEX_HOME: config,
      HTTPS_PROXY: "http://127.0.0.1:9", HTTP_PROXY: "http://127.0.0.1:9",
    };
    const start = now();
    session = await createControlledCodexSession(cwd, AbortSignal.timeout(120000), env, false, true);
    row.ready = ms(start);
    assert.equal(session.authenticated, mode === "local");
    const { rpc } = session;
    const repeat = async () => {
      const read = await rpc.request("account/read", { refreshToken: false });
      assert.equal(Boolean(read.account), mode === "local");
    };
    await repeat();
    if (mode === "local") {
      assert(session.defaultModelEndpoint);
      const result = await rpc.request("thread/start", codexThreadParameters(cwd, []));
      assert(typeof result.thread?.id === "string" && result.thread.id);
      await verifyCodexThreadMcp(rpc, result.thread.id, session.mcpNames);
      await repeat();
      const catalog = await rpc.request("model/list", { includeHidden: false });
      assert(Array.isArray(catalog.data));
      row.models = catalog.data.length;
    }
    row.ok = true;
  } catch (e) {
    row.error = safe(e);
  } finally {
    const stop = now();
    await session?.rpc.close();
    row.close = ms(stop);
    await rm(dir, { recursive: true, force: true });
  }
  return row;
}
const rows = [];
try {
  for (let i = 0; i < n; i++) {
    for (const mode of i % 2 ? ["local", "empty"] : ["empty", "local"]) {
      rows.push(await measure(mode));
    }
  }
} finally {
  proto.request = original;
}
console.log(JSON.stringify({ os: process.platform, node: process.version, codex: CODEX_RUNTIME_VERSION, rows }));
if (rows.some(r => !r.ok)) process.exitCode = 1;
