/** 为点击实验启动一个隔离的桌面服务与本地固定回复，必须在已装配且未签发的测试目录运行。 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { once } from "node:events";
import {
  writeFileSync,
  existsSync,
  lstatSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  mkdirSync,
  rmSync,
  unlinkSync,
} from "node:fs";
import { join, resolve, basename, dirname } from "node:path";
import { respond } from "../t1497/loopback.mts";
import { faultModes, sendFault } from "./faults.mjs";

const [base, id, mode = "chat"] = process.argv.slice(2);
const root = realpathSync(base);
assert.match(basename(root), /^prod-[ab]$/);
assert.match(id, /^tt-[a-z0-9-]+$/);
assert(["chat", "positioning", ...faultModes].includes(mode));
const lab = dirname(root),
  rt = join(lab, "test-" + id),
  home = join(rt, "codex");
const stopFile = join(rt, id + ".stop");
const runtime = join(root, "frontend/.next/standalone/frontend/runtime");
const dist = realpathSync(join(root, "ai-worker/dist"));
const service = resolve(import.meta.dirname, "../t1502/app-service.mjs");
const receipt = join(lab, id + "-runs.json");
assert(!existsSync(rt) && !existsSync(runtime) && !existsSync(receipt));
assert(existsSync(service) && existsSync(join(dist, "execution-worker.cjs")));
const runs = [];
const reply =
  mode === "positioning"
    ? "过去一年，你最常因哪段工作经历被人请教？请举一个你帮别人解决具体问题的例子。"
    : "48 除以 6 等于 8，每组分到 8 条素材。";
const server = createServer((req, res) => {
  if (req.url !== "/v1/responses" || req.method !== "POST")
    return res.writeHead(404).end();
  const chunks = [];
  let bytes = 0;
  req.on("data", (chunk) => {
    bytes += chunk.length;
    if (bytes > 8 * 1024 * 1024) return req.destroy();
    if (mode !== "chat") chunks.push(chunk);
  });
  req.on("end", () => {
    const row = { start: Date.now(), bytes };
    if (mode !== "chat") {
      const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const tools =
        data.input.find((t) => t.type === "additional_tools")?.tools ??
        data.tools ??
        [];
      const functions =
        tools.find((t) => t.type === "namespace" && t.name === "functions")
          ?.tools ?? tools;
      const has = (name) =>
        functions.some((t) => t.type === "function" && t.name === name);
      row.catalog = {
        positioning: has("positioning_generate"),
        publicSearch: has("material_gather"),
        paidQuery: has("everyinfra_query"),
      };
      if (faultModes.includes(mode)) {
        runs.push(row);
        return sendFault(mode, res, row, runs.length, data, functions);
      }
    }
    runs.push(row);
    res.writeHead(200, { "content-type": "text/event-stream" });
    respond(res, reply, () => {
      row.end = Date.now();
    });
  });
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const control = join(rt, "isolated-creatoros-1502");
const marker = "CreatorOS paired test 1502\n";
// 同一构建可被并行测试选中。只有独占创建成功后才记录归属，不凭相同标记或链接目标清理。
const identity = (path) =>
  lstatSync(path, { bigint: true, throwIfNoEntry: false });
function unchanged(path, original) {
  if (!original) return false;
  const current = identity(path);
  return (
    current?.dev === original.dev &&
    current.ino === original.ino &&
    current.birthtimeNs === original.birthtimeNs
  );
}
let directory, markerFile, link;
const ownsDirectory = () =>
  unchanged(rt, directory) &&
  unchanged(control, markerFile) &&
  readFileSync(control, "utf8") === marker;
const stop = () => {
  if (!ownsDirectory()) return;
  try {
    writeFileSync(stopFile, "stop", { flag: "wx" });
  } catch (err) {
    if (err.code !== "EEXIST") throw err;
  }
};
try {
  mkdirSync(rt, { mode: 0o700 });
  directory = identity(rt);
  writeFileSync(control, marker, { flag: "wx" });
  markerFile = identity(control);
  mkdirSync(home);
  writeFileSync(
    join(home, "config.toml"),
    `model_provider="loopback"
model="gpt-5.4"
[model_providers.loopback]
name="Local Test"
base_url="http://127.0.0.1:${server.address().port}/v1"
wire_api="responses"
requires_openai_auth=false
request_max_retries=0
stream_max_retries=0
`,
    { flag: "wx" },
  );
  symlinkSync(dist, runtime, process.platform === "win32" ? "junction" : "dir");
  link = identity(runtime);
  assert(link?.isSymbolicLink() && ownsDirectory(), "本轮验收资源归属已变");
  const child = spawn(process.execPath, [service, root, rt, id], {
    stdio: "inherit",
    windowsHide: true,
  });
  const closed = once(child, "close");
  const guard = setTimeout(stop, 600000);
  for (const name of ["SIGINT", "SIGTERM"]) process.once(name, stop);
  try {
    const [rc] = await closed;
    // 与 app-pair 相同，Mac 上 Next 收到测试台请求的 SIGTERM 可返回 143。
    assert(
      rc === 0 ||
        (process.platform === "darwin" &&
          rc === 143 &&
          existsSync(stopFile) &&
          existsSync(join(rt, id + ".json"))),
    );
  } finally {
    clearTimeout(guard);
    for (const name of ["SIGINT", "SIGTERM"]) process.off(name, stop);
  }
} finally {
  server.closeAllConnections();
  server.close();
  try {
    if (link) {
      assert(
        link.isSymbolicLink() &&
          unchanged(runtime, link) &&
          realpathSync(runtime) === dist,
        "本轮运行链接归属已变",
      );
      unlinkSync(runtime);
      assert(ownsDirectory(), "本轮测试目录归属已变");
      const readLocal = (suffix, prefix = "") => {
        const file = join(rt, prefix + id + suffix);
        const stat = identity(file);
        if (!stat) return null;
        assert(stat.isFile() && stat.nlink === 1n, "本轮测试文件归属已变");
        return readFileSync(file, "utf8");
      };
      const info = readLocal(".json");
      // 宿主已写入的资源计数。计时结束再读取，避免增加定时器或将路径、请求留到交付物中。
      const raw = readLocal(".jsonl", "usage-");
      let memory;
      if (info && raw) {
        const events = raw.trim().split(/\r?\n/).map(line=>JSON.parse(line));
        const first = events[0], last = events.at(-1);
        assert(first.event==="start" && first.trial===id && first.pid===JSON.parse(info).app && first.platform===process.platform);
        assert(events.every(e=>[e.rss,e.heapUsed,e.maxRSS,e.now].every(n=>Number.isSafeInteger(n)&&n>=0)));
        const before = runs.length ? events.findLast(e=>e.now<=runs[0].start) : null;
        memory = { samples:events.length, peakKiB:last.maxRSS, beforeModelKiB:before?.maxRSS??null,
          lastRss:last.rss, lastHeap:last.heapUsed };
      }
      const errors = readLocal("-diagnostic.log") ?? "";
      const codes = [
        ...new Set(
          errors.match(
            /(?:CHAT|MODEL|EXECUTION|CODEX|CREATOROS)_[A-Z_]{4,}/g,
          ) ?? [],
        ),
      ];
      writeFileSync(
        receipt,
        JSON.stringify({
          mode,
          os: process.platform,
          build: info === null ? null : JSON.parse(info).build,
          runs,
          codes,
          ...(memory ? { memory } : {}),
        }),
        { flag: "wx", mode: 0o600 },
      );
    }
  } finally {
    if (ownsDirectory())
      rmSync(rt, { recursive: true, maxRetries: 5, retryDelay: 200 });
  }
}
