// 逐采样时刻相加，再取峰值。进程错峰时不能把每个进程各自最高值相加。
// 仅统计被测服务和其后代。排除探针、测试驱动、传输中继与渲染器。
import { strict as assert } from "node:assert";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { createHash } from "node:crypto";
const { values: args } = parseArgs({
  options: Object.fromEntries(
    ["root", "label", "first", "count", "legacy-mac-timebase", "out"].map((k) => [
      k,
      { type: "string" },
    ]),
  ),
});
const { label } = args;
assert.match(label, /^[a-z][a-z0-9]{0,24}$/);
const first = Number(args.first || 0),
  count = Number(args.count);
assert(
  Number.isInteger(first) && first >= 0 && Number.isInteger(count) && count > 0 && count <= 30,
);
const q = (xs, p) => [...xs].sort((a, b) => a - b)[Math.ceil(xs.length * p) - 1];
function describe(values) {
  return { n: values.length, p50: q(values, 0.5), p95: q(values, 0.95), max: Math.max(...values) };
}
const hashes = {},
  trials = [];
function read(name) {
  const bytes = readFileSync(join(args.root, name));
  hashes[name] = createHash("sha256").update(bytes).digest("hex");
  return bytes.toString("utf8").trim();
}
const isStat = (x) => Number.isFinite(x) && x >= 0;
let platform, identity;
const legacy = args["legacy-mac-timebase"]?.split("/").map(Number);
if (legacy) assert(legacy.length === 2 && legacy.every((k) => Number.isInteger(k) && k > 0));
function aggregate(rows, meta) {
  assert(rows.length >= 2, "进程外采样不足");
  const last = new Map(),
    gaps = [];
  let prev = 0,
    peak = 0,
    peakPrivate = 0,
    processes = 0,
    legacyRows = 0;
  for (const row of rows) {
    assert(row.nodes.length && row.nodes[0].pid === meta.app);
    if (prev) {
      assert(row.now > prev);
      gaps.push(row.now - prev);
    }
    prev = row.now;
    let rss = 0,
      privateBytes = 0;
    const seen = new Set();
    for (const n of row.nodes) {
      assert(!seen.has(n.pid));
      seen.add(n.pid);
      assert([n.pid, n.rss, n.cpuMs, n.reads, n.writes, n.since].every(isStat));
      let cpu = n.cpuMs;
      if (platform === "darwin") {
        if (row.timebase) {
          assert(
            isStat(n.cpuTicks) &&
              Math.abs((n.cpuTicks * row.timebase[0]) / row.timebase[1] / 1e6 - cpu) < 0.002,
          );
        } else {
          // 首批旧 Mac 探针记录了百万计时刻度。按原机器实测 mach_timebase_info 换算。
          assert(legacy, "旧采样必须指明原机 mach_timebase_info");
          cpu = (cpu * legacy[0]) / legacy[1];
          legacyRows++;
        }
      }
      const key = n.pid + ":" + n.since;
      const old = last.get(key);
      if (old)
        assert(old.cpu <= cpu && old.reads <= n.reads && old.writes <= n.writes, "计数器回退");
      last.set(key, { cpu, reads: n.reads, writes: n.writes });
      rss += n.rss;
      if (platform === "win32") {
        assert(isStat(n.privateRSS));
        privateBytes += n.privateRSS;
      }
    }
    peak = Math.max(peak, rss);
    peakPrivate = Math.max(peakPrivate, privateBytes);
    processes = Math.max(processes, row.nodes.length);
  }
  const sum = (k) => [...last.values()].reduce((total, v) => total + v[k], 0);
  return {
    samples: rows.length,
    processes,
    distinct: last.size,
    legacyRows,
    firstDelayMs: rows[0].now - Date.parse(meta.started),
    intervalMedian: q(gaps, 0.5),
    intervalMax: Math.max(...gaps),
    sampledPeakRssMiB: peak / (1024 * 1024),
    ...(platform === "win32" ? { sampledPeakPrivateMiB: peakPrivate / (1024 * 1024) } : {}),
    cpuMs: sum("cpu"),
    readMiB: sum("reads") / (1024 * 1024),
    writeMiB: sum("writes") / (1024 * 1024),
  };
}
for (let i = first; i < first + count; i++) {
  const trial = label + "x" + i,
    mark = "pair-" + trial;
  const start = JSON.parse(read(mark + ".ready.json")),
    closed = JSON.parse(read(mark + ".closed.json"));
  assert.deepEqual(start.states, closed.states);
  assert(start.launch === i && start.trial === trial && closed.trial === trial && !closed.error);
  assert.deepEqual(closed.exits.map((e) => e.key).sort(), ["A", "B"]);
  assert(closed.exits.every((e) => e.code === 0 || e.code === 143 || e.signal === "SIGTERM"));
  const { A, B } = start.states;
  assert(
    A.snapshot === B.snapshot &&
      A.seedHash === B.seedHash &&
      A.build !== B.build &&
      A.platform === B.platform &&
      A.revision !== B.revision,
  );
  platform ??= A.platform;
  assert.equal(platform, A.platform);
  const current = {
    snapshot: A.snapshot,
    seedHash: A.seedHash,
    A: A.revision,
    B: B.revision,
    buildA: A.build,
    buildB: B.build,
  };
  identity ??= current;
  assert.deepEqual(identity, current);
  const all = read(mark + ".tree.jsonl")
    .split(/\r?\n/)
    .map((s) => JSON.parse(s));
  assert(all.every((x) => x.trial === trial && (x.key === "A" || x.key === "B")));
  trials.push({
    launch: i,
    order: start.order,
    A: aggregate(
      all.filter((x) => x.key === "A"),
      A,
    ),
    B: aggregate(
      all.filter((x) => x.key === "B"),
      B,
    ),
  });
}
function compare(list) {
  const metrics = {};
  for (const field of Object.keys(list[0].A)) {
    const A = describe(list.map((t) => t.A[field])),
      B = describe(list.map((t) => t.B[field]));
    metrics[field] = { A, B, deltaP50: B.p50 - A.p50, deltaP95: B.p95 - A.p95 };
  }
  return metrics;
}
const launchGroups = {};
for (const name of ["cold", "hot"]) {
  const list = trials.filter((t) => (name === "cold" ? t.launch < 20 : t.launch >= 20));
  if (list.length) launchGroups[name] = compare(list);
}
const result = {
  label,
  platform,
  identity,
  hashes,
  legacy,
  launchGroups,
  trials,
  notes: [
    "每秒采样，未捕捉到的短峰或短进程不计。服务进程自身的累计峰值另由进程内探针核对。",
    "进程树 RSS 按同一时刻观测值求和，可能重复计入共享页。热轮计入整次启动及预热，各次操作数见配对表。",
    platform === "win32"
      ? "Windows PerfProc 的 I/O 含设备和网络流量，按累计字节计。"
      : "Mac 的读写为系统磁盘 I/O 字节。",
  ],
};
writeFileSync(args.out, JSON.stringify(result, null, 2) + "\n", { flag: "wx" });
console.log("TREE_STATS", platform, label, trials.length);
