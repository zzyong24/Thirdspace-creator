/** 只收集本目录隔离实验的 JSON 结果，不采集服务器/模型原始日志。 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { arch, cpus, platform, release, totalmem } from "node:os";
import assert from "node:assert/strict";
const [logRoot, oldRoot, newRoot, output] = process.argv.slice(2);
if (!logRoot || !oldRoot || !newRoot || !output)
  throw Error("参数为实验日志目录、旧工作树、新工作树、结果 JSON 路径");
function lines(name) {
  const data = readFileSync(resolve(logRoot, name + ".log"), "utf8")
    .split(/\r?\n/)
    .filter((x) => x.startsWith("{"))
    .map((x) => JSON.parse(x));
  assert(data.length, name);
  return data;
}
function one(name) {
  const data = lines(name);
  assert.equal(data.length, 1, name);
  return data[0];
}
function blocks(engine, phase) {
  return Array.from({ length: 4 }, (_, i) => {
    const [header, ...samples] = lines(`paired-${engine}-${phase}-${i}`);
    assert.equal(header.mode, engine);
    assert.equal(header.index, i * 25);
    return { ...header, samples };
  });
}
const files = readdirSync(logRoot);
const hasFrames = files.some((f) => /^frames-(before|after)-\d+\.log$/.test(f));
const hasSoak = files.some((f) =>
  /^soak-(pi|codex)-(before|after)\.log$/.test(f),
);
// 账号页首次导航即 404，两次 GET 后只重启实验站点，不重发用户操作。
const setupFailures = files.sort().flatMap((name) => {
  const m =
    /^setup(?:-404-|404-)(next|position|frames|reload|stop|fault)-(before|after)-(\d+)(?:-(\d+))?\.log$/.exec(
      name,
    );
  if (!m) return [];
  const log = readFileSync(resolve(logRoot, name), "utf8");
  assert(log.includes("新建账号组") && log.includes("账号页 HTTP 404,404"));
  return [
    {
      group: m[1],
      version: m[2],
      block: +m[3],
      launch: Number(m[4] ?? 1),
      responses: [404, 404],
    },
  ];
});
function capture(phase) {
  return {
    pi: blocks("pi", phase),
    codex: blocks("codex", phase),
    formal: Array.from({ length: 10 }, (_, i) => one(`next-${phase}-${i}`)),
    ...(hasFrames
      ? {
          frames: Array.from({ length: 10 }, (_, i) =>
            one(`frames-${phase}-${i}`),
          ),
        }
      : {}),
    positioning: Array.from({ length: 10 }, (_, i) =>
      one(`position-${phase}-${i}`),
    ),
    authorization: [401, 403].map((status) => ({
      status,
      run: one(`auth-${phase}-${status}`),
    })),
    fault: one("fault-" + phase),
    reload: one("reload-" + phase),
    stop: one("stop-" + phase),
    feed: one("feed-" + phase),
    ui: lines("ui-" + phase),
    rich: lines("rich-" + phase),
    richwork: lines("richwork-" + phase),
    wheel: lines("wheel-" + phase),
    access: one("access-" + phase),
    service: { pi: one("chat-" + phase), codex: one("chat-codex-" + phase) },
    steady: [0, 1].map((i) => one("steady-" + phase + "-" + i)),
    ...(hasSoak
      ? {
          soak: {
            pi: one("soak-pi-" + phase),
            codex: one("soak-codex-" + phase),
          },
        }
      : {}),
    queue: one("queue-" + phase),
    schema: one("schema-" + phase),
    stream: one("stream-" + phase),
    lease: one("lease-" + phase),
  };
}
const sha = (path) =>
  createHash("sha256").update(readFileSync(path)).digest("hex");
const workerSha = (root) =>
  sha(resolve(root, "ai-worker/dist/execution-worker.cjs"));
const assembly = resolve(logRoot, "assembly-times.json");
const setupTrace = resolve(logRoot, "notfound-trace.json");
const result = {
  manifest: {
    base: "507a8df57b0c8cf6b7200ab383af961b7f50e242",
    node: process.version,
    platform: platform(),
    release: release(),
    arch: arch(),
    cpu: cpus()[0].model,
    logical: cpus().length,
    ramGiB: totalmem() / 2 ** 30,
    package: JSON.parse(readFileSync(resolve(newRoot, "frontend/package.json")))
      .dependencies.next,
    lock: sha(resolve(newRoot, "pnpm-lock.yaml")),
    worker: { before: workerSha(oldRoot), after: workerSha(newRoot) },
    model: "本地固定响应",
    codex: "0.159.3",
    endDelayMs: 550,
  },
  before: capture("before"),
  after: capture("after"),
  setupFailures,
  ...(existsSync(setupTrace) && files.includes("checkSetupV.log")
    ? {
        setupDiagnostics: {
          traceColumns: ["action", "route", "ms"],
          trace: JSON.parse(readFileSync(setupTrace, "utf8")),
          getOnly: lines("checkSetupV").map(({ checks }) =>
            checks.map(({ http, route, resp }) => ({
              http,
              route,
              responseEndMs: resp,
            })),
          ),
        },
      }
    : {}),
  reloadStop: one("reload-stop-after"),
  ready: lines("cold-final"),
  strict: lines("strict-final"),
  ...(existsSync(assembly)
    ? { assemblyDiagnostic: JSON.parse(readFileSync(assembly, "utf8")) }
    : {}),
};
const wire = JSON.stringify(result);
assert(
  !/\/Users\/|\/var\/folders|Authorization:|Bearer |[a-z]+:\/\/127\.0\.0\.1:/i.test(
    wire,
  ),
  "禁止记录路径、地址和授权信息",
);
writeFileSync(output, wire + "\n");
console.log("已保存隔离样本，共 " + Buffer.byteLength(wire) + " 字节");
