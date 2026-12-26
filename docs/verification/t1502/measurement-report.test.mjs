// node --test measurement-report.test.mjs
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { reviewTree } from "./tree-stats.mjs";
import { relative } from "node:path";
import * as report from "./measurement-report.mjs";
import { nativeMetrics } from "./native-navigation.mjs";
import { pairedStatistics } from "./paired-statistics.mjs";

test("明细表区分渲染堆字节、服务内存、时钟、调用、驱动返回行和文件系统次数", () => {
  const cases = {
    cpu:"ms", firstByte:"ms", ScriptDurationMs:"ms", actionMs:"ms", longTotal:"ms",
    heapEnd:"B", heapStartKiB:"KiB", maxRSSKiB:"KiB", transferred:"B", decoded:"B",
    fsRead:"次", fsWrite:"次", requests:"次", frames:"帧", gaps50:"次", dom:"个",
    "extra.calls.projects.list":"次", "extra.rows":"行", "extra.fileRows":"行",
  };
  for (const [key,unit] of Object.entries(cases)) assert.equal(report.metricUnit(key),unit,key);
  assert.throws(() => report.metricUnit("unknown"), /缺少单位/);
});

test("每个启动分别核对准备阶段和测试期间的峰值，多个操作不重复计进程", () => {
  const sample = (launch,phase,lo,hi) => ({
    launch, phase,
    A:{ initial:[0,0,lo], end:[0,0,hi] },
    B:{ initial:[0,0,120], end:[0,0,120] },
  });
  const input = [sample(0,"cold",50,55), sample(1,"warm",60,65), sample(1,"hot",70,80)];
  const peaks = report.modulePeaks(input);
  assert.equal(peaks.length,2);
  assert.deepEqual(peaks[1],{
    launch:1, phase:"hot", A:{beforeKiB:60, finalKiB:80}, B:{beforeKiB:120, finalKiB:120},
  });
  assert.throws(() => report.modulePeaks([...input,sample(1,"hot",60,75)]),/峰值倒退/);
  assert.throws(() => report.modulePeaks([input[1]]),/缺少实测/);
});

test("一条原始指标只进一次明细表，进程累计峰值不按操作重复计算", () => {
  const rows = report.sampleColumns("稿件","ms",["ms","cpu","heapEndKiB","maxRSSKiB"]);
  assert.deepEqual(rows,[
    { section:"稿件", metric:"ms", show:true },
    { section:"模块 CPU", metric:"cpu", show:true },
    { section:"稿件", metric:"heapEndKiB", show:false },
  ]);
  const ui = report.sampleColumns("菜单切换","visibleMs",["maxGap","visibleMs"]);
  assert.deepEqual(ui.map(r=>r.section),["最大帧间隔","菜单切换"]);
  assert.equal(report.systemLabel("w","页面操作"),"Windows 服务 / Mac 渲染");
  assert.equal(report.systemLabel("w","本机服务"),"Windows");
  assert.equal(report.systemLabel("m","稿件"),"Mac");
});

function score() {
  return { n: 100, A: { p50: 100, p95: 100 }, B: { p50: 1, p95: 1 },
    ratio: { p50: 100, p95: 100 }, ci95: { p50: [100, 101], p95: [100, 101] } };
}
test("双端完整且原始 P50、P95 和区间下界都达到阈值才达标", () => {
  const row = { phase: "hot", m: score(), w: score() };
  assert(report.reaches(row));
  for (const k of ["p50", "p95"]) {
    for (const x of [99.99999999, "100", Infinity, null]) {
      const sample = structuredClone(row);
      sample.w.ratio[k] = x;
      assert.equal(report.reaches(sample), false);
      sample.w.ratio[k] = 100;
      sample.m.ci95[k][0] = x;
      assert.equal(report.reaches(sample), false);
    }
  }
  assert(!report.reaches({ ...row, phase: "cold" }));
  assert(!report.reaches({ ...row, w: null }));
});

test("输出保留未达标的小数，CSV 兼容中文、空值、零和引号", () => {
  const win = score();
  win.ci95.p95[0] = 99.99999999;
  const row = { phase: "hot", m: report.compact(score()), w: report.compact(win) };
  assert.equal(row.w.ci95.p95[0], 99.99999999);
  assert.equal(report.reaches(row), false);
  assert.equal(report.csv([['中文,"复核"', null, 0]]), '\uFEFF"中文,""复核""","","0"\r\n');
});

test("空配对和缺一端都不能产生速度倍数，分母零时保留实测零值", () => {
  assert.deepEqual(nativeMetrics([], [], []), { n: 0, paired: 0, ms: null });
  const r = [{ phase: "cold", launch: 0 }];
  assert.deepEqual(nativeMetrics(r, [1], [null]), { n: 1, paired: 0, ms: null });
  const { ms } = pairedStatistics(r, [{ name: "ms", A: [2], B: [0] }]);
  assert.equal(ms.B.p50, 0);
  assert.equal(ms.ratio.p50, null);
  assert.equal(ms.ci95.p50, null);
});

const hash = s => createHash("sha256").update(s).digest("hex");
const root = "memory";
function fixture(platform = "darwin") {
  const win = platform === "win32", label = win ? "wn" : "mg";
  const a = win ? "test-wsa" : "test-msa6", b = win ? "test-wsb" : "test-msb6";
  const args = { root, a, b, label, count:23, ...(!win && {"legacy-mac-timebase":"125/3"}) };
  const records = new Map();
  const service = { a, b, label, lifecycleValid:true, start:0, count:23, trials:[], inputs:[], galleryFiles:2 };
  const native = { label, inputs:{} };
  const prefix = label + "-page", files = {};
  const save = (name, text) => {
    records.set(name, Buffer.from(text));
    if (!name.endsWith(".tree.jsonl")) service.inputs.push({ name,sha256:hash(text) });
    if (name.includes("/usage-")) native.inputs[name] = hash(text);
  };
  for (let launch=0; launch<23; launch++) {
    const trial = label + "x" + launch, order = launch % 2 ? "BA" : "AB";
    const meta = { trial, launch, order, states:{} };
    const side = { trial, launch, order }, tree = [];
    for (const [i,key] of [...order].entries()) {
      const app = 100 + launch*2 + i, epoch = 1700000000000 + launch*10000 + i*300;
      const started = new Date(epoch).toISOString();
      meta.states[key] = { app, started, startupMs:200, platform, revision:key, build:key,
        snapshot:"snapshot", seedHash:"seed" };
      side[key] = { app, started, process:{elapsedMs:5383} };
      const events = [{event:"start", now:epoch+40}, {event:"exit", now:epoch+5400, elapsed:5383}];
      save((key==="A" ? a : b)+"/usage-"+trial+".jsonl", events.map(row =>
        JSON.stringify({trial, pid:app, platform, ...row})).join("\r\n"));
      for (const dt of [500,1500,2500,3500,4500]) {
        const node = { pid:app, since:epoch, rss:8192, cpuMs:3, reads:100, writes:2 };
        if (win) node.privateRSS = 4096;
        tree.push(JSON.stringify({trial, key, now:epoch+dt, nodes:[node]}));
      }
    }
    service.trials.push(side);
    save("pair-"+trial+".tree.jsonl",tree.join("\n"));
    save("pair-"+trial+".ready.json",JSON.stringify(meta));
    save("pair-"+trial+".closed.json",JSON.stringify({ ...meta,
      exits:[...order].map(key => ({key,code:win ? 0 : 143,signal:null})) }));
  }
  for (const phase of ["cold","hot"]) {
    const name = prefix+"-"+phase;
    for (const suffix of [".jsonl","-stat.json"]) {
      const file = name + suffix;
      files[file] = native.inputs[file] = hash(file);
    }
    service.inputs.push({name:name+".jsonl",sha256:files[name+".jsonl"]});
  }
  const summary = prefix+"-service.json";
  files[summary] = native.inputs[summary] = hash(JSON.stringify(service));
  const read = file => records.get(relative(root,file).replaceAll("\\","/"));
  const load = () => reviewTree(args,read);
  const check = tree => report.verifyInputs(label,service,tree,native,files);
  return { load,check,args,records,service,native,files,prefix };
}

for (const platform of ["darwin","win32"]) {
  test(platform+" 的 23 次交替启动、身份、首末时间及平台计数", () => {
    const f = fixture(platform), tree = f.load(), observed = f.check(tree);
    assert.equal(observed.cold.observedPairs,20);
    assert.equal(observed.hot.observedPairs,3);
    assert.equal(observed.windows[0].tailMs,900);
    assert.equal(tree.trials[0].A.cpuMs,platform==="darwin" ? 125 : 3);
    assert.equal(tree.trials[0].A.sampledPeakPrivateMiB,platform==="win32" ? 4096/1024**2 : undefined);
    report.verifySurface(f.prefix+"-cold",f.native,f.files,f.service,false);
  });
}

test("同版本混入上一次的服务、启动、退出、进程用量或页面统计都拒绝", () => {
  const f = fixture(), tree = f.load(), usage = "test-msa6/usage-mgx0.jsonl";
  for (const [data,file] of [
    [f.native.inputs,"mg-page-service.json"], [f.native.inputs,usage], [tree.hashes,usage],
    [tree.hashes,"pair-mgx0.ready.json"], [tree.hashes,"pair-mgx22.closed.json"],
  ]) {
    const before = data[file];
    data[file] = hash("过期");
    assert.throws(()=>f.check(tree),/摘要/);
    data[file] = before;
  }
  for (const suffix of [".jsonl","-stat.json"]) {
    const file = f.prefix+"-hot";
    const old = f.native.inputs[file+suffix];
    f.native.inputs[file+suffix] = hash("旧统计");
    assert.throws(()=>report.verifySurface(file,f.native,f.files,f.service,false),/摘要/);
    f.native.inputs[file+suffix] = old;
  }
  f.service.inputs.at(-1).sha256 = hash("其他热样本");
  assert.throws(()=>report.verifySurface(f.prefix+"-hot",f.native,f.files,f.service,false),/服务使用的页面样本/);
});

test("采样头尾或中段截断时只保留实际覆盖数，不把幸存轮次当成整组", () => {
  const f = fixture(), name = "pair-mgx1.tree.jsonl";
  const rows = f.records.get(name).toString().split("\n");
  for (const missing of [[0,1],[2,3,4],[1,2]]) {
    f.records.set(name,Buffer.from(rows.filter((_,i)=>!missing.includes(i)).join("\n")));
    const tree = f.load(), coverage = f.check(tree);
    assert.equal(coverage.cold.observedPairs,19);
    assert.equal(tree.launchGroups.cold,null);
    assert.equal(tree.launchGroups.hot.cpuMs.A.n,3);
  }
  f.records.set(name,Buffer.from(rows.filter((_,i)=>i!==4).join("\n")));
  const wider = f.check(f.load());
  assert.equal(wider.cold.observedPairs,20);
  assert.equal(wider.windows.find(x=>x.launch===1 && x.key==="B").tailMs,1900);
  // 退出事件略早于系统回收时仍有末次采样，保留负尾差。
  const tail = JSON.parse(rows[4]);
  tail.now += 977;
  f.records.set(name,Buffer.from([...rows,JSON.stringify(tail)].join("\n")));
  const close = f.check(f.load()).windows.find(x=>x.launch===1 && x.key==="B");
  assert.equal(close.tailMs,-77);
  assert.equal(close.status,"observed");
});

test("错序、缺少用量记录或进程冒名不能参与正式报告", () => {
  const f = fixture(), swapped = f.load();
  swapped.trials.reverse();
  assert.throws(()=>f.check(swapped),/启动编号/);
  const old = f.service.trials[0].A.app;
  f.service.trials[0].A.app++;
  assert.throws(()=>f.check(f.load()),/进程或时钟/);
  f.service.trials[0].A.app = old;
  delete f.args.a;
  delete f.args.b;
  const unverified = f.load();
  assert.equal(unverified.launchGroups.cold,null);
  assert.equal(unverified.coverage.windows[0].status,"unverified");
  assert.throws(()=>f.check(unverified),/摘要/);
});

test("按最终范围汇总时保留五组双端样本，素材与其他流程各用自己的提交", () => {
  const a = "a".repeat(40), b = "b".repeat(40);
  const plan = report.workflowModules("w", a, b);
  assert.deepEqual(plan, [
    ["wf-a20-first", 1, a],
    ["wn10-project", 7, b],
    ["wn10-author", 4, b],
    ["wn10-discover", 15, b],
    ["wn10-deliver", 5, b],
  ]);
  assert.equal(report.workflowModules("m", a, b).length, 5);
  assert.throws(() => report.workflowModules("x", a, b));
  assert.throws(() => report.workflowModules("m", a, ""));
});

test("缺文件时报错，完整矩阵和本轮五组不会互相回退", () => {
  const a = "a".repeat(40), b = "b".repeat(40);
  const absent = new URL("./does-not-exist/", import.meta.url).pathname;
  assert.throws(() => report.workflowReport(absent, a, b), /mf-a20-first-stat/);
  assert.throws(() => report.reports(absent, b), /mf-a20-first-stat/);
});
