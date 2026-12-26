// node summarize-pairs.mjs --format module|gallery --in 样本.jsonl --out 统计.json
// 每个平台、文件独立统计。UI 可加 --platform win32 --expected-pairs 100 --require-search --warm-per-launch 2。
// 原始记录无完成标志。计划量用于检查整个尾部丢失，进程正常退出仍需核对外层运行记录。
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";

// 一次解析一个只读文件，保留物理行号以便定位中断和半对。
const strings = ["format", "in", "out", "platform", "expected-pairs", "warm-per-launch"];
const { values: args, tokens } = parseArgs({ tokens: true, options: {
  ...Object.fromEntries(strings.map(k => [k, { type: "string" }])),
  "require-search": { type: "boolean" },
} });
assert.equal(tokens.length, Object.keys(args).length, "每个参数只传一次，多个文件分别统计");
const { format, platform } = args;
const gallery = format === "gallery";
assert((gallery || format === "module") && args.in && args.out, "需传 --format module|gallery --in 文件 --out 新文件");
const natural = x => Number.isSafeInteger(x) && x >= 0;
const finite = x => Number.isFinite(x) && x >= 0;
const text = x => typeof x === "string" && x.length > 0;
const object = x => x && typeof x === "object" && !Array.isArray(x);
const select = (rows, fn) => {
  const groups = new Map();
  for (const row of rows) {
    const key = fn(row);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return groups;
};
const expected = args["expected-pairs"] === undefined ? undefined : Number(args["expected-pairs"]);
const warm = args["warm-per-launch"] === undefined ? undefined : Number(args["warm-per-launch"]);
assert(expected === undefined || (natural(expected) && expected > 0), "期望对数须为正整数");
assert(warm === undefined || (gallery && natural(warm)), "--warm-per-launch 仅用于页面，须为非负整数");
assert(gallery || !args["require-search"], "--require-search 仅用于页面");
assert(platform === undefined || ["darwin", "win32", "linux"].includes(platform), "平台参数有误");

const raw = readFileSync(args.in);
const issues = [], warnings = [];
const issue = (code, details = {}) => issues.push({ code, ...details });
const counts = { rows: 0, failed: 0, malformed: 0, duplicates: 0, missingSides: 0, missingPairs: 0, missingPaths: 0,
  hashMismatch: 0, orderMismatch: 0, invalidCards: 0, warm: 0, cold: 0, hot: 0, invalidPairs: 0 };
const rows = [];
for (const [i, line] of raw.toString("utf8").replace(/^\uFEFF/, "").trimEnd().split(/\r?\n/).entries()) {
  try {
    const row = JSON.parse(line);
    if (!object(row)) throw Error();
    rows.push({ line: i + 1, row });
  } catch {
    counts.malformed++;
    issue("malformed-json", { line: i + 1 });
  }
}
const header = !gallery && rows[0]?.row.name ? rows.shift().row : null;
const schedule = header && [header.runs, header.launches, header.cold, header.warm].every(natural)
  && header.runs + header.cold > 0
  && (header.runs ? header.launches > 0 && header.launches <= header.runs : header.launches === 0);
if (!gallery && !schedule) issue("invalid-module-header");
if (gallery && !expected) warnings.push("未提供计划对数，无法检出首尾整对缺失");
const unique = xs => [...new Set(xs.filter(text))];
const platforms = unique([platform, header?.platform, ...rows.map(x => x.row.platform)]);
const renderers = unique(rows.map(x => x.row.renderer));
if (platforms.length > 1 || renderers.length > 1) issue("mixed-platform", { platforms, renderers });
if (!platforms.length) warnings.push("原始数据未注明服务平台，未根据统计机推断");
if (gallery && !renderers.length) warnings.push("原始数据未注明渲染器平台");

let filter;
if (header?.only) {
  try { filter = new RegExp(header.only); }
  catch { issue("invalid-filter"); }
}
// 模块一行一对，页面一行一端。使用同一结构检查身份、顺序和缺失。
const slots = new Map();
const identity = ({ id, search, phase, launch, pair }) => ({ id, search, phase, launch, pair });
const pathKey = ({ id, search }) => JSON.stringify([id, search]);
const slotKey = x => JSON.stringify(identity(x));
function flag(slot, code, details) {
  slot.valid = false;
  issue(code, { ...identity(slot), lines: slot.lines, ...details });
}
for (const { row, line } of rows) {
  counts.rows++;
  const failed = Boolean(row.failed || row.error || row.phase === "failed" || (gallery && row.data?.valid === false));
  if (failed) {
    counts.failed++;
    issue("failed-record", { line, variant: row.key ?? row.variant, stage: row.stage, error: String(row.error ?? "").slice(0, 500) });
  }
  const { launch, pair, order } = row;
  const search = gallery ? row.search : undefined;
  const id = row.id ?? (gallery ? (search ? "gallery-search" : "gallery-open") : undefined);
  const phase = row.samplePhase ?? row.phase;
  if (!text(id) || !natural(launch) || !Number.isSafeInteger(pair) || !["warm","hot","cold"].includes(phase)
    || (phase !== "warm" && pair < 0) || (gallery && (typeof search !== "boolean" || !["A","B"].includes(row.key)))) {
    if (!failed) issue("invalid-identity", { line });
    continue;
  }
  const key = slotKey({ id, search, phase, launch, pair });
  if (!slots.has(key)) slots.set(key, { id, search, phase, launch, pair, order, lines: [], orderRead: "", valid: true });
  const slot = slots.get(key);
  slot.lines.push(line);
  if (failed) slot.valid = false;
  if (slot.order !== order) flag(slot, "conflicting-order");
  const sides = gallery ? [row.key] : Object.keys(row).filter(k => k === "A" || k === "B");
  if ((!gallery && slot.lines.length > 1) || sides.some(k => Object.hasOwn(slot, k))) {
    counts.duplicates++;
    flag(slot, "duplicate", { line });
    continue;
  }
  for (const side of sides) {
    slot.orderRead += side;
    slot[side] = gallery ? row : row[side];
  }
}
if (!slots.size) issue("no-pairs");
const cases = [...select(slots.values(), x => x.id).keys()];

// paired.mjs 将冷启动放在前面，热样本全局编号，预热为每次启动各自的负编号。
function inSchedule({ phase, launch, pair }) {
  const { cold, runs, launches, warm } = header;
  if (phase === "cold") return launch < cold && pair === launch;
  const i = launch - cold;
  if (i < 0 || i >= launches) return false;
  if (phase === "warm") return pair >= -warm && pair < 0;
  const start = j => Math.floor(runs / launches) * j + Math.min(j, runs % launches);
  return pair >= start(i) && pair < start(i + 1);
}

const sha = x => typeof x === "string" && /^[0-9a-f]{64}$/.test(x);
const validMemory = x => Array.isArray(x) && [3,5].includes(x.length) && x.every(finite);
function validateModule(slot) {
  if (schedule && !inSchedule(slot)) flag(slot, "outside-schedule");
  if (filter && !filter.test(slot.id)) flag(slot, "outside-filter");
  for (const key of ["A","B"]) {
    const data = slot[key];
    if (!finite(data.ms) || !finite(data.cpu) || !validMemory(data.initial) || !validMemory(data.end)
      || data.initial.length !== data.end.length || !sha(data.hash)) flag(slot, "invalid-measurement", { key });
  }
  if (sha(slot.A.hash) && sha(slot.B.hash) && slot.A.hash !== slot.B.hash) {
    counts.hashMismatch++;
    flag(slot, "hash-mismatch");
  }
}

function validCard(d, search) {
  return d?.valid === true && d.done === true && d.trusted === true && d.verified === true
    && d.interactive === true && !d.timedOut && d.errors === 0 && d.visible === "visible"
    && d.cardCount === (search ? 1 : 24) && d.width > 0 && d.height > 0 && d.documentWidth <= d.width + 1
    && d.ms > 0 && d.visibleMs > 0 && d.frameAfter >= d.ms && finite(d.actionMs)
    && Math.abs(d.visibleMs - d.inputDelay - d.frameAfter) <= 0.002
    && ["ms","inputDelay","visibleMs","frameAfter","width","height","documentWidth","frames","gaps50","maxGap",
      "overBudget","requests","transferred","routeCount","routeBytes","decoded"].every(k => finite(d[k]));
}

function validateGallery(slot) {
  const { A, B } = slot;
  for (const key of ["A","B"]) {
    if (slot[key] && !validCard(slot[key].data, slot.search)) {
      counts.invalidCards++;
      flag(slot, "invalid-card", { key, cards: slot[key].data?.cardCount });
    }
  }
  if (!A || !B) return;
  if (A.data?.width !== B.data?.width || A.data?.height !== B.data?.height) flag(slot, "viewport-mismatch");
  if (!sha(A.seedHash) || A.seedHash !== B.seedHash || !A.snapshot || A.snapshot !== B.snapshot)
    flag(slot, "fixture-mismatch");
  if (["origin","build","revision"].some(k => !text(A[k]) || !text(B[k]) || A[k] === B[k]))
    flag(slot, "invalid-comparison");
}

for (const slot of slots.values()) {
  if (gallery) validateGallery(slot);
  const missing = ["A","B"].filter(k => !object(slot[k]));
  if (missing.length) {
    counts.missingSides += missing.length;
    flag(slot, "missing-side", { missing });
    continue;
  }
  const wanted = (slot.pair + (gallery ? 0 : cases.indexOf(slot.id))) % 2 ? "BA" : "AB";
  if (slot.order !== wanted || slot.orderRead !== wanted) {
    counts.orderMismatch++;
    flag(slot, "order-mismatch", { wanted, declared: slot.order, read: slot.orderRead });
  }
  if (!gallery) validateModule(slot);
}

const pathGroups = select(slots.values(), pathKey);
const fixtures = gallery ? {} : undefined;
if (gallery) {
  for (const key of ["A","B"]) {
    const records = rows.map(x => x.row).filter(r => r.key === key);
    const revisions = unique(records.map(r => r.revision));
    fixtures[key] = { revisions, builds: unique(records.map(r => r.build)) };
    if (revisions.length > 1) issue("mixed-revisions", { key });
  }
  fixtures.seedHashes = unique(rows.map(x => x.row.seedHash));
  fixtures.viewports = unique(rows.filter(x => x.row.data).map(({ row: { data } }) => data.width + "x" + data.height));
  if (fixtures.seedHashes.length > 1) issue("mixed-fixtures");
  if (fixtures.viewports.length > 1) issue("mixed-viewports");
  if (args["require-search"] || [...slots.values()].some(s => s.search)) {
    const rounds = select(slots.values(), s => JSON.stringify([s.phase, s.launch, s.pair]));
    for (const [round, parts] of rounds) {
      if (parts.length !== 2 || parts[0].search === parts[1].search) {
        counts.missingPaths++;
        issue("missing-gallery-path", { round });
      }
    }
  }
}
const cohorts = [];
for (const group of pathGroups.values()) {
  const { id, search } = group[0];
  const observed = group.filter(s => s.phase !== "warm").length;
  if (expected !== undefined && observed !== expected) issue("expected-pairs", { id, search, expected, observed });
  const phases = select(group, x => x.phase);
  if (schedule) {
    const plan = { cold: header.cold, hot: header.runs, warm: header.warm * header.launches };
    for (const [phase, target] of Object.entries(plan)) {
      const actual = phases.get(phase)?.length ?? 0;
      counts.missingPairs += Math.max(target - actual, 0);
      if (target !== actual) issue("missing-or-extra-pairs", { id, phase, expected: target, observed: actual });
    }
  } else if (gallery) {
    if (expected) counts.missingPairs += Math.max(expected - observed, 0);
    for (const [launch, batch] of select(group, s => s.launch)) {
      const preheat = batch.filter(s => s.phase === "warm").length;
      if (warm !== undefined && batch.some(s => s.phase === "hot") && preheat !== warm) {
        counts.missingPairs += Math.max(warm - preheat, 0);
        issue("warm-count", { id, search, launch, expected: warm, observed: preheat });
      }
      for (const [phase, items] of select(batch, s => s.phase)) {
        if (items.some((s,i) => i && s.pair !== items[i-1].pair + 1))
          issue("nonconsecutive-pairs", { id, search, phase, launch });
      }
    }
  }
  for (const [launch, batch] of select(group, s => s.launch)) {
    const first = batch.findIndex(s => s.phase === "hot");
    if (first >= 0 && batch.slice(first).some(s => s.phase === "warm")) issue("late-warmup", { id, search, launch });
  }
  for (const [phase, items] of phases) {
    const n = items.filter(s => s.valid).length;
    counts[phase] += n;
    counts.invalidPairs += items.length - n;
    const launches = [...select(items, x => x.launch)].map(([launch, batch]) => ({ launch, pairs: batch.length }));
    cohorts.push({ items, path: { id, search, phase, n, observed: items.length, invalid: items.length - n, launches } });
  }
}
if (!counts.hot && !counts.cold) issue("no-measured-pairs");

// 内存以 KiB 记录。maxRSS 为整个进程至本次结束的累计峰值，fs 为内核计数差，无字节换算。
function moduleMetrics(data) {
  const { ms, cpu, initial: a, end: b } = data;
  const out = { ms, cpu, rssStartKiB: a[0], rssEndKiB: b[0], heapStartKiB: a[1],
    heapEndKiB: b[1], maxRSSKiB: b[2] };
  if (b.length === 5) {
    out.fsRead = b[3] - a[3];
    out.fsWrite = b[4] - a[4];
  }
  function visit(value, prefix) {
    if (Number.isFinite(value)) out[prefix] = value;
    else if (object(value)) for (const [k, v] of Object.entries(value)) visit(v, prefix + "." + k);
  }
  visit(data.extra, "extra");
  return out;
}

const uiFields = [
  "visibleMs", "actionMs", "ms", "inputDelay", "first", "loading", "url", "actionable", "frameAfter",
  "frames", "maxGap", "gaps50", "overBudget", "long", "longTotal", "longMax", "errors", "cardCount", "dom",
  "requests", "transferred", "dispatch", "earlierRouteCount", "routeCount", "routeBytes", "decoded", "sent",
  "firstByte", "routeEnd", "LayoutDurationMs", "RecalcStyleDurationMs", "TaskDurationMs", "ScriptDurationMs",
  "ThreadTimeMs", "ProcessTimeMs", "heapStart", "heapEnd",
];
function galleryMetrics({ data }) {
  return Object.fromEntries(uiFields.map(k => [k, k.startsWith("long") && !data.supportsLongTask ? undefined : data[k]]));
}

// 空缺的 API 调用计数等于零。未采集的可选浏览器指标保持空缺，覆盖不全时不做比值。
function columns(items) {
  const extract = gallery ? galleryMetrics : moduleMetrics;
  const A = items.map(s => extract(s.A)), B = items.map(s => extract(s.B));
  const names = new Set([...A, ...B].flatMap(Object.keys));
  const values = (side, vectors, name) => vectors.map((v, i) =>
    v[name] ?? (name.startsWith("extra.calls.") && object(items[i][side].extra?.calls) ? 0 : undefined));
  return [...names].map(name => ({ name, A: values("A", A, name), B: values("B", B, name) }));
}

const repetitions = 10000, seed = 0x15021502;
const quantiles = ["p50","p95","max"];
const compare = (a,b) => a-b;
const ratio = (a,b) => a >= 0 && b > 0 && Number.isFinite(a/b) ? a/b : null;
function describe(xs) {
  const sorted = xs.filter(Number.isFinite).sort(compare), n = sorted.length;
  if (!n) return null;
  return { n, p50: sorted[Math.ceil(n/2)-1], p95: sorted[Math.ceil(0.95*n)-1], max: sorted[n-1] };
}
function point({ A, B }) {
  const a = describe(A), b = describe(B);
  const n = A.filter((v,i) => Number.isFinite(v) && Number.isFinite(B[i])).length;
  return { n, A: a, B: b,
    ratio: n === A.length ? Object.fromEntries(quantiles.map(k => [k, ratio(a[k], b[k])])) : null };
}

// 按原始样本值预排序一次。每次重采样直接按索引出现次数查找最近秩，等价于展开后重排。
function ranked(values) {
  return values.map((v,i) => ({ v,i })).sort((a,b) => a.v - b.v);
}
function weighted(sorted, weights, out) {
  const n = sorted.length, mid = Math.ceil(n/2), high = Math.ceil(0.95*n);
  let count = 0;
  for (const { v, i } of sorted) {
    const next = count + weights[i];
    if (count < mid && next >= mid) out[0] = v;
    if (count < high && next >= high) out[1] = v;
    if (next === n) { out[2] = v; return; }
    count = next;
  }
}

function intervals(items, vectors, result) {
  const indices = items.map((_,i) => i);
  // 冷测的一次独立启动就是一个样本。按启动分层将使区间退化成点。
  const strata = items[0].phase === "cold"
    ? [indices] : [...select(indices, i => items[i].launch).values()];
  const weights = new Uint32Array(items.length);
  let state = seed;
  function random() {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4294967296;
  }
  const active = [];
  for (const { name, A, B } of vectors) {
    const stat = result[name];
    if (!stat.ratio) continue;
    stat.ci95 = {};
    stat.undefinedDraws = {};
    if (A.every(x => x === A[0]) && B.every(x => x === B[0])) {
      for (const k of quantiles) {
        const r = stat.ratio[k];
        stat.ci95[k] = r === null ? null : [r,r];
        if (r === null) stat.undefinedDraws[k] = repetitions;
      }
    } else {
      active.push({ stat, a: ranked(A), b: ranked(B), samples: quantiles.map(() => new Float64Array(repetitions)) });
    }
  }
  const qa = [], qb = [];
  for (let draw = 0; draw < repetitions && active.length; draw++) {
    weights.fill(0);
    for (const ids of strata) {
      for (let i = 0; i < ids.length; i++) weights[ids[Math.floor(random()*ids.length)]]++;
    }
    for (const { stat, a, b, samples } of active) {
      weighted(a, weights, qa);
      weighted(b, weights, qb);
      for (let j = 0; j < quantiles.length; j++) {
        const r = ratio(qa[j], qb[j]);
        if (r !== null) samples[j][draw] = r;
        else {
          const k = quantiles[j];
          stat.undefinedDraws[k] = (stat.undefinedDraws[k] ?? 0) + 1;
        }
      }
    }
  }
  for (const { stat, samples } of active) {
    for (const [j,k] of quantiles.entries()) {
      if (stat.undefinedDraws[k] || stat.ratio[k] === null) stat.ci95[k] = null;
      else {
        const sorted = samples[j].sort();
        stat.ci95[k] = [sorted[Math.ceil(0.025*repetitions)-1], sorted[Math.ceil(0.975*repetitions)-1]];
      }
    }
  }
}

function summary(items, bootstrap) {
  const vectors = columns(items);
  const result = Object.fromEntries(vectors.map(v => [v.name, point(v)]));
  if (bootstrap) intervals(items, vectors, result);
  return result;
}

const valid = issues.length === 0;
const paths = cohorts.map(({ path, items }) => {
  if (!valid || path.phase === "warm") return path;
  path.fixedStrata = path.phase === "cold" ? items.length === 1 : path.launches.every(x => x.pairs === 1);
  path.metrics = summary(items, true);
  path.byOrder = {};
  for (const order of ["AB","BA"]) {
    const ordered = items.filter(x => x.order === order);
    path.byOrder[order] = { n: ordered.length, metrics: summary(ordered, false) };
  }
  return path;
});
if (!valid) warnings.push("记录不完整或核验失败，保留问题和计数，不汇总幸存样本");
if (paths.some(p => p.fixedStrata)) warnings.push("部分路径每次启动只有一对，分层区间退化为点值，无法反映启动间波动");
const output = {
  format, valid, status: valid ? "valid" : "invalid", platform: platforms[0] ?? "unknown", renderer: gallery ? renderers[0] ?? "unknown" : undefined,
  fixtures, inputSha256: createHash("sha256").update(raw).digest("hex"), header,
  plan: { expectedPairs: expected, warmPerLaunch: warm, requireSearch: args["require-search"] },
  method: {
    quantile: "nearest rank", ratio: "A 分位数除以 B 同一分位数，分母为零时为空",
    completeness: "按已出现的路径核对计划量。正常退出仍需核对运行记录，单靠样本无法证明最后一步已关闭",
    repetitions, seed, random: "xorshift32", ci95: "热测按 launch 分层，冷测重抽独立启动。同一索引配对有放回抽样，百分位区间。任一抽样比值未定义时区间为空",
    coverage: "n 统计有效对。可选指标缺失时分别列 A、B 覆盖数，不计算比值。预热不进入分位数",
    units: gallery ? "耗时为 ms，传输、解码和 JS 堆为字节。CPU 和堆仅反映对应渲染器" :
      "耗时与进程 CPU 为 ms，内存为 KiB，maxRSS 为进程累计峰值，fs 为本次内核计数差",
  },
  counts, issues, warnings, paths,
};
writeFileSync(args.out, JSON.stringify(output, null, 2) + "\n", { flag: "wx" });
console.log(JSON.stringify({ valid, counts, issues: issues.length, out: args.out }));
if (!valid) process.exitCode = 1;
