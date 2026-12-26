// 只启动随包进程并读取受控配置。无 thread、turn、工具或生成，不写入账号、MCP 名称和 RPC 内容。
// 从对应版本的 frontend 目录运行。仅显式传 --local 才使用本机已登录档案，否则为临时空目录。
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
const { createControlledCodexSession, CodexRpcSession, CODEX_RUNTIME_VERSION } =
  await import(
    pathToFileURL(resolve("../ai-worker/src/execution/codex-app-server.ts"))
      .href
  );
const [option, countArg] = process.argv.slice(2);
const count = Number(countArg);
assert(
  ["--local", "--stub", "--empty"].includes(option) &&
    Number.isInteger(count) &&
    count > 0 &&
    count <= 24,
);
const home = await mkdtemp(join(tmpdir(), "creatoros-1507-sessions-"));
const cwd = join(home, "workspace");
const start = performance.now.bind(performance);
const round = (v) => +v.toFixed(2);
let phases;
const prototype = CodexRpcSession.prototype;
const request = prototype.request,
  close = prototype.close;
prototype.request = async function (method, ...rest) {
  const s = start();
  try {
    return await request.call(this, method, ...rest);
  } finally {
    phases.push([method, round(start() - s)]);
  }
};
prototype.close = async function () {
  const s = start();
  try {
    return await close.call(this);
  } finally {
    phases.push(["close", round(start() - s)]);
  }
};
try {
  await mkdir(cwd, { mode: 0o700 });
  const dir = join(home, "config");
  const env =
    option === "--local"
      ? undefined
      : {
          ...process.env,
          HOME: home,
          USERPROFILE: home,
          CODEX_HOME: dir,
          HTTP_PROXY: "http://127.0.0.1:9",
          HTTPS_PROXY: "http://127.0.0.1:9",
        };
  if (env) {
    await mkdir(dir, { mode: 0o700 });
    if (option === "--stub")
      await writeFile(
        join(dir, "config.toml"),
        '[mcp_servers.first]\nurl = "http://127.0.0.1:9/mcp"\n[mcp_servers."my.test"]\nurl = "http://127.0.0.1:9/mcp"\n',
        { flag: "wx", mode: 0o600 },
      );
  }
  const rows = [];
  for (let i = 0; i < count; i++) {
    phases = [];
    const began = start();
    let session;
    try {
      session = await createControlledCodexSession(
        cwd,
        AbortSignal.timeout(120_000),
        env,
        false,
        true,
      );
      const ms = round(start() - began);
      assert.equal(session.authenticated, option === "--local");
      if (env)
        assert.equal(session.mcpNames.length, option === "--stub" ? 2 : 0);
      rows.push({
        ms,
        initializations: phases.filter(([name]) => name === "initialize")
          .length,
        disabled: session.mcpNames.length,
        phases,
      });
    } finally {
      await session?.rpc.close();
    }
  }
  console.log(
    JSON.stringify({
      os: process.platform,
      arch: process.arch,
      version: CODEX_RUNTIME_VERSION,
      node: process.version,
      mode: option.slice(2),
      rows,
    }),
  );
} catch (e) {
  console.log(
    JSON.stringify({
      os: process.platform,
      failed: true,
      code: /^CODEX_[A-Z_]+$/.test(e?.code) ? e.code : "other",
      phases,
    }),
  );
  process.exitCode = 1;
} finally {
  prototype.request = request;
  prototype.close = close;
  await rm(home, {
    recursive: true,
    force: true,
    maxRetries: 4,
    retryDelay: 120,
  });
}
