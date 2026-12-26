// Node 25。只复核 app-pair、app-usage 和可选的 real-gallery 原始文件。
// node service-stats.mjs --root lab --label mf --a test-msa6 --b test-msb6 --start 0 --count 23 --out service.json
// 需要区分冷、预热和热样本时，追加 --gallery cold.jsonl --gallery hot.jsonl。--out - 写标准输出。
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { isDeepStrictEqual, parseArgs } from "node:util";

const sides = ["A", "B"];
const orderFor = n => n % 2 ? "BA" : "AB";
const natural = x => Number.isSafeInteger(x) && x >= 0;
const positive = x => natural(x) && x > 0;
const finite = x => Number.isFinite(x) && x >= 0;
const text = x => typeof x === "string" && x.length > 0;
const hash = x => typeof x === "string" && /^[0-9a-f]{64}$/.test(x);
const round = x => Math.round(x * 1000) / 1000;
const started = s => Date.parse(s.started);
const readyAt = s => started(s) + s.startupMs;
const cpu = r => (r.userCPUTime + r.systemCPUTime) / 1000;
function check(ok, message) {
  if (!ok) throw Error(message);
}
function parse(raw, source) {
  try { return JSON.parse(raw); }
  catch { throw Error(source + " 的 JSON 不完整"); }
}
function lines(raw, name) {
  return raw.trimEnd().split(/\r?\n/).map((line, i) => parse(line, name + " 第 " + (i + 1) + " 行"));
}

// 版本、数据归属和退出状态从配对执行器的原始记录核实。外壳退出与子服务 exit 分开核验。
function manifest(ready, closed, trial, launch, platform) {
  const order = orderFor(launch);
  for (const row of [ready, closed]) {
    check(row.trial === trial && row.launch === launch && row.order === order, "轮次或启动顺序不符");
    check(Object.keys(row.states).sort().join("") === "AB", "启动记录缺端或多端");
  }
  check(!closed.error && isDeepStrictEqual(ready.states, closed.states), "启动、关闭状态不一致或中断");
  check(closed.exits.length === 2 && closed.exits.map(x => x.key).join("") === order, "退出记录顺序不符");
  for (const { key, code, signal } of closed.exits) {
    check((signal === null && [0,143].includes(code)) || (code === null && signal === "SIGTERM"),
      key + " 退出异常 " + code + " " + signal);
  }
  const { A, B } = ready.states;
  for (const s of [A,B]) {
    check(s.mode === "production" && s.platform === platform && /^v\d+\.\d+\.\d+/.test(s.node), "服务平台或运行时错误");
    check(s.missing === 403 && s.pass === 204, "启动探针未通过");
    check(positive(s.owner) && positive(s.app) && positive(s.port) && s.port <= 65535, "进程或端口缺失");
    check(finite(started(s)) && finite(s.startupMs) && finite(s.assemblyMs), "启动计时缺失");
    check(text(s.build) && /^[a-f0-9]{40}$/.test(s.revision) && hash(s.seedHash) && hash(s.snapshot), "构建或快照标识缺失");
    check(s.size === undefined || [26,20000].includes(s.size), "样本规模异常");
  }
  check(A.node === B.node && A.port !== B.port && new Set([A.app,B.app,A.owner,B.owner]).size === 4, "两端未独立启动");
  check(A.build !== B.build && A.revision !== B.revision, "构建或版本相同");
  check(A.size === B.size && A.snapshot === B.snapshot && A.seedHash === B.seedHash, "两端输入不一致");
  check(readyAt(ready.states[order[0]]) <= started(ready.states[order[1]]), "实际启动时间与 AB/BA 不符");
  return { node: A.node, platform, snapshot: A.snapshot, seedHash: A.seedHash, size: A.size,
    A: { revision: A.revision, build: A.build }, B: { revision: B.revision, build: B.build } };
}

function endpoint(r) {
  return { rssKiB: r.rss / 1024, heapKiB: r.heapUsed / 1024, maxRSSKiB: r.maxRSS };
}
function span(start, end) {
  const duration = end.elapsed - start.elapsed, used = cpu(end) - cpu(start);
  return {
    durationMs: round(duration), cpuMs: round(used),
    cpuPctOneCore: duration > 0 ? round(100 * used / duration) : null,
    rssStartKiB: start.rss / 1024, heapStartKiB: start.heapUsed / 1024, ...endpoint(end),
    fsRead: end.fsRead - start.fsRead, fsWrite: end.fsWrite - start.fsWrite,
  };
}

// 浏览器时间窗无法覆盖异步完成的请求。以从启动到退出的连接计数补充整轮对比。
export function trafficFrom(events) {
  const end = events.at(-1), traffic = end.traffic;
  if (traffic === undefined) return null;
  const rows = events.filter(r => r.event === "finish");
  const { started, expected403, favicon404, other4xx, errors5xx, connections, receivedBytes, sentBytes } = traffic;
  check([started, connections, receivedBytes, sentBytes].every(positive)
    && connections <= started && expected403 === 1 && natural(other4xx) && natural(errors5xx)
    && natural(favicon404) && expected403 + favicon404 + other4xx + errors5xx <= rows.length, "连接或探针统计不完整");
  check(rows.length === end.count && rows.every(r => positive(r.requestId) && r.requestId <= started)
    && new Set(rows.map(r => r.requestId)).size === rows.length, "整轮响应与请求计数不符");
  return {
    ...traffic, unfinished: started - rows.length, finishes: rows.length,
    assets: rows.filter(r => r.route === "assets").length,
    dispatch: rows.filter(r => r.route === "dispatch").length,
    prefetch: rows.filter(r => r.prefetch === true).length,
  };
}

// 同一进程内用单调时钟。只用服务机的 now 划分两进程共享的空闲窗口。
function verifyUsage(events, state, trial) {
  const first = events[0], end = events.at(-1);
  check(first?.event === "start" && end?.event === "exit", "缺少 start 或 exit 事件");
  const identified = [first,end].some(x => x.pid != null || x.trial != null || x.platform != null);
  if (identified) for (const x of [first,end]) {
    check(x.trial === trial && x.pid === state.app && x.platform === state.platform, "子进程身份不符");
  }
  check(first.now >= started(state) && first.now <= readyAt(state) && end.now >= readyAt(state), "启动记录与事件时间不符");
  let finishes = 0;
  for (const [i,r] of events.entries()) {
    const prev = events[i-1];
    check(i === 0 || i === events.length-1 || ["request","finish","sample"].includes(r.event),
      "未知或重复的生命周期事件，行 " + (i+1));
    check(["now","elapsed","rss","heapUsed","userCPUTime","systemCPUTime","maxRSS","fsRead","fsWrite"].every(k => finite(r[k])),
      "缺少资源观测，行 " + (i+1));
    check(!prev || ["elapsed","now","userCPUTime","systemCPUTime","maxRSS","fsRead","fsWrite"].every(k => r[k] >= prev[k]),
      "时钟或累计计数倒退，行 " + (i+1));
    if (r.event === "finish") finishes++;
    check(r.count === finishes, "响应计数不连续，行 " + (i+1));
  }
  // app-service.mjs 先串行执行两个受保护的本机探针，此时浏览器入口尚未监听。
  const probes = events.filter(r => r.event === "finish" || r.event === "request").slice(0,2);
  check(probes.length === 2 && probes.every(r => r.event === "finish" && r.route === "other"), "无法确认启动探针结束点");
  const probe = probes[1];
  // 主进程收到探针响应与子进程执行 finish 观察器存在调度差，保留带符号的间隔。
  return {
    identified,
    traffic: trafficFrom(events),
    startup: { startupMs: state.startupMs, assemblyMs: state.assemblyMs,
      probeLagMs: readyAt(state) - probe.now, cpuMs: round(cpu(probe)), ...endpoint(probe) },
    process: { elapsedMs: round(end.elapsed), cpuMs: round(cpu(end)), ...endpoint(end),
      fsRead: end.fsRead, fsWrite: end.fsWrite, finishes },
  };
}

// 不读取 URL。正式记录按 requestId 匹配，允许响应乱序和其他请求穿插。
// 旧记录仅保留同一路由独自在途的窗口，不能据耗时长短断定是打开还是搜索。
function assetWindows(events) {
  const marked = events.map((r,i) => ({ ...r, line: i+1 })).filter(r => r.route === "assets");
  const requests = marked.filter(r => r.event === "request");
  const tagged = marked.some(r => r.requestId !== undefined);
  const windows = [], faults = [];
  const result = { tagged, requests: requests.length, finishes: marked.length - requests.length, windows, faults };
  function finish(a,b) {
    windows.push({
      requestId: a.requestId, startLine: a.line, finishLine: b.line, startAtMs: a.now, finishAtMs: b.now,
      path: tagged ? (a.search ? "search" : "open") : "unknown",
      otherFinishes: b.count - a.count - 1, ...span(a,b),
    });
  }
  if (!marked.length) {
    faults.push("未观察到 /assets 请求");
    return result;
  }
  if (!tagged) {
    let pending = 0, only;
    for (const r of marked) {
      if (r.event === "request") {
        only = pending++ === 0 ? r : undefined;
      } else if (r.event !== "finish" || !pending) faults.push("孤立响应，行 " + r.line);
      else if (--pending === 0 && only) finish(only, r);
    }
    result.unresolved = requests.length - windows.length;
    faults.push("无 requestId、search 和 prefetch，保留未归属窗口");
    return result;
  }
  const starts = new Map(), completed = new Set();
  const otherIds = new Set(events.filter(e => e.route && e.route !== "assets").map(e => e.requestId));
  let prefetchOpen = 0, prefetchSearch = 0, missingPrefetch = 0;
  for (const r of marked) {
    if (!positive(r.requestId) || typeof r.search !== "boolean" || typeof r.prefetch !== "boolean") {
      faults.push("缺请求标记，行 " + r.line);
      continue;
    }
    const id = r.requestId;
    if (otherIds.has(id)) faults.push("请求编号与其他路由冲突 " + id);
    if (r.event === "request") {
      if (starts.has(id)) faults.push("重复请求 " + id);
      else starts.set(id, r);
      if (r.prefetch) r.search ? prefetchSearch++ : prefetchOpen++;
    } else {
      const start = starts.get(id);
      if (r.event !== "finish" || !start || completed.has(id) || r.search !== start.search || r.prefetch !== start.prefetch) {
        faults.push("响应缺失、重复或标记不一致，行 " + r.line);
        continue;
      }
      completed.add(id);
      if (!r.prefetch) {
        if (Object.hasOwn(start, "variant") && (start.variant || r.variant !== false ||
          start.page !== "/assets" || r.page !== "/assets" || r.status !== 200)) {
          faults.push("素材请求有其它参数、非页面导航或响应异常 " + id);
        }
        finish(start, r);
      }
    }
  }
  for (const [id,r] of starts) {
    if (completed.has(id)) continue;
    if (r.prefetch) missingPrefetch++;
    else faults.push("明确请求缺少 finish " + id);
  }
  result.prefetch = { open: prefetchOpen, search: prefetchSearch, missingFinish: missingPrefetch };
  result.open = requests.filter(r => r.prefetch === false && r.search === false).length;
  result.search = requests.filter(r => r.prefetch === false && r.search === true).length;
  windows.sort((a,b) => a.startLine - b.startLine);
  return result;
}

export function idle(states, logs) {
  const startAtMs = Math.max(...sides.map(k => readyAt(states[k])));
  const earliest = fn => Math.min(...sides.map(k => logs[k].find(fn)?.now ?? Infinity));
  const firstRequest = earliest(r => r.event === "request");
  const cutoff = Math.min(firstRequest, earliest(r => r.event === "finish" && r.count > 2), earliest(r => r.event === "exit"));
  const result = { startAtMs, cutoff, windowMs: Math.max(0, cutoff-startAtMs), endedByRequest: cutoff === firstRequest };
  for (const key of sides) {
    const samples = logs[key].filter(r => r.event === "sample" && r.now >= startAtMs && r.now < cutoff);
    const data = result[key] = { samples: samples.length, full600s: false };
    if (samples.length < 2) continue;
    const first = samples[0], last = samples.at(-1);
    Object.assign(data, span(first,last), {
      firstAtMs: first.now, lastAtMs: last.now, full600s: last.elapsed - first.elapsed >= 600000,
      largestGapMs: round(Math.max(...samples.slice(1).map((x,i) => x.elapsed - samples[i].elapsed))),
      sampledRssPeakKiB: Math.max(...samples.map(x => x.rss)) / 1024,
      sampledHeapPeakKiB: Math.max(...samples.map(x => x.heapUsed)) / 1024,
    });
  }
  const { A, B } = result;
  result.overlapMs = A.samples >= 2 && B.samples >= 2
    ? Math.max(0, Math.min(A.lastAtMs, B.lastAtMs) - Math.max(A.firstAtMs, B.firstAtMs)) : 0;
  // 标称间隔 10 秒。首末足够长但中间整次漏采时仍然保留实际跨度和缺口。
  result.status = !result.endedByRequest || cutoff < startAtMs ? "interrupted" : !result.overlapMs ? "insufficient"
    : result.overlapMs < 600000 || !A.full600s || !B.full600s ? "short"
    : [A,B].some(data => data.samples < 61 || data.largestGapMs >= 20000) ? "gapped" : "observed600s";
  return result;
}

function quantiles(data) {
  const sorted = data.filter(Number.isFinite).sort((a,b) => a-b), n = sorted.length;
  return n ? { n, p50: sorted[Math.ceil(n/2)-1], p95: sorted[Math.ceil(0.95*n)-1], max: sorted[n-1] } : null;
}
function compare(pairs, fields) {
  const result = { n: pairs.length, metrics: {} };
  for (const field of fields) {
    const [A,B] = sides.map(k => quantiles(pairs.map(p => p[k][field])));
    const ratio = {};
    if (A?.n === pairs.length && B?.n === pairs.length) {
      for (const stat of ["p50","p95","max"]) ratio[stat] = A[stat] >= 0 && B[stat] > 0 ? A[stat] / B[stat] : null;
    }
    result.metrics[field] = { A,B,ratio };
  }
  return result;
}

// 页面与服务可能位于不同机器。仅用同一轮的版本、次序和数量核对，不相减两个机器的时间戳。
function galleryPlan(rows, states) {
  check(rows.length && rows.length % 4 === 0, "页面打开与搜索记录不齐");
  const plan = [], seen = new Set();
  for (let i=0; i<rows.length; i+=4) {
    const { phase, pair } = rows[i], order = orderFor(pair);
    const id = phase + "/" + pair;
    check(["cold","warm","hot"].includes(phase) && Number.isSafeInteger(pair) && !seen.has(id), "页面阶段、序号无效或重复");
    seen.add(id);
    for (let j=0; j<4; j++) {
      const r = rows[i+j], key = order[Math.floor(j/2)], s = states[key];
      check(r.phase === phase && r.pair === pair && r.order === order && r.key === key && r.search === Boolean(j%2),
        "页面 AB/BA 或操作次序异常");
      check(["revision","build","snapshot","seedHash","platform"].every(k => r[k] === s[k]), "页面与服务样本不符");
      check(!r.error && r.data?.valid === true && r.data.routeCount === 1 && !r.data.routeErrors, "页面无效或同路由请求未能一一匹配");
    }
    plan.push({ phase, pair, order });
  }
  return plan;
}

function pairRequests(trial, ui) {
  const A = trial.A.assets.windows, B = trial.B.assets.windows;
  const problems = sides.flatMap(k => trial[k].assets.faults.map(reason => k + " " + reason));
  check(!problems.length, problems.join("，"));
  check(sides.every(k => trial[k].identified), "缺少正式进程绑定信息");
  check(A.length && A.length === B.length && A.length % 2 === 0, "两端明确请求不成对");
  check(!ui || ui.length * 2 === A.length, "页面样本数与服务明确请求不符");
  for (const list of [A,B]) {
    for (const [i,r] of list.entries()) {
      check(r.path === (i % 2 ? "search" : "open"), "多出或缺少同名请求，无法唯一归属");
      check(!i || list[i-1].finishLine < r.startLine, "明确请求重叠，归属存疑");
    }
  }
  const pairs = [];
  for (let i=0; i<A.length; i+=2) {
    const observed = A[i+1].startAtMs < B[i].startAtMs ? "AB" : B[i+1].startAtMs < A[i].startAtMs ? "BA" : null;
    const step = ui?.[i/2] ?? { phase: "unphased", order: observed, ordinal: i/2 };
    check(observed && step.order === observed, "服务请求先后顺序不符");
    for (const j of [i,i+1]) pairs.push({ step, A: A[j], B: B[j] });
  }
  for (const p of pairs) {
    p.launch = trial.launch;
    for (const k of sides) Object.assign(p[k],p.step);
  }
  return pairs;
}

function summarize(trials, pairs) {
  const lifecycle = (rows, field, metrics) => compare(rows.map(r => ({ A:r.A[field], B:r.B[field] })), metrics);
  const resources = ["cpuMs","rssKiB","heapKiB","maxRSSKiB"];
  const startup = rows => lifecycle(rows, "startup", ["startupMs","assemblyMs","probeLagMs",...resources]);
  const byOrder = Object.fromEntries(["AB","BA"].map(o => [o, startup(trials.filter(t => t.order === o))]));
  const requests = {};
  // 缺少页面分组时，不将多轮启动、预热或连续访问合并为一个对比值。
  const group = p => p.step.phase === "unphased" ? "launch-" + p.launch : p.step.phase;
  for (const name of new Set(pairs.map(group))) {
    requests[name] = {};
    for (const path of ["open","search"]) {
      const rows = pairs.filter(p => group(p) === name && p.A.path === path);
      requests[name][path] = compare(rows, ["durationMs",...resources,"rssStartKiB","heapStartKiB",
        "cpuPctOneCore","fsRead","fsWrite","otherFinishes"]);
    }
  }
  return {
    startup: startup(trials), startupByOrder: byOrder,
    process: lifecycle(trials, "process", ["elapsedMs",...resources,"finishes","fsRead","fsWrite"]),
    comparableLaunches: trials.filter(t => t.requestsCompared).map(t => t.launch),
    incomparableLaunches: trials.filter(t => !t.requestsCompared).map(t => t.launch), requests,
  };
}

// 注入只读加载器便于在内存内复查中断、乱序及错误归属等反例。
export function reviewServices(options, read = readFileSync) {
  const { root, label, a, b, gallery = [] } = options;
  const start = Number(options.start ?? 0), count = Number(options.count);
  const idleLaunch = Number(options["idle-launch"] ?? 20);
  check(text(root) && text(label) && /^[a-z][a-z0-9]{0,24}$/.test(label), "请输入 --root 和有效 --label");
  check(/^test-[mw]sa\d*$/.test(a) && /^test-[mw]sb\d*$/.test(b) && a[5] === b[5], "请输入同平台的 --a 和 --b");
  check(natural(start) && positive(count) && count <= 30 && natural(start + count) && natural(idleLaunch), "启动范围无效");
  const platform = a[5] === "m" ? "darwin" : "win32";
  const trials = [], issues = [], notes = [], inputs = [], pairs = [];
  function load(path, name) {
    let bytes;
    try { bytes = read(path); }
    catch (e) { throw Error(name + " 无法读取 " + e.code); }
    inputs.push({ name, sha256: createHash("sha256").update(bytes).digest("hex") });
    return bytes.toString("utf8").replace(/^\uFEFF/, "");
  }
  const local = name => load(join(root,name),name);
  const byLaunch = new Map();
  let outside = 0;
  for (const source of gallery) {
    try {
      const name = basename(source);
      for (const row of lines(load(source, name), name)) {
        check(natural(row.launch), "页面记录缺少启动编号");
        if (row.launch < start || row.launch >= start + count) { outside++; continue; }
        if (!byLaunch.has(row.launch)) byLaunch.set(row.launch, []);
        byLaunch.get(row.launch).push(row);
      }
    } catch (e) { issues.push({ source: basename(source), error:e.message }); }
  }
  let identity, priorExit = 0;
  for (let launch=start; launch<start+count; launch++) {
    const trial = label + "x" + launch, mark = "pair-" + trial;
    const t = { launch, trial, order: orderFor(launch), requestsCompared: false };
    trials.push(t);
    try {
      const ready = parse(local(mark + ".ready.json"),mark);
      const closed = parse(local(mark + ".closed.json"),mark);
      t.exits = closed.exits;
      const expected = manifest(ready, closed, trial, launch, platform);
      identity ??= expected;
      check(isDeepStrictEqual(expected,identity), "跨轮次混用平台、版本、构建或快照");
      check(started(ready.states[t.order[0]]) >= priorExit, "不同轮次的服务进程存续期重叠");
      const logs = {};
      for (const key of sides) {
        try {
          const state = ready.states[key];
          const name = (key === "A" ? a : b) + "/usage-" + trial + ".jsonl";
          const events = logs[key] = lines(local(name),name);
          const usage = verifyUsage(events, state, trial);
          if (!usage.identified) notes.push({ trial,key,note:"旧记录无进程身份，时间和启动标记只能用于有限核对" });
          if (usage.startup.probeLagMs < 0) notes.push({ trial,key,note:"探针观测稍晚于父进程就绪时间，保留实测时差" });
          t[key] = { app: state.app, started: state.started, ...usage, assets: assetWindows(events) };
        } catch (e) {
          issues.push({ trial, key, error:e.message });
        }
      }
      if (!t.A || !t.B) continue;
      const firstExit = Math.min(...sides.map(k => logs[k].at(-1).now));
      check(firstExit >= readyAt(ready.states[t.order[1]]), "有服务在双方就绪前已退出");
      priorExit = Math.max(...sides.map(k => logs[k].at(-1).now));
      if (launch === idleLaunch) {
        t.idle = idle(ready.states,logs);
        if (!t.idle.endedByRequest || !t.idle.overlapMs) notes.push({ trial,note:"稳定空闲窗口不足或被其他事件截断" });
        else if (t.idle.status === "short") notes.push({ trial,note:"共同实采不足 600 秒，保留真实时长" });
        else if (t.idle.status === "gapped") notes.push({ trial,note:"空闲采样不连续，保留首末差和最大采样间隔" });
      }
      try {
        const plan = gallery.length ? galleryPlan(byLaunch.get(launch) ?? [], ready.states) : null;
        pairs.push(...pairRequests(t,plan));
        t.requestsCompared = true;
      } catch (e) {
        t.requestProblem = e.message;
        notes.push({ trial, note:e.message });
      }
    } catch (e) {
      issues.push({ trial, error:e.message });
    }
  }
  const lifecycleValid = issues.length === 0;
  const requestsComplete = lifecycleValid && trials.every(t => t.requestsCompared);
  const status = !lifecycleValid ? "invalid" : requestsComplete ? "valid" : "partial";
  return {
    status, lifecycleValid, requestsComplete, label, start, count, a, b, idleLaunch,
    idleStatus: trials.find(t => t.launch === idleLaunch)?.idle?.status ?? "unavailable",
    galleryFiles: gallery.length, galleryRowsOutsideRange: outside, identity, inputs, issues, notes,
    method: {
      status:"invalid 表示生命周期或输入证据异常，partial 只保留能独立核实的比较。空闲窗口完整性另看 idleStatus",
      units:"时长与 CPU 为毫秒，内存为 KiB，fs 为系统计数差。分位数使用最近秩，比值为 A 除以 B，分母为零时为空",
      startup:"startupMs 为启动应用进程至握手通过且本地入口监听。CPU 与内存取第二条探针响应完成的累计值，probeLagMs 为距就绪的毫秒数",
      process:"仅子服务进程。maxRSSKiB 是截至端点的进程累计峰值，cpuPctOneCore 按一个逻辑核计。进程存续期包含等待对端的时间",
      idle:"双方都就绪至任一端首次流量或退出，只取该区间内相邻 10 秒定时采样的实际首末差，未插值。sampled 峰值只覆盖观测点",
      requests:"按 requestId 和搜索、预取标记归类。使用进程内 request 至 finish 的时长，期间可能包含并发请求及采样开销，otherFinishes 记录其他响应数",
      attribution:"launch-* 为单轮全部可辨认的非预取请求，可能包含预热。提供页面文件后按同一启动、操作顺序与总数核对，不使用跨机时差。结果不代表端到端用时",
      prefetch:"按请求头标记单列预取。无法保证未带标记的请求一定来自用户，存在多余或缺失请求时不按耗时猜测归属",
      coverage:"无法配对的请求留在原轮次，排除该轮的整体请求比较。启动与退出证据异常时不汇总跨轮次数据",
    },
    summary: lifecycleValid ? summarize(trials,pairs) : null, trials,
  };
}

if (import.meta.main) {
  const options = Object.fromEntries(["root","label","a","b","start","count","idle-launch","out"].map(k => [k,{type:"string"}]));
  options.gallery = { type:"string", multiple:true };
  const { values, tokens } = parseArgs({ options, tokens:true });
  const single = tokens.filter(t => t.name !== "gallery").map(t => t.name);
  check(new Set(single).size === single.length, "除了 --gallery 之外，每个参数只传一次");
  check(text(values.out), "请用 --out 指定一个新文件或 -");
  const report = reviewServices(values);
  const json = JSON.stringify(report,null,2) + "\n";
  if (values.out === "-") process.stdout.write(json);
  else {
    writeFileSync(values.out,json,{ flag:"wx" });
    console.log(JSON.stringify({ status:report.status, launches:report.count, issues:report.issues, out:values.out }));
  }
  if (!report.lifecycleValid) process.exitCode = 1;
}
