// 连续运行已冻结的 A/B 模块。每一步等前一对进程退出，不允许跳过失败样本或重写输出。
import { strict as assert } from "node:assert";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { existsSync, closeSync, openSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
const { values: opts } = parseArgs({
  options: {
    ...Object.fromEntries(
      ["base", "candidate", "runner", "out", "baseline", "revision", "prefix", "from", "until"].map(
        (name) => [name, { type: "string" }],
      ),
    ),
    print: { type: "boolean" },
  },
});
const jobs = [
  ["a20-first", "assetbench", 20000, "^assets-first-"],
  ["a20-full", "assetbench", 20000, "^assets-full-"],
  ["a5-first", "assetbench", 5000, "^assets-first-"],
  ["a5-full", "assetbench", 5000, "^assets-full-"],
  ["a1", "assetbench", 1000],
  ["a200", "assetbench", 200],
  ["a26", "assetbench", 26],
  ["a0", "assetbench", 0],
  ["author", "authorbench", 0],
  ["project", "projectbench", 100],
  ["discover", "discoverybench", 0],
  ["deliver", "deliverbench", 0],
];
const first = opts.from ? jobs.findIndex(([id]) => id === opts.from) : 0;
const last = opts.until ? jobs.findIndex(([id]) => id === opts.until) : jobs.length - 1;
assert(first >= 0 && last >= first);
const base = realpathSync(opts.base),
  candidate = realpathSync(opts.candidate);
const out = realpathSync(opts.out);
assert.notEqual(base, candidate);
assert.match(opts.prefix, /^[a-z][a-z0-9-]{0,24}$/);
assert.match(opts.baseline, /^[0-9a-f]{40}$/);
assert.match(opts.revision, /^[0-9a-f]{40}$/);
assert.notEqual(opts.baseline, opts.revision);
const runner = realpathSync(join(opts.runner || import.meta.dirname, "paired.mjs"));
for (const [id, name, size, filter] of jobs.slice(first, last + 1)) {
  const path = join(out, opts.prefix + "-" + id);
  const input = path + ".jsonl";
  const argv = [
    runner,
    "--base",
    base,
    "--candidate",
    candidate,
    "--name",
    name,
    "--size",
    String(size),
    "--out",
    input,
    "--runs",
    "100",
    "--launches",
    "3",
    "--cold",
    "20",
    "--warm",
    "2",
    "--gc",
    "each",
    "--baseline",
    opts.baseline,
    "--revision",
    opts.revision,
  ];
  if (filter) argv.push("--only", filter);
  if (opts.print) {
    console.log(JSON.stringify(argv));
    continue;
  }
  assert(
    !existsSync(input) && !existsSync(input + "-home-A") && !existsSync(input + "-home-B"),
    "已有数据 " + id,
  );
  const log = path + ".log";
  const fd = openSync(log, "wx", 0o600);
  console.log("START", id, new Date().toISOString());
  try {
    const task = spawn(process.execPath, argv, { stdio: ["ignore", fd, fd], windowsHide: true });
    const [code, signal] = await once(task, "close");
    assert.equal(signal, null);
    assert.equal(code, 0, "请核对日志 " + id);
  } finally {
    closeSync(fd);
  }
  const evidence = readFileSync(log, "utf8");
  assert(evidence.includes("PAIRS_DONE " + name + " 100 20"));
  const [header, ...rows] = readFileSync(input, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert(
    header.platform === process.platform &&
      header.baseline === opts.baseline &&
      header.revision === opts.revision,
  );
  assert(rows.every((r) => !r.failed && r.A?.hash && r.A?.hash === r.B?.hash));
  const unique = new Set(rows.map((r) => r.id));
  assert(unique.size > 0 && unique.size * 126 === rows.length);
  if (name === "projectbench") assert.equal(evidence.split("PROJECT_BEHAVIOR").length - 1, 46);
  console.log("DONE", id, rows.length, new Date().toISOString());
}
