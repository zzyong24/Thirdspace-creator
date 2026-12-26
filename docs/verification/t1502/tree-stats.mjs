// 逐采样时刻相加，再取峰值。进程错峰时不能把每个进程各自最高值相加。
// 仅统计被测服务和其后代。排除探针、测试驱动、传输中继与渲染器。
// node tree-stats.mjs --root lab --label mf --a test-msa6 --b test-msb6 --count 23 --legacy-mac-timebase 125/3 --out mf-page-tree.json
import { strict as assert } from "node:assert";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { createHash } from "node:crypto";
const q = (xs, p) => [...xs].sort((a, b) => a - b)[Math.ceil(xs.length * p) - 1];
function describe(values) {
  return { n: values.length, p50: q(values, 0.5), p95: q(values, 0.95), max: Math.max(...values) };
}
const isStat = (x) => Number.isFinite(x) && x >= 0;
function aggregate(rows, meta, platform, legacy) {
  assert(rows.length >= 2, "进程外采样不足");
  const last = new Map(),
    gaps = [];
  let prev = 0,
    peak = 0,
    peakPrivate = 0,
    processes = 0,
    legacyRows = 0;
  for (const row of rows) {
    assert(isStat(row.now) && row.nodes.length && row.nodes[0].pid === meta.app);
    assert.equal(row.nodes[0].since, rows[0].nodes[0].since, "服务进程身份变化");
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
    firstAtMs: rows[0].now,
    lastAtMs: rows.at(-1).now,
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

// 一秒采一次，保留实际首末偏差。退出事件早于系统回收进程时，尾差可能略为负值。
const limitMs = 2000;
export function sampleCoverage(trials) {
  const windows = [];
  for (const t of trials) {
    for (const key of ["A", "B"]) {
      const { firstAtMs, lastAtMs, intervalMax, samples } = t[key];
      const { started, exitAtMs } = t.boundaries[key];
      const firstDelayMs = firstAtMs - Date.parse(started);
      assert([firstAtMs, lastAtMs, intervalMax].every(isStat) && Number.isFinite(firstDelayMs));
      assert(lastAtMs > firstAtMs && samples >= 2 && intervalMax > 0);
      assert(lastAtMs - firstAtMs <= (samples - 1) * intervalMax);
      const tailMs = exitAtMs == null ? null : exitAtMs - lastAtMs;
      const status = tailMs === null ? "unverified"
        : Math.max(Math.abs(firstDelayMs), Math.abs(tailMs), intervalMax) > limitMs ? "partial" : "observed";
      windows.push({ launch: t.launch, key, samples, firstDelayMs, tailMs, intervalMax, status });
    }
  }
  const coverage = { limitMs, windows };
  for (const name of ["cold", "hot"]) {
    const set = windows.filter(r => (r.launch < 20) === (name === "cold"));
    if (!set.length) continue;
    coverage[name] = {
      expectedPairs: set.length / 2,
      observedPairs: set.length / 2 - new Set(set.filter(r => r.status !== "observed").map(r => r.launch)).size,
    };
  }
  return coverage;
}

function compare(list) {
  const metrics = {};
  for (const field of Object.keys(list[0].A)) {
    if (field === "firstAtMs" || field === "lastAtMs") continue;
    const A = describe(list.map((t) => t.A[field])),
      B = describe(list.map((t) => t.B[field]));
    metrics[field] = { A, B, deltaP50: B.p50 - A.p50, deltaP95: B.p95 - A.p95 };
  }
  return metrics;
}

// --a / --b 与 service-stats 相同。缺少使用记录时只能保留原始观测，不把前两次采样当整轮。
export function reviewTree(args, load = readFileSync) {
  const { label, a, b } = args;
  assert.match(label, /^[a-z][a-z0-9]{0,24}$/);
  const first = Number(args.first ?? 0), count = Number(args.count);
  assert(Number.isInteger(first) && first >= 0 && Number.isInteger(count) && count > 0 && count <= 30);
  const bindUsage = a !== undefined || b !== undefined;
  if (bindUsage) {
    assert.match(a, /^test-[mw]sa\d*$/);
    assert.match(b, /^test-[mw]sb\d*$/);
    assert.equal(a[5], b[5]);
  }
  const legacy = args["legacy-mac-timebase"]?.split("/").map(Number);
  if (legacy) assert(legacy.length === 2 && legacy.every((k) => Number.isInteger(k) && k > 0));
  const hashes = {}, trials = [];
  function read(name) {
    const bytes = load(join(args.root, name));
    hashes[name] = createHash("sha256").update(bytes).digest("hex");
    return bytes.toString("utf8").trim();
  }
  let platform, identity, priorEnd = 0;
  for (let i = first; i < first + count; i++) {
    const trial = label + "x" + i, mark = "pair-" + trial;
    const start = JSON.parse(read(mark + ".ready.json"));
    const closed = JSON.parse(read(mark + ".closed.json"));
    const order = i % 2 ? "BA" : "AB";
    assert.deepEqual(start.states, closed.states);
    for (const s of [start, closed]) {
      assert(s.launch === i && s.trial === trial && s.order === order && !s.error, trial + " 启动编号或顺序不符");
    }
    assert.equal(closed.exits.map(e => e.key).join(""), order);
    assert(closed.exits.every(e => (e.signal === null && [0,143].includes(e.code)) ||
      (e.code === null && e.signal === "SIGTERM")));
    const { A, B } = start.states;
    assert(A.snapshot === B.snapshot && A.seedHash === B.seedHash && A.build !== B.build &&
      A.platform === B.platform && A.revision !== B.revision && A.app !== B.app);
    platform ??= A.platform;
    assert.equal(platform, A.platform);
    assert(["win32", "darwin"].includes(platform));
    if (bindUsage) assert.equal(platform, a[5] === "m" ? "darwin" : "win32");
    const current = { snapshot:A.snapshot, seedHash:A.seedHash, A:A.revision, B:B.revision,
      buildA:A.build, buildB:B.build };
    identity ??= current;
    assert.deepEqual(identity, current);
    const initial = start.states[order[0]], following = start.states[order[1]];
    assert(Date.parse(initial.started) >= priorEnd, trial + " 与上轮重叠");
    assert(Date.parse(initial.started) + initial.startupMs <= Date.parse(following.started), trial + " 实际启动顺序不符");
    const all = read(mark + ".tree.jsonl").split(/\r?\n/).map(s => JSON.parse(s));
    assert(all.every(x => x.trial === trial && (x.key === "A" || x.key === "B")));
    const t = { trial, launch:i, order, boundaries:{} };
    for (const key of ["A", "B"]) {
      const meta = start.states[key];
      t[key] = aggregate(all.filter(x => x.key === key), meta, platform, legacy);
      const times = t.boundaries[key] = { app:meta.app, started:meta.started };
      if (bindUsage) {
        const usage = read((key === "A" ? a : b) + "/usage-" + trial + ".jsonl");
        const begin = JSON.parse(usage.slice(0, usage.indexOf("\n")));
        const end = JSON.parse(usage.slice(usage.lastIndexOf("\n") + 1));
        for (const r of [begin,end]) {
          assert(r.trial === trial && r.pid === meta.app && r.platform === platform && isStat(r.now),
            trial + " " + key + " 进程身份不符");
        }
        const ready = Date.parse(meta.started) + meta.startupMs;
        assert(begin.event === "start" && begin.now >= Date.parse(meta.started) && begin.now <= ready);
        assert(end.event === "exit" && end.now >= ready && isStat(end.elapsed));
        times.exitAtMs = end.now;
        times.elapsedMs = end.elapsed;
        priorEnd = Math.max(priorEnd, end.now);
      }
    }
    trials.push(t);
  }
  const coverage = sampleCoverage(trials);
  const launchGroups = {};
  for (const name of ["cold", "hot"]) {
    const group = coverage[name];
    if (!group) continue;
    const list = trials.filter(t => (t.launch < 20) === (name === "cold"));
    launchGroups[name] = group.observedPairs === group.expectedPairs ? compare(list) : null;
  }
  return {
    label, platform, identity, hashes, legacy, launchGroups, trials, coverage,
    notes: [
      "每秒采样，未捕捉到的短峰或短进程不计。服务进程自身的累计峰值另由进程内探针核对。",
      "首差为启动至首次采样，尾差为退出事件减末次采样。首尾偏差绝对值或内部间隔超过 2000 毫秒时仅保留分轮数据。",
      "进程树 RSS 按同一时刻观测值求和，可能重复计入共享页。热轮计入整次启动及预热，各次操作数见配对表。",
      platform === "win32" ? "Windows PerfProc 的 I/O 含设备和网络流量，按累计字节计。" : "Mac 的读写为系统磁盘 I/O 字节。",
      ...(!bindUsage ? ["未提供 --a 和 --b，无法核实进程退出时刻，未汇总整轮资源。"] : []),
    ],
  };
}

if (import.meta.main) {
  const names = ["root", "label", "first", "count", "legacy-mac-timebase", "a", "b", "out"];
  const { values: args } = parseArgs({ options: Object.fromEntries(names.map(k => [k, { type: "string" }])) });
  const result = reviewTree(args);
  writeFileSync(args.out, JSON.stringify(result, null, 2) + "\n", { flag: "wx" });
  console.log("TREE_STATS", result.platform, result.label, result.trials.length,
    "未覆盖窗口", result.coverage.windows.filter(w => w.status !== "observed").length);
}
