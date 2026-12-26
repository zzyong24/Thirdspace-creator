// 运行本地验收构建。本脚本只接受独立生产构建和测试数据目录，拒绝已签发的安装目录。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import {
  existsSync,
  writeFileSync,
  appendFileSync,
  readFileSync,
  rmSync,
  mkdirSync,
  mkdtempSync,
  cpSync,
  realpathSync,
} from "node:fs";
import { createServer, request } from "node:http";
import { basename, join, resolve, relative, isAbsolute, dirname } from "node:path";
import { pathToFileURL } from "node:url";

const preparing = Date.now();
const [base, location, trial, portArg = "0"] = process.argv.slice(2);
assert(base && location && /^[\w-]+$/.test(trial));
const root = realpathSync(base),
  rt = resolve(location);
const web = join(root, "frontend"),
  bundle = join(web, ".next", "standalone"),
  entry = join(bundle, "frontend");
assert.match(basename(root), /^prod-[ab]\d*$/);
assert.match(basename(rt), /^test-[a-z0-9_-]+$/);
const parent = realpathSync(dirname(rt));
const rel = relative(dirname(root), join(parent, basename(rt)));
assert(rel && !isAbsolute(rel) && !rel.startsWith("..") && !rel.startsWith("prod-"));
if (existsSync(rt)) assert.equal(realpathSync(rt), join(parent, basename(rt)));
assert(!existsSync(join(rt, trial + ".stop")));
assert(!existsSync(join(rt, trial + ".json")));
const control = join(rt, "isolated-creatoros-1502");
if (!existsSync(rt)) {
  mkdirSync(rt, { mode: 0o700, recursive: true });
  writeFileSync(control, "CreatorOS paired test 1502\n", { flag: "wx" });
}
assert.equal(readFileSync(control, "utf8"), "CreatorOS paired test 1502\n");
const publicPath = join(entry, ".next", "server", "verdict-verify-key.json");
assert(!existsSync(publicPath), "只允许未签发的测试构建");
for (const folder of ["server.js", ".next/BUILD_ID"]) assert(existsSync(join(entry, folder)), folder);
for (const name of [".next/static", "public"]) {
  if (!existsSync(join(entry, name)) || !existsSync(join(entry, ".next", "test-assembled"))) {
    cpSync(join(web, name), join(entry, name), { recursive: true, force: false });
  }
}
if (!existsSync(join(entry, ".next", "test-assembled")))
  writeFileSync(join(entry, ".next", "test-assembled"), "smoke\n", { flag: "wx" });
const desktop = (mod) => import(pathToFileURL(join(web, "scripts", "desktop", mod + ".mjs")).href);
const { prepareLocalBuildKeys } = await desktop("local-build-keys");
const { createBuildSmokeVerdictToken } = await desktop("verdict-key-material");
const { buildSmokeSidecarEnv } = await desktop("runtime-smoke");
const listen = async (server, port = 0) => {
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
};
const tmp = createServer();
const port = await listen(tmp);
await new Promise((done) => tmp.close(done));
const buildHome = mkdtempSync(join(rt, "build-home-"));
const local = prepareLocalBuildKeys(buildHome);
rmSync(buildHome, { recursive: true });
const token = createBuildSmokeVerdictToken(
  { sidecarPort: port },
  {
    CREATOROS_VERDICT_SIGNING_KEY_B64: local.signingKeyB64,
    CREATOROS_VERDICT_PUBKEY_B64: local.publicKeyB64,
  },
);
const baked = JSON.stringify({ publicKeyB64: local.publicKeyB64 });
const handshake = randomBytes(32).toString("hex");
const env = {};
for (const k of [
  "PATH",
  "Path",
  "SystemRoot",
  "WINDIR",
  "PATHEXT",
  "ComSpec",
  "NUMBER_OF_PROCESSORS",
  "PROCESSOR_ARCHITECTURE",
  "SYSTEMDRIVE",
])
  if (process.env[k]) env[k] = process.env[k];
for (const d of ["tmp", "roaming", "local", "codex", "files"])
  mkdirSync(join(rt, d), { recursive: true, mode: 0o700 });
Object.assign(env, {
  HOME: rt,
  USERPROFILE: rt,
  APPDATA: join(rt, "roaming"),
  LOCALAPPDATA: join(rt, "local"),
  TMP: join(rt, "tmp"),
  TEMP: join(rt, "tmp"),
  TMPDIR: join(rt, "tmp"),
  CODEX_HOME: join(rt, "codex"),
  NEXT_TELEMETRY_DISABLED: "1",
  T1502_WITNESS_PID: String(process.pid),
  T1502_TRIAL: trial,
  CREATOROS_APP_DATA_DIR: rt,
  CREATOROS_STORAGE_ROOT: join(rt, "files"),
  CREATOROS_DISABLE_BACKGROUND_DRIVERS: "1",
  CREATOROS_DISABLE_SCHEDULER: "1",
  CREATOROS_OFFLINE: "1",
  CREATOROS_SIDECAR_HANDSHAKE_TOKEN: handshake,
  CREATOROS_HANDSHAKE_REQUIRED: "1",
  CREATOROS_RUNTIME_ROOT: bundle,
  CREATOROS_BIN_DIR: join(bundle, "bin"),
  CREATOROS_BROWSERS_DIR: join(bundle, "browsers"),
  HTTP_PROXY: "http://127.0.0.1:9",
  HTTPS_PROXY: "http://127.0.0.1:9",
  NO_PROXY: "localhost,127.0.0.1",
});
writeFileSync(publicPath, baked, { flag: "wx", mode: 0o600 });
const cleanup = () => {
  if (existsSync(publicPath) && readFileSync(publicPath, "utf8") === baked) rmSync(publicPath);
};
process.once("exit", cleanup);
// 排除首轮装配资源和准备独立测试环境的耗时，两侧均从创建应用进程开始计时。
const start = Date.now();
const child = spawn(
  process.execPath,
  ["--import", new URL("./app-usage.mjs", import.meta.url).href, "server.js"],
  {
    cwd: entry,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
    env: buildSmokeSidecarEnv(env, { port, token, smokeDataRoot: rt, libDir: join(bundle, "lib") }),
  },
);
child.stdin.on("error", () => {});
const closed = once(child, "close");
let ready = false,
  carry = "";
const consume = (part) => {
  const line = part.toString().replaceAll(handshake, "[test]").replaceAll(token, "[test]");
  carry = (carry + line).slice(-4000);
  if (/Ready in |SIDECAR_STARTUP_VERIFIED/.test(carry)) ready = true;
  if (/error|failed|refused|Exception|TypeError|not found/i.test(line))
    appendFileSync(join(rt, trial + "-diagnostic.log"), line.slice(0, 1500) + "\n", { mode: 0o600 });
};
child.stdout.on("data", consume);
child.stderr.on("data", consume);
let gate;
let stopping = false;
const stop = () => {
  gate?.close();
  gate?.closeAllConnections();
  if (stopping || child.exitCode !== null || child.signalCode) return;
  stopping = true;
  // 复用桌面壳的退出协议。Windows 上直接 kill 不会让数据库有机会正常关闭。
  if (process.platform === "win32") child.stdin.end("__CREATOROS_SHUTDOWN__\n");
  else child.kill("SIGTERM");
  const timeout = setTimeout(() => {
    if (child.exitCode === null && !child.signalCode) child.kill("SIGKILL");
  }, 130000);
  timeout.unref();
  child.once("close", () => clearTimeout(timeout));
};
for (const sig of ["SIGINT", "SIGTERM"]) process.once(sig, stop);
try {
  // 供同一批次的进程外采样器识别启动阶段。只记录隔离的服务进程及其父进程。
  writeFileSync(join(rt, trial + ".process.json"), JSON.stringify({
    app: child.pid, owner: process.pid, trial, start, platform: process.platform,
  }), { flag: "wx", mode: 0o600 });
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  while (!ready && child.exitCode === null && Date.now() - start < 150000) await pause(60);
  if (!ready) throw Error("独立服务未就绪 " + String(child.exitCode) + " " + carry.slice(-370));
  const path = "/api/v1/local/update-readiness";
  const probe = async (headers) =>
    (
      await fetch("http://127.0.0.1:" + port + path, {
        method: "POST",
        headers,
        signal: AbortSignal.timeout(60000),
        redirect: "error",
      })
    ).status;
  const missing = await probe({});
  const pass = await probe({ "x-creatoros-handshake": handshake });
  assert.equal(missing, 403);
  assert.equal(pass, 204);
  // 仅同机浏览器操作自建的测试库。与测试壳相同，保留真实签名、指定服务端口及握手。
  const dropped = new Set([
    "connection",
    "host",
    "transfer-encoding",
    "upgrade",
    "authorization",
    "proxy-authorization",
    "proxy-connection",
    "x-creatoros-handshake",
    "x-forwarded-host",
    "x-forwarded-for",
    "x-forwarded-proto",
    "set-cookie",
  ]);
  const clean = (raw) => Object.fromEntries(Object.entries(raw).filter(([k]) => !dropped.has(k)));
  const handle = (req, res) => {
    if (
      req.headers.host !== "127.0.0.1:" + gate.address().port ||
      (req.headers.origin && req.headers.origin !== "http://" + req.headers.host) ||
      !req.url.startsWith("/") ||
      req.url.startsWith("//") ||
      !["GET", "HEAD", "POST", "PUT"].includes(req.method) ||
      req.headers["sec-fetch-site"] === "cross-site"
    ) {
      res.writeHead(403);
      res.end();
      return;
    }
    const headers = clean(req.headers);
    if (headers.cookie)
      headers.cookie = headers.cookie
        .split("; ")
        .filter((s) => /^creatoros_current_(group|account)=/.test(s))
        .join("; ");
    if (headers.origin) headers.origin = "http://127.0.0.1:" + port;
    headers["x-creatoros-handshake"] = handshake;
    const call = request(
      { method: req.method, host: "127.0.0.1", path: req.url, port, headers },
      (response) => {
        res.writeHead(response.statusCode, clean(response.headers));
        response.pipe(res);
      },
    );
    call.on("error", () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    res.on("close", () => {
      if (!call.destroyed) call.destroy();
    });
    req.pipe(call);
  };
  gate = createServer(handle);
  const outside = await listen(gate, Number(portArg));
  const info = {
    port: outside,
    app: child.pid,
    owner: process.pid,
    mode: "production",
    platform: process.platform,
    node: process.version,
    started: new Date(start).toISOString(),
    assemblyMs: start - preparing,
    startupMs: Date.now() - start,
    missing,
    pass,
    build: readFileSync(join(entry, ".next/BUILD_ID"), "utf8"),
  };
  writeFileSync(join(rt, trial + ".json"), JSON.stringify(info), { flag: "wx" });
  console.log("READY", JSON.stringify(info));
  const check = setInterval(() => {
    if (existsSync(join(rt, trial + ".stop")) || Date.now() - start > 10 * 3600 * 1000) stop();
  }, 1200);
  const [rc, signal] = await closed;
  clearInterval(check);
  console.log("CLOSED", rc, signal);
  if (rc) process.exitCode = rc;
} finally {
  stop();
  await closed;
  cleanup();
}
