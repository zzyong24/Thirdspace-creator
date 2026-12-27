// 诊断专用。仅在系统无代理、无 PAC、无自动检测且无代理环境变量的 Windows 运行。
// 交替比较随包默认与同一条线路等待原官方窗口，只限已确认无显式配置的第二个进程。
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { syncBuiltinESMExports } from "node:module";
import cp from "node:child_process";
import assert from "node:assert/strict";
assert.equal(process.platform, "win32");
assert.equal(process.argv[2], "--verified-no-proxy");
assert(
  !Object.keys(process.env).some((k) => /^(?:https?|all|no)_proxy$/i.test(k)),
);
const original = cp.spawn;
let row;
cp.spawn = function (file, args, ...rest) {
  if (
    args?.[0] === "app-server" &&
    row.configs === 1 &&
    row.mode === "single" &&
    row.implicit
  ) {
    args = [...args, "-c", "features.system_proxy_fallback=false"];
    row.applied = true;
  }
  return original.call(this, file, args, ...rest);
};
syncBuiltinESMExports();
const { createControlledCodexSession, CodexRpcSession, CODEX_RUNTIME_VERSION } =
  await import(
    pathToFileURL(resolve("../ai-worker/src/execution/codex-app-server.ts"))
      .href
  );
const request = CodexRpcSession.prototype.request;
const now = () => performance.now(),
  elapsed = (t) => +(now() - t).toFixed(2);
CodexRpcSession.prototype.request = async function (method, ...args) {
  assert(["initialize", "config/read", "account/read"].includes(method));
  const start = now();
  try {
    const out = await request.call(this, method, ...args);
    if (method === "config/read") {
      ++row.configs;
      const f = out.config?.features;
      if (row.configs === 1)
        row.implicit =
          !!f &&
          f.system_proxy_fallback == null &&
          f.respect_system_proxy == null;
      if (row.applied && f?.system_proxy_fallback === false)
        row.readback = true;
    }
    if (method === "account/read") row.routed = !!out.workspaceRouting;
    return out;
  } finally {
    if (method === "account/read") row.ms.push(elapsed(start));
  }
};
const count = Number(process.argv[3] || 6),
  rows = [];
assert(Number.isInteger(count) && count > 0 && count <= 10);
for (let i = 0; i < count; i++) {
  for (const mode of i % 2 ? ["single", "default"] : ["default", "single"]) {
    const cwd = await mkdtemp(join(tmpdir(), "c13ab-"));
    let session;
    row = { mode, configs: 0, ms: [] };
    const start = now();
    try {
      session = await createControlledCodexSession(
        cwd,
        AbortSignal.timeout(120000),
        undefined,
        false,
        true,
      );
      row.ready = elapsed(start);
      row.ok = !!(
        session.authenticated &&
        session.defaultModelEndpoint &&
        row.routed
      );
    } catch (error) {
      row.error = /^CODEX_[A-Z_]+$/.test(error?.code) ? error.code : "OTHER";
      if (Number.isInteger(error?.rpcCode)) row.rpcCode = error.rpcCode;
    } finally {
      await session?.rpc.close();
      row.total = elapsed(start);
      await rm(cwd, { recursive: true, force: true });
    }
    rows.push(row);
    if (!row.implicit || (mode === "single" && !row.readback)) break;
  }
  if (!row.implicit || (row.mode === "single" && !row.readback)) break;
}
console.log(
  JSON.stringify({
    os: process.platform,
    node: process.version,
    codex: CODEX_RUNTIME_VERSION,
    rows,
  }),
);
if (rows.some((r) => !r.ok) || rows.length !== 2 * count) process.exitCode = 1;
