// 两台服务机各自用本进程的单调时钟计时。只比较页面与服务能逐次对上的路由。
// node native-navigation.mjs --root lab --prefix results/mn-page --out results/mn-page-native.json
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join, basename } from "node:path";
import { parseArgs } from "node:util";
import { pairedStatistics } from "./paired-statistics.mjs";
import { routes } from "./menu-latency.mjs";

const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const validTime = n => Number.isFinite(n) && n > 0;
const sides = ["A", "B"];

// A、B 的服务都在同一台机器上。用服务收到起始 HTML 的实际顺序独立核对中继归属，
// 不在 Mac 浏览器与 Windows 系统时钟之间做减法。
export function verifyHostOrder(starts) {
  assert(starts.length > 0 && starts.length % 2 === 0);
  const ordered = starts.toSorted((a,b) => a.now-b.now);
  for (let i=0;i<ordered.length;i+=2) {
    const first = ordered[i], second = ordered[i+1];
    assert(validTime(first.now) && validTime(second.now) && first.now < second.now &&
      (i === 0 || first.now > ordered[i-1].now) &&
      first.pair === second.pair && first.order === second.order &&
      first.key+second.key === first.order, "服务端 HTML 顺序与页面版本标签不符");
  }
  return ordered.length / 2;
}

// 每次操作从新的文档开始。按请求开始时的编号切段，避免跨轮请求的数量碰巧相等。
export function splitNavigation(events, rounds) {
  const starts = events.filter(e => e.route === "projects" && !e.page && !e.variant &&
    !e.prefetch && e.event === "request");
  assert(rounds > 0 && starts.length === rounds, "项目起始页请求次数不符");
  return starts.map((start,i) => {
    const first = start.requestId, next = starts[i+1]?.requestId ?? Infinity;
    assert(Number.isInteger(first) && first > 0 && first < next, "项目起始页编号异常");
    const part = events.filter(e => e.requestId >= first && e.requestId < next);
    const pair = part.filter(e => e.requestId === first);
    assert(pair.length === 2 && pair[0] === start && pair[1].event === "finish" &&
      pair[1].route === "projects" && start.html && pair[1].html && pair[1].status === 200,
      "项目起始页没有成功返回");
    return part;
  });
}

// 每轮先打开 HTML 项目页再去素材。首次装载账号组有时会刷新项目列表。
// 只有完整的起点和菜单顺序才可分开计时。刷新也要有成对、成功的响应。
function projectSetup(events, rounds) {
  const markers = events.filter(e => e.event === "request" && e.prefetch === false &&
    e.variant === false && e.search === false &&
    (e.route === "projects" || ["/assets","/topics","/knowledge"].includes(e.page)));
  const setup = new Set();
  let index = 0;
  for (let i = 0; i < rounds; i++) {
    const start = markers[index++];
    if (!start || start.page || start.route !== "projects") return null;
    if (markers[index]?.page === "/projects") setup.add(markers[index++].requestId);
    for (const page of ["/assets","/topics","/projects","/knowledge","/assets"]) {
      if (markers[index++]?.page !== page) return null;
    }
  }
  return index === markers.length ? setup : null;
}

// 同轮会进入素材页两次，先从项目页点击，再从资料库返回。按请求发出次序核对。
// 记录数量不匹配时不能从余下的响应里挑选一条，分组中任何一条缺失都取消该项的倍数。
export function alignRoute(rows, events, path, search = false) {
  const relevant = events.filter(e => e.page === path && e.search === search);
  const selected = relevant.filter(e => e.variant === false);
  const target = selected.filter(e => e.prefetch === false);
  const windows = new Map(target.map(e => [e.requestId, []]));
  // 一次点击必须恰有一个开头、一个结尾，两者均属于同一请求。不能用预取或
  // 同路径的另一个查询来替代缓存命中，也不能将孤立响应归到下一次点击上。
  for (const event of events) windows.get(event.requestId)?.push(event);
  const direct = target.filter(e => e.event === "finish").sort((a,b) => a.requestId - b.requestId);
  const setup = path === "/projects" ? projectSetup(events, rows.length) : new Set();
  const clicks = direct.filter(e => !setup?.has(e.requestId));
  const valid = setup && rows.length === clicks.length && direct.length === windows.size &&
    target.length === direct.length * 2 && [...windows.values()].every(pair =>
      pair.length === 2 && pair[0].event === "request" && pair[1].event === "finish") &&
    rows.every(r => r.data.valid && r.data.routeCount === 1 && !r.data.routeErrors) &&
    direct.every((r,i) => Number.isInteger(r.requestId) && r.requestId > (i ? direct[i-1].requestId : 0)
      && r.status === 200 && validTime(r.responseMs));
  return {
    expected: rows.length,
    direct: direct.length,
    setup: setup?.size ?? null,
    prefetch: selected.filter(e => e.prefetch && e.event === "request").length,
    variants: relevant.filter(e => e.variant && e.event === "request").length,
    errors: direct.filter(e => e.status !== 200).length,
    times: valid ? clicks.map(e => e.responseMs) : null,
  };
}

export function nativeMetrics(rows, A, B) {
  assert.equal(A.length, rows.length);
  assert.equal(B.length, rows.length);
  const paired = rows.filter((_,i) => validTime(A[i]) && validTime(B[i])).length;
  const ms = rows.length && paired === rows.length
    ? pairedStatistics(rows, [{ name: "ms", A, B }]).ms : null;
  return { n: rows.length, paired, ms };
}

function run({ root, prefix, out }) {
  const inputs = {};
  function raw(file) {
    const bytes = readFileSync(file);
    inputs[basename(file)] = hash(bytes);
    return bytes.toString("utf8").replace(/^\uFEFF/, "");
  }
  const lines = file => raw(file).trim().split(/\r?\n/).map(line => JSON.parse(line));
  const service = JSON.parse(raw(prefix + "-service.json"));
  const { identity, trials, label, count } = service;
  assert(service.lifecycleValid && count === trials.length && service.start === 0);
  const small = identity.size === 26;
  const gallery = [], menu = [];
  const phases = count > 20 ? ["cold","hot"] : ["cold"];
  for (const phase of phases) {
    for (const extra of small ? ["","-menu"] : [""]) {
      const name = prefix + "-" + phase + extra;
      const stats = JSON.parse(raw(name + "-stat.json"));
      const rows = lines(name + ".jsonl");
      assert(stats.valid && stats.inputSha256 === inputs[basename(name) + ".jsonl"]);
      assert.equal(stats.platform, identity.platform);
      assert(rows.every(r => r.platform === identity.platform && r.snapshot === identity.snapshot &&
        r.seedHash === identity.seedHash && r.build === identity[r.key].build &&
        r.revision === identity[r.key].revision && r.size === identity.size && r.launch < count));
      (extra ? menu : gallery).push(...rows);
    }
  }
  const notes = [], result = [], coverage = [];
  let verifiedStarts = 0;
  for (const trial of trials) {
    const { launch, trial: id } = trial;
    const joined = new Map();
    const starts = [];
    for (const key of sides) {
      const which = r => r.launch === launch && r.key === key;
      const clicks = gallery.filter(which);
      const nav = menu.filter(which);
      const home = key === "A" ? service.a : service.b;
      const name = home + "/usage-" + id + ".jsonl";
      assert(/^test-[mw]s[ab]\d*\/usage-[a-z0-9]+\.jsonl$/.test(name));
      const events = lines(join(root,name));
      assert.equal(inputs[basename(name)], service.inputs.find(x => x.name === name)?.sha256);
      // 同轮页面与服务的哈希已核对。A、B 的 usage 文件同名，证据里保留子目录。
      inputs[name] = inputs[basename(name)];
      delete inputs[basename(name)];
      const push = (row, ms) => {
        const path = row.id ?? (row.search ? "gallery-search" : "gallery-open");
        const slot = JSON.stringify([row.phase, row.pair, path]);
        const value = joined.get(slot) ?? { phase: row.phase, launch, pair: row.pair, path, order:row.order };
        assert(!(key in value) && value.order === row.order);
        value[key] = ms;
        joined.set(slot,value);
      };
      assert(clicks.length > 0 && clicks.length % 2 === 0);
      assert.equal(nav.length, small ? clicks.length / 2 * routes.length : 0);
      if (!small) assert(trial.requestsCompared && trial[key].assets.windows.length === clicks.length);
      const segments = splitNavigation(events, clicks.length / 2);
      for (const [index,segment] of segments.entries()) {
        const [open,searchClick] = clicks.slice(2*index,2*index+2);
        starts.push({ key, order:open.order, pair:open.pair, now:segment[0].now });
        assert(!open.search && searchClick.search && open.phase === searchClick.phase &&
          open.pair === searchClick.pair && open.order === searchClick.order);
        const group = nav.slice(index*routes.length,(index+1)*routes.length);
        assert(group.every((r,j) => r.data.route === routes[j][0] &&
          r.phase === open.phase && r.pair === open.pair && r.order === open.order));
        const all = [open,searchClick,...group];
        const pages = small ? routes.map(([route]) => route) : ["/assets"];
        for (const [path, search] of [...pages.map(page => [page,false]), ["/assets",true]]) {
          const relevant = all.filter(r => (r.data.route ?? "/assets") === path && r.search === search);
          const { times, ...counts } = alignRoute(relevant, segment, path, search);
          const meta = { launch, key, pair:open.pair, path, search };
          coverage.push({ ...meta, ...counts });
          if (!times) notes.push({ ...meta, reason: "请求未能逐条配对" });
          relevant.forEach((r,i) => push(r, times?.[i] ?? null));
        }
      }
    }
    verifiedStarts += verifyHostOrder(starts);
    assert([...joined.values()].every(r => sides.every(key => key in r)));
    result.push(...joined.values());
  }
  const paths = [];
  for (const phase of phases) {
    for (const [id, rows] of Map.groupBy(result.filter(r => r.phase === phase), r => r.path)) {
      const metrics = nativeMetrics(rows,rows.map(r => r.A),rows.map(r => r.B));
      assert.equal(metrics.n, phase === "cold" ? Math.min(count,20) : 100);
      paths.push({ phase, id, ...metrics });
    }
  }
  const json = { label, identity, inputs, coverage, verifiedStarts, notes, paths };
  writeFileSync(out, JSON.stringify(json,null,2) + "\n", { flag:"wx" });
  console.log("NATIVE", label, paths.length, "配齐", paths.filter(p => p.ms).length, "需核对",notes.length);
}

if (import.meta.main) {
  const options = Object.fromEntries(["root","prefix","out"].map(k => [k,{type:"string"}]));
  run(parseArgs({options}).values);
}
