/** 只启动本地开发站点。新建数据、文件和 Codex 目录随本次运行回收。 */
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync } from "node:fs";
import { rm, mkdir } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../../..");
// 与 T-1495 共用一次验收时只接回指定空间，生命周期交由调用方管理。
const sharedSpace = process.env.CREATOROS_ASSISTANT_EGO_SPACE?.trim();
const defaultSpace = sharedSpace || "CreatorOS 1497 优化验收";
async function ego(code) {
  const runner = spawn("ego-browser", ["nodejs"], { timeout: 280_000 });
  let diagnostic = "";
  for (const stream of [runner.stdout, runner.stderr])
    stream.setEncoding("utf8").on("data", (part) => {
      diagnostic = (diagnostic + part).slice(-1800);
    });
  runner.stdin.end(code);
  const [status] = await once(runner, "close");
  if (status !== 0) throw Error("界面验证中断 " + diagnostic);
}
export async function runJourney(journey, args, prepare, taskName = defaultSpace) {
  execFileSync("ego-browser", ["skill"], { stdio: "ignore" });
  const reuse = Boolean(sharedSpace) || process.argv.includes("--reuse");
  if (sharedSpace && taskName !== sharedSpace)
    throw Error("指定的验收空间与本次旅程不匹配");
  const socket = createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = socket.address().port;
  await new Promise((done) => socket.close(done));
  const directory = mkdtempSync(join(tmpdir(), "creatoros-journey-"));
  const resultPath = join(directory, "result.json");
  const codexHome = join(directory, "codex");
  await mkdir(codexHome, { mode: 0o700 });
  if (prepare) await prepare(codexHome);
  const server = spawn(
    process.execPath,
    [
      "node_modules/next/dist/bin/next",
      "dev",
      "--hostname",
      "127.0.0.1",
      "--port",
      String(port),
    ],
    {
      cwd: join(root, "frontend"),
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        PATH: process.env.PATH,
        HOME: directory,
        TMPDIR: directory,
        NEXT_TELEMETRY_DISABLED: "1",
        CODEX_HOME: codexHome,
        HTTP_PROXY: "http://127.0.0.1:9",
        HTTPS_PROXY: "http://127.0.0.1:9",
        NO_PROXY: "127.0.0.1,localhost",
        CREATOROS_DEV_MODE: "1",
        CREATOROS_DISABLE_BACKGROUND_DRIVERS: "1",
        CREATOROS_DISABLE_SCHEDULER: "1",
        CREATOROS_APP_DATA_DIR: directory,
        CREATOROS_STORAGE_ROOT: join(directory, "files"),
        CREATOROS_MEDIA_ROOT: join(directory, "media"),
        CREATOROS_WEB_AUTH_DIR: join(directory, "auth", "web"),
        CREATOROS_DOUYIN_AUTH_DIR: join(directory, "auth", "douyin"),
        CREATOROS_DB_DIR: join(directory, "db"),
        PGLITE_DATA_DIR: join(directory, "db"),
        DATABASE_URL: "",
      },
    },
  );
  const stopped = once(server, "exit");
  try {
    let errors = "";
    server.stderr.on("data", (d) => {
      errors = (errors + d).slice(-10000);
    });
    await new Promise((ready, reject) => {
      const timer = setTimeout(() => reject(Error("预览启动超时")), 90_000);
      server.stdout.on("data", (data) => {
        if (/Ready in|ready in/.test(data.toString())) {
          clearTimeout(timer);
          ready();
        }
      });
      server.once("exit", () => {
        clearTimeout(timer);
        reject(Error("本地预览服务启动失败 " + errors.slice(-490)));
      });
    });
    await ego(
      (sharedSpace
        ? "await useTaskSpace(" + JSON.stringify(sharedSpace) + ");\n"
        : "") +
      "const run = " +
        journey.toString() +
        ";\nawait run(..." +
        JSON.stringify([
          taskName,
          "http://127.0.0.1:" + port,
          args,
          resultPath,
        ]) +
        ");",
    ).catch((error) => {
      throw Error(
        String(error) +
          " " +
          errors
            .split("\n")
            .filter((line) => /module|resolve|not found|[Ee]rror/.test(line))
            .slice(-4)
            .map((line) => line.slice(0, 220))
            .join("\n"),
      );
    });
    const result = JSON.parse(readFileSync(resultPath, "utf8"));

    if (!reuse)
      await ego(
        "const task=await useTaskSpace(" +
          JSON.stringify(taskName) +
          "); await task.finish({keep:[]});",
      );
    return result;
  } finally {
    server.kill("SIGTERM");
    await stopped;
    await rm(directory, { recursive: true, maxRetries: 4 });
  }
}
