// 用真实安装包的 Node 执行此脚本，Worker 继承它。只连回环固定响应，不使用帐号、密钥或浏览器。
// creatoros-server docs/verification/t1499/check-workers.mjs <解出的 sidecar> <隔离临时目录> [--probe]
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readdirSync, rmSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { smokeWorker } from "../../../tools/windows-closure-rat/worker-smoke.mjs";
import {
  assertExecutionWorkerRuntime,
  assertWorkerExternalPackages,
} from "../../../frontend/scripts/desktop/execution-worker-runtime.mjs";
const root = realpathSync(process.argv[2]);
const home = mkdtempSync(join(realpathSync(process.argv[3]), "worker-test-"));
const frontend = resolve(import.meta.dirname, "../../../frontend");
const env = {};
for (const key of [
  "PATH",
  "SystemRoot",
  "WINDIR",
  "ComSpec",
  "PATHEXT",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "NUMBER_OF_PROCESSORS",
  "PROCESSOR_ARCHITECTURE",
  "SYSTEMDRIVE",
]) {
  if (process.env[key]) env[key] = process.env[key];
}
for (const name of ["local", "roaming", "codex", "temp"]) mkdirSync(join(home, name));
Object.assign(env, {
  HOME: home,
  USERPROFILE: home,
  APPDATA: join(home, "roaming"),
  LOCALAPPDATA: join(home, "local"),
  CREATOROS_RUNTIME_ROOT: root,
  CREATOROS_APP_DATA_DIR: home,
  CODEX_HOME: join(home, "codex"),
  TEMP: join(home, "temp"),
  TMP: join(home, "temp"),
  TMPDIR: join(home, "temp"),
  TSX_DISABLE_CACHE: "1",
  NEXT_TELEMETRY_DISABLED: "1",
  HTTP_PROXY: "http://127.0.0.1:9",
  HTTPS_PROXY: "http://127.0.0.1:9",
  NO_PROXY: "127.0.0.1,localhost",
});
try {
  assertExecutionWorkerRuntime(root);
  assertWorkerExternalPackages(root, { buildOnly: false });
  const runtime = join(root, "frontend/runtime");
  for (const name of readdirSync(runtime)
    .filter((n) => n.endsWith("-worker.cjs"))
    .sort()) {
    const start = performance.now();
    await smokeWorker({ entry: join(runtime, name), cwd: root, env });
    console.log("worker", name, Math.round(performance.now() - start));
  }
  const probe = process.argv.includes("--probe");
  for (const codex of [true, false]) {
    const child = spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        resolve(import.meta.dirname, "../t1497/chat.mts"),
        "--runtime=" + root,
        ...(codex ? ["--codex"] : []),
        ...(probe ? ["--probe"] : []),
      ],
      { env, cwd: frontend, timeout: 600000, windowsHide: true, encoding: "utf8" },
    );
    if (child.status !== 0) throw Error(child.error?.message ?? child.stderr.slice(-960));
    const result = JSON.parse(child.stdout.trim().split(/\r?\n/).at(-1));
    assert.equal(result.engine, codex ? "codex" : "pi");
    assert.equal(result.rows.length, probe ? 1 : 31);
    console.log(JSON.stringify(result));
  }
} finally {
  rmSync(home, { recursive: true, force: true, maxRetries: 4 });
}
