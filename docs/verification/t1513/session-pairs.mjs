// 从 frontend 运行，参数为 --local、两版 ai-worker/src/execution、每版次数。
// 只新建隔离临时线程，不启动模型回合，不记录账号、服务名或配置内容。
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";

const [mode, before, after, n] = process.argv.slice(2);
assert.equal(mode, "--local");
assert(before && after && before !== after);
const count = Number(n);
assert(Number.isInteger(count) && count > 0 && count <= 10);
const load = path => import(pathToFileURL(resolve(path, "codex-app-server.ts")).href);
const versions = { before: await load(before), after: await load(after) };
assert.notEqual(versions.after.CodexRpcSession, versions.before.CodexRpcSession);
assert.equal(versions.before.CODEX_RUNTIME_VERSION, "0.159.3");
assert.equal(versions.after.CODEX_RUNTIME_VERSION, versions.before.CODEX_RUNTIME_VERSION);
const now = () => performance.now();
const elapsed = start => +(now() - start).toFixed(2);
const allowed = ["initialize", "config/read", "account/read", "thread/start", "mcpServerStatus/list"];
async function measure(version, round) {
  const code = versions[version];
  const row = { version, round, ok: false, starts: 0, closed: 0, account: [] };
  const dir = await mkdtemp(join(tmpdir(), "creatoros-1513-pair-"));
  const proto = code.CodexRpcSession.prototype;
  const request = proto.request, close = proto.close;
  const finished = new WeakSet();
  const start = now();
  proto.request = async function (method, params, ...rest) {
    assert(allowed.includes(method));
    if (method === "initialize") row.starts++;
    const begin = now();
    if (method === "account/read") {
      assert.deepEqual(params, { refreshToken: false });
      row.preAccount ??= elapsed(start);
    }
    try {
      const value = await request.call(this, method, params, ...rest);
      if (method === "account/read") row.routed = Boolean(value?.workspaceRouting);
      return value;
    } finally {
      if (method === "account/read") row.account.push(elapsed(begin));
      if (method === "thread/start") row.thread = elapsed(begin);
    }
  };
  proto.close = async function () {
    await close.call(this);
    if (!finished.has(this)) { finished.add(this); row.closed++; }
  };
  let session;
  try {
    session = await code.createControlledCodexSession(dir, AbortSignal.timeout(120000), undefined, false, true);
    row.ready = elapsed(start);
    assert(session.authenticated && session.defaultModelEndpoint && row.routed);
    const init = await session.rpc.request("thread/start", code.codexThreadParameters(dir, []));
    assert(typeof init.thread?.id === "string" && init.thread.id);
    await code.verifyCodexThreadMcp(session.rpc, init.thread.id, session.mcpNames);
    row.verified = elapsed(start);
    row.ok = true;
  } catch (e) {
    row.error = /^CODEX_[A-Z_]+$/.test(e?.code) ? e.code : "OTHER";
    if (Number.isInteger(e?.rpcCode)) row.rpcCode = e.rpcCode;
  } finally {
    await session?.rpc.close();
    row.total = elapsed(start);
    proto.request = request;
    proto.close = close;
    await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 125 });
  }
  return row;
}
const rows = [];
for (let round = 1; round <= count; round++) {
  for (const version of round % 2 ? ["before", "after"] : ["after", "before"]) {
    rows.push(await measure(version, round));
  }
}
console.log(JSON.stringify({
  os: process.platform, arch: process.arch, node: process.version,
  codex: versions.before.CODEX_RUNTIME_VERSION, rows,
}));
if (rows.some(row => !row.ok || row.closed !== row.starts)) process.exitCode = 1;
