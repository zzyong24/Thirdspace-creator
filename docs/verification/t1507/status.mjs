// 测试打包后的独立进程。仅官方已登录配置，或 --empty 无账号合成配置。只读状态，绝不发起模型回合。
import { fork } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { once } from "node:events";
import assert from "node:assert/strict";
const [mode, n] = process.argv.slice(2);
assert(
  ["--local", "--empty"].includes(mode) &&
    Number.isInteger(+n) &&
    n > 0 &&
    n <= 15,
);
const tmp = await mkdtemp(join(tmpdir(), "creatoros-1507-status-"));
const env = Object.fromEntries(
  Object.entries(process.env).filter(([k]) =>
    [
      "PATH",
      "TMPDIR",
      "TEMP",
      "TMP",
      "USERPROFILE",
      "HOME",
      "LANG",
      "HTTP_PROXY",
      "HTTPS_PROXY",
      "NO_PROXY",
      "CODEX_HOME",
      "SSL_CERT_FILE",
      "SSL_CERT_DIR",
      "SYSTEMROOT",
      "WINDIR",
      "PATHEXT",
      "SYSTEMDRIVE",
    ].includes(k.toUpperCase()),
  ),
);
Object.assign(env, { TMPDIR: tmp, TEMP: tmp, TMP: tmp });
if (mode === "--empty")
  Object.assign(env, {
    CODEX_HOME: tmp,
    HOME: tmp,
    USERPROFILE: tmp,
    HTTP_PROXY: "http://127.0.0.1:9",
    HTTPS_PROXY: "http://127.0.0.1:9",
  });
const worker = fork(resolve("ai-worker/dist/codex-status-worker.cjs"), [], {
  execArgv: [],
  stdio: ["ignore", "ignore", "ignore", "ipc"],
  env,
  cwd: tmp,
  windowsHide: true,
});
const stopped = once(worker, "exit");
const next = async () => {
  const [event] = await once(worker, "message", {
    signal: AbortSignal.timeout(126000),
  });
  return event;
};
const rows = [];
try {
  const ready = await next();
  assert.equal(ready.type, "ready");
  for (let i = 0; i < +n; i++) {
    const requestId = "check" + i;
    const t = performance.now();
    const got = next();
    worker.send({
      type: "status",
      requestId,
      deadlineAt: Date.now() + 120_000,
    });
    const reply = await got,
      val = reply.value;
    assert(reply.type === "result" && reply.requestId === requestId);
    const safeModel = /^gpt-[0-9]+(?:\.[0-9]+)?(?:-[a-z]+)*$/.test(
      val.defaultModelId,
    );
    rows.push({
      ms: +(performance.now() - t).toFixed(2),
      available: val.available,
      status: val.loginStatus,
      model: safeModel ? val.defaultModelId : null,
      models: val.availableModels?.length ?? 0,
      gpt54: val.availableModels?.filter((m) => m.id === "gpt-5.4").length ?? 0,
      text: !!val.capabilities?.text,
      vision: !!val.capabilities?.imageUnderstanding,
      image: !!val.capabilities?.imageGeneration,
      error:
        val.errorCode && /^CODEX_[A-Z_]+$/.test(val.errorCode)
          ? val.errorCode
          : null,
    });
    if (!val.available && mode === "--local") break;
  }
  console.log(
    JSON.stringify({
      os: process.platform,
      node: process.version,
      arch: process.arch,
      mode: mode.slice(2),
      rows,
    }),
  );
} finally {
  if (worker.connected) worker.disconnect();
  await stopped;
  await rm(tmp, {
    recursive: true,
    force: true,
    maxRetries: 4,
    retryDelay: 180,
  });
}
