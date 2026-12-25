// 使用本轮隔离构建目录中已有的测试材料。只探测本地打包服务的安装前空闲接口。
import { strict as assert } from "node:assert";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { prepareLocalBuildKeys } from "../../../frontend/scripts/desktop/local-build-keys.mjs";
import { buildSmokeSidecarEnv } from "../../../frontend/scripts/desktop/runtime-smoke.mjs";
import { createBuildSmokeVerdictToken } from "../../../frontend/scripts/desktop/verdict-key-material.mjs";

const home = realpathSync(process.argv[2]);
assert.ok(
  basename(home) === "build-home" && home !== realpathSync(homedir()),
  "只使用验收构建的临时 HOME",
);
for (const file of ["verdict.pem", "sidecar.pem"])
  assert.ok(existsSync(join(home, ".creatoros", "local-build-keys", file)));
const root = realpathSync(
  process.argv[3] || resolve(import.meta.dirname, "../../../frontend/src-tauri/sidecar"),
);
const cwd = join(root, "frontend");
const entry = join(cwd, "server.js");
assert.ok(existsSync(entry));
const local = prepareLocalBuildKeys(home);
const socket = createServer();
socket.listen(0, "127.0.0.1");
await once(socket, "listening");
const port = socket.address().port;
await new Promise((resolve) => socket.close(resolve));
const token = createBuildSmokeVerdictToken(
  { sidecarPort: port },
  {
    CREATOROS_VERDICT_SIGNING_KEY_B64: local.signingKeyB64,
    CREATOROS_VERDICT_PUBKEY_B64: local.publicKeyB64,
  },
);
const smokeDataRoot = mkdtempSync(join(home, "readiness-"));
const env = {};
for (const key of [
  "PATH",
  "SystemRoot",
  "WINDIR",
  "PATHEXT",
  "ComSpec",
  "NUMBER_OF_PROCESSORS",
  "PROCESSOR_ARCHITECTURE",
  "SYSTEMDRIVE",
]) {
  if (process.env[key]) env[key] = process.env[key];
}
for (const folder of ["tmp", "roaming", "local", "codex"]) mkdirSync(join(smokeDataRoot, folder));
const handshake = randomBytes(32).toString("hex");
Object.assign(env, {
  HOME: smokeDataRoot,
  USERPROFILE: smokeDataRoot,
  APPDATA: join(smokeDataRoot, "roaming"),
  LOCALAPPDATA: join(smokeDataRoot, "local"),
  TMP: join(smokeDataRoot, "tmp"),
  TEMP: join(smokeDataRoot, "tmp"),
  TMPDIR: join(smokeDataRoot, "tmp"),
  CODEX_HOME: join(smokeDataRoot, "codex"),
  NEXT_TELEMETRY_DISABLED: "1",
  CREATOROS_APP_DATA_DIR: smokeDataRoot,
  CREATOROS_STORAGE_ROOT: join(smokeDataRoot, "files"),
  CREATOROS_DISABLE_SCHEDULER: "1",
  CREATOROS_DISABLE_BACKGROUND_DRIVERS: "1",
  CREATOROS_SIDECAR_HANDSHAKE_TOKEN: handshake,
  CREATOROS_HANDSHAKE_REQUIRED: "1",
  CREATOROS_RUNTIME_ROOT: root,
  CREATOROS_BIN_DIR: join(root, "bin"),
  CREATOROS_BROWSERS_DIR: join(root, "browsers"),
  CREATOROS_OFFLINE: "1",
  HTTP_PROXY: "http://127.0.0.1:9",
  HTTPS_PROXY: "http://127.0.0.1:9",
  NO_PROXY: "127.0.0.1,localhost",
});
const child = spawn(process.execPath, ["--use-bundled-ca", entry], {
  cwd,
  windowsHide: true,
  stdio: ["pipe", "pipe", "pipe"],
  env: buildSmokeSidecarEnv(env, { port, token, smokeDataRoot, libDir: join(root, "lib") }),
});
const closed = once(child, "close");
child.stdin.on("error", () => {});
child.stderr.resume();
try {
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(Error("本地桌面服务未就绪")), 120000);
    let buffer = "";
    child.stdout.on("data", (chunk) => {
      buffer = (buffer + chunk.toString()).slice(-2048);
      if (buffer.includes("SIDECAR_STARTUP_VERIFIED")) {
        clearTimeout(timeout);
        resolve();
      }
    });
    child.once("exit", (code) => {
      clearTimeout(timeout);
      reject(Error("服务提前退出 " + code));
    });
  });
  const results = [];
  for (const [phase, expected, headers] of [
    ["missing", 403, {}],
    ["cross-site", 403, { "x-creatoros-handshake": handshake, origin: "https://invalid.example" }],
    ["idle", 204, { "x-creatoros-handshake": handshake }],
    ["idle-warm", 204, { "x-creatoros-handshake": handshake }],
  ]) {
    console.log("开始检查", phase);
    const start = performance.now();
    const response = await fetch("http://127.0.0.1:" + port + "/api/v1/local/update-readiness", {
      method: "POST",
      redirect: "error",
      headers,
      signal: AbortSignal.timeout(120000),
    });
    const bytes = (await response.arrayBuffer()).byteLength;
    results.push({ phase, status: response.status, bytes, ms: Math.round(performance.now() - start) });
    console.log(JSON.stringify(results.at(-1)));
    assert.equal(response.status, expected, phase);
    if (expected === 204) assert.equal(bytes, 0);
  }
} finally {
  if (child.exitCode === null) {
    if (process.platform === "win32") child.stdin.end("__CREATOROS_SHUTDOWN__\n");
    else child.kill("SIGTERM");
  }
  const timeout = setTimeout(() => child.kill("SIGKILL"), 10000);
  try {
    await closed;
  } finally {
    clearTimeout(timeout);
  }
  rmSync(smokeDataRoot, { recursive: true, force: true, maxRetries: 3 });
}
