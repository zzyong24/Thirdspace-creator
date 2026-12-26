// 只汇总两端已经校验的样本。未测量、读不到或配对失败都不能由零代替。
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";
import { pairedStatistics } from "./paired-statistics.mjs";
import { routes } from "./menu-latency.mjs";
import { sampleCoverage } from "./tree-stats.mjs";

const phases = ["hot", "cold"];
const pairCount = { cold:20, hot:100 };
const sides = ["A", "B"];
const platforms = { m:"darwin", w:"win32" };
const platformLabel = { m:"Mac", w:"Windows" };
export function systemLabel(os,section) {
  return os === "w" && ["页面操作","菜单切换","最大帧间隔"].includes(section)
    ? "Windows 服务 / Mac 渲染" : platformLabel[os];
}
export function sampleColumns(section,main,metrics) {
  return metrics.filter(m => m !== "maxRSSKiB").map(metric => {
    const extra = main === "ms" && metric === "cpu" ? "模块 CPU" :
      main === "visibleMs" && metric === "maxGap" ? "最大帧间隔" : null;
    return { section:extra ?? section, metric, show:extra !== null || metric === main };
  });
}
const control = "8b47d6f7dac3200ae6d277ed89210b646f222527";
const baseline = "03efbc8b396e5f9d75fbb2d772277c91f84095b7";
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const menuLabels = new Map(routes.map(([url,label]) => ["menu:"+url, ({
  "/":"首页", "/assets":"素材中心", "/projects":"项目", "/knowledge":"知识库",
})[url] ?? label]));
const scenarios = {
  "t1503-next-number-500": "500 版 · 取下一个版本号",
  "t1503-current-500": "500 版 · 读取当前正文",
  "t1503-current-index-500": "500 版 · 正文与版本目录",
  "t1503-save-500": "500 版 · 保存第 501 版",
  "projects-updated-first-100": "最近更新 · 第一页",
  "projects-updated-last-100": "最近更新 · 末页",
  "projects-sort-title-100": "按标题排序",
  "projects-plays-100": "按播放量排序",
  "projects-likes-100": "按点赞量排序",
  "projects-legacy-title-100": "按旧项目标题打开",
  "projects-invalid-id-100": "失效项目链接",
  radar_5000_published_page1: "雷达 · 第一页",
  radar_5000_published_page2: "雷达 · 第二页",
  radar_5000_all_han: "雷达 · 全部命中",
  radar_5000_rare_han: "雷达 · 少量命中",
  radar_5000_empty_han: "雷达 · 中文无结果",
  radar_5000_empty_ascii: "雷达 · 英文无结果",
  radar_5000_mixed_case_author: "雷达 · 作者名大小写",
  radar_5000_likes_page1: "雷达 · 点赞排序",
  radar_5000_extracted_collect_page2: "雷达 · 已转写按收藏排序",
  search_2000_vec256_all: "全局检索 · 所有类型",
  search_2000_vec256_asset: "全局检索 · 仅素材",
  search_2000_vec256_literal_body: "全局检索 · 正文字面匹配",
  knowledge_10000_f100_counts: "知识库 · 100 个目录计数",
  knowledge_10000_f500_counts: "知识库 · 500 个目录计数",
  knowledge_10000_f500_counts_and_filter: "知识库 · 500 个目录计数加筛选",
  "t1505-crc32-4m": "4 MiB · CRC32 校验",
  "t1505-material-zip-4m": "4 MiB · 素材打包",
  "t1505-same-primary": "重放同一成片关联",
  "t1505-canvas-40": "画布 · 40 条任务",
  "t1505-publishing-daily-workspace-100": "发布与日报 · 100 条工作区记录",
};
const matrix = [
  ["a20-first",1],["a20-full",1],["a5-first",1],["a5-full",1],
  ["a1",2],["a200",2],["a26",2],["a0",2],
  ["project",7],["author",4],["discover",15],["deliver",5],
];
const moduleSection = id => id.startsWith("assets-") ? "素材读取" :
  id.startsWith("projects-") ? "项目" :
  id.startsWith("t1503-") ? "稿件" :
  id.startsWith("t1505-") ? "发布与交付" : "检索与雷达";
const formatSize = n => Number(n).toLocaleString("zh-CN");
function namedModule(id) {
  const asset = id.match(/^assets-(first|full)-(\d+)$/);
  const name = asset ? formatSize(asset[2]) + " 条 · " + (asset[1] === "first" ? "首屏数据" : "读取全部") : scenarios[id];
  assert(name, id + " 没有对应的操作说明");
  return name;
}

export function reaches(row, target = 100) {
  if (!phases.includes(row.phase) || !Number.isFinite(target) || target <= 0) return false;
  return ["m","w"].every(platform => {
    const stat = row[platform];
    return stat?.n === pairCount[row.phase] && ["p50","p95"].every(key => {
      const value = stat.ratio?.[key], interval = stat.ci95?.[key];
      return Number.isFinite(value) && value >= target && Array.isArray(interval) &&
        interval.length === 2 && interval.every(Number.isFinite) &&
        interval[0] >= target && interval[1] >= interval[0];
    });
  });
}

function describeFile(raw, name, platform, format, count, revision) {
  assert(raw.valid && raw.status === "valid" && !raw.issues.length, name+" 未通过");
  assert.equal(raw.platform, platforms[platform]);
  assert.equal(raw.format, format);
  assert.equal(raw.method.repetitions, 10000);
  const expected = format === "module" ? phases : [name.includes("-cold") ? "cold" : "hot"];
  if (format === "module") {
    const h = raw.header;
    assert(h.baseline === baseline && h.revision === revision && h.platform === raw.platform);
    assert(h.runs === 100 && h.cold === 20 && h.launches === 3 && h.warm === 2 && h.reset === "each");
  } else {
    assert.equal(raw.renderer, "darwin");
    assert.deepEqual(raw.fixtures.viewports, ["1440x900"]);
    assert.deepEqual(raw.fixtures.B.revisions, [revision]);
  }
  assert.equal(raw.counts.warm, expected.includes("hot") ? 6 * count : 0);
  for (const phase of expected) {
    const cases = raw.paths.filter(p => p.phase === phase);
    assert.equal(cases.length, count, name);
    for (const p of cases) {
      assert.equal(p.n, pairCount[phase]);
      assert.equal(p.byOrder.AB.n,p.n/2);
      assert.equal(p.byOrder.BA.n,p.n/2);
      assert(!p.fixedStrata && p.invalid === 0);
      const counts = phase === "hot" ? [34,33,33] : Array(20).fill(1);
      assert.deepEqual(p.launches, counts.map((pairs,i) => ({ launch: i + (phase === "hot" ? 20 : 0), pairs })));
    }
  }
}

// 阈值以原始数值判定。只在最终页面显示时格式化，避免 99.99999999 被提升到 100。
const numeric = value => Number.isFinite(value) ? value : null;
const quantiles = ["p50","p95","max"];
const sampleUnits = {
  ms:"ms cpu visibleMs actionMs inputDelay first loading url actionable frameAfter maxGap longTotal longMax sent firstByte routeEnd LayoutDurationMs RecalcStyleDurationMs TaskDurationMs ScriptDurationMs ThreadTimeMs ProcessTimeMs",
  B:"transferred routeBytes decoded heapStart heapEnd",
  KiB:"rssStartKiB rssEndKiB heapStartKiB heapEndKiB maxRSSKiB",
  次:"fsRead fsWrite gaps50 overBudget long errors requests dispatch earlierRouteCount routeCount routeErrors otherQueryCount extra.calls extra.sql extra.driverQueries",
  行:"extra.rows extra.assetRows extra.fileRows",
  个:"cardCount dom",
  帧:"frames",
};
const sampleUnit = new Map(Object.entries(sampleUnits).flatMap(([unit,keys]) =>
  keys.split(" ").map(key => [key,unit])));
export function metricUnit(metric) {
  if (metric.startsWith("extra.calls.")) return "次";
  const unit = sampleUnit.get(metric);
  assert(unit,"缺少单位 "+metric);
  return unit;
}
// maxRSS 是一个进程从创建到采样点的累计最高值。热测首行是预热，之前已完成装载和造数。
export function modulePeaks(data) {
  return Array.from(Map.groupBy(data, row => row.launch), ([launch, rows]) => {
    const phase = rows.at(-1).phase;
    assert(phases.includes(phase), "本次启动缺少实测");
    const read = side => {
      const beforeKiB = rows[0][side].initial[2];
      let finalKiB = beforeKiB;
      for (const row of rows) {
        const { initial, end } = row[side];
        assert(finalKiB <= initial[2] && initial[2] <= end[2], "同一进程的累计峰值倒退");
        finalKiB = end[2];
      }
      return { beforeKiB, finalKiB };
    };
    return { launch, phase, A:read("A"), B:read("B") };
  });
}
const series = stats => stats && Object.fromEntries(quantiles.map(q => [q,numeric(stats[q])]));
export function compact(data) {
  if (!data?.A || !data?.B) return null;
  return {
    n:data.n, A:series(data.A), B:series(data.B),
    ratio:series(data.ratio),
    ci95:data.ci95 && Object.fromEntries(["p50","p95"].map(q => [q, data.ci95[q]?.map(numeric) ?? null])),
  };
}
export const csv = rows => "\uFEFF"+rows.map(row => row.map(v => '"'+String(v ?? "").replaceAll('"','""')+'"').join(",")).join("\r\n")+"\r\n";

function sameHash(hashes, file, expected) {
  assert.match(expected, /^[a-f0-9]{64}$/, "缺少输入摘要 " + file);
  assert.equal(hashes[file], expected, "输入摘要不符 " + file);
}

// 构建和快照可以跨次运行复用。由服务、采样和路由归属三份清单交叉核验原始文件。
export function verifyInputs(label, service, tree, native, files) {
  assert(service.lifecycleValid && service.start === 0 && service.count === 23);
  assert.equal(service.trials.length, 23);
  assert.equal(tree.trials.length, 23);
  for (const data of [service, tree, native]) assert.equal(data.label, label);
  const report = label + "-page-service.json";
  sameHash(native.inputs, report, files[report]);
  const inputs = Object.fromEntries(service.inputs.map(r => [r.name,r.sha256]));
  assert.equal(Object.keys(inputs).length, service.inputs.length, "服务输入重复");
  for (const [launch, trial] of service.trials.entries()) {
    const id = label + "x" + launch, mark = "pair-" + id;
    const sample = tree.trials[launch];
    for (const r of [trial, sample]) {
      assert(r.launch === launch && r.trial === id && r.order === (launch % 2 ? "BA" : "AB"),
        id + " 启动编号或顺序不符");
    }
    for (const suffix of [".ready.json", ".closed.json"]) {
      sameHash(tree.hashes, mark + suffix, inputs[mark + suffix]);
    }
    assert.match(tree.hashes[mark + ".tree.jsonl"], /^[a-f0-9]{64}$/);
    for (const k of sides) {
      const file = (k === "A" ? service.a : service.b) + "/usage-" + id + ".jsonl";
      sameHash(native.inputs, file, inputs[file]);
      sameHash(tree.hashes, file, inputs[file]);
      const t = sample.boundaries[k], s = trial[k];
      assert(t.app === s.app && t.started === s.started && Number.isFinite(t.exitAtMs) &&
        Math.abs(t.elapsedMs - s.process.elapsedMs) < 0.001, id + " " + k + " 进程或时钟不符");
    }
  }
  const coverage = sampleCoverage(tree.trials);
  assert.deepEqual(tree.coverage, coverage, "资源覆盖范围不符");
  for (const phase of phases) {
    const { observedPairs, expectedPairs } = coverage[phase];
    assert.equal(!!tree.launchGroups[phase], observedPairs === expectedPairs, phase + " 资源覆盖与汇总不符");
  }
  return coverage;
}

export function verifySurface(file, native, files, service, menu) {
  for (const suffix of [".jsonl","-stat.json"]) sameHash(native.inputs, file + suffix, files[file + suffix]);
  // 跨端复制后允许文件名不同。菜单请求由独立的路由归属器核验。
  if (!menu && service.galleryFiles) {
    assert(service.inputs.some(x => x.name.endsWith(".jsonl") && !x.name.includes("/") &&
      x.sha256 === files[file + ".jsonl"]), file + " 与服务使用的页面样本不同");
  }
}

// 收束素材专项后，已完整配对的首屏与四组工作流各用实测版本。全矩阵入口仍要求全套样本。
export function workflowModules(os, assetRevision, revision) {
  assert(Object.hasOwn(platforms, os));
  for (const rev of [assetRevision, revision]) assert.match(rev, /^[a-f0-9]{40}$/);
  return matrix.filter(([job]) => ["a20-first","project","author","discover","deliver"].includes(job))
    .map(([job,n]) => job === "a20-first" ? [os+"f-"+job,n,assetRevision] : [os+"n10-"+job,n,revision]);
}
export function workflowReport(root, assetRevision, revision) {
  return collect(root,revision,Object.keys(platforms),assetRevision,true);
}
export function reports(root, revision, osList = Object.keys(platforms), moduleRevision = revision) {
  return collect(root,revision,osList,moduleRevision,false);
}
function collect(root,revision,osList,moduleRevision,workflowsOnly) {
  assert.match(moduleRevision, /^[a-f0-9]{40}$/);
  assert.match(revision, /^[a-f0-9]{40}$/);
  const files = {}, source = {}, byCase = new Map();
  const all = [["系统","分组","操作","批次","指标","单位","预期对数","实测对数","A有效","B有效",
    "旧版P50","新版P50","旧版P95","新版P95","旧版最大值","新版最大值",
    "P50倍数","P50下界","P50上界","P95倍数","P95下界","P95上界","AB顺序P50倍数","BA顺序P50倍数","来源"]];
  const get = name => {
    const bytes = readFileSync(join(root,name));
    const hash = sha256(bytes);
    assert(!files[name] || files[name] === hash);
    files[name] = hash;
    return bytes;
  };
  const json = name => JSON.parse(get(name).toString("utf8"));
  for (const os of osList) {
    const record = (section,id,caption,phase,n,metric,unit,stat,origin,byOrder,show) => {
      assert(section && id && caption && phases.includes(phase) && n > 0 && Number.isInteger(n));
      all.push([systemLabel(os,section),section,caption,phase,metric,unit,n,stat?.n,stat?.A?.n,stat?.B?.n,
        ...quantiles.flatMap(q => sides.map(k => numeric(stat?.[k]?.[q]))),
        ...["p50","p95"].flatMap(q => [numeric(stat?.ratio?.[q]),numeric(stat?.ci95?.[q]?.[0]),numeric(stat?.ci95?.[q]?.[1])]),
        ...["AB","BA"].map(o => numeric(byOrder?.[o]?.metrics[metric]?.ratio?.p50)), origin]);
      if (!show) return;
      const key = [section,id,phase,metric].join("|");
      const entry = byCase.get(key) ?? { section, id, caption, phase, metric, unit, n };
      assert(!Object.hasOwn(entry,os));
      assert(entry.caption === caption && entry.n === n && entry.unit === unit);
      entry[os] = compact(stat);
      byCase.set(key,entry);
    };
    const host = source[os] = { locks:[],modules:[],surfaces:[] };
    const fromSamples = (name, format, count, expectedRevision = revision) => {
      const raw = json(name+"-stat.json");
      describeFile(raw,name,os,format,count,expectedRevision);
      const samples = get(name+".jsonl");
      assert.equal(sha256(samples),raw.inputSha256);
      const data = samples.toString("utf8").trim().split(/\r?\n/).map(line => JSON.parse(line));
      if (format === "module") {
        const header = data.shift();
        assert.deepEqual(header,raw.header);
        assert.equal(data.length,count*126);
        assert(data.every(r => r.A.hash && r.A.hash===r.B.hash && !r.failed));
        const log = get(name+".log").toString("utf8");
        assert(log.includes("PAIRS_DONE "+header.name+" 100 20"), "未正常结束 "+name);
        if (header.name === "projectbench") assert.equal(log.split("PROJECT_BEHAVIOR").length-1,46);
        const { os:version,version:node,arch,processor,threads,mem } = header;
        const env = { version,node,arch,processor,threads,mem };
        assert.deepEqual(host.device ?? env,env);
        host.device = env;
        const peaks = modulePeaks(data);
        assert.equal(peaks.length,23);
        host.modules.push({ name, rows:data.length, sha256:raw.inputSha256, peaks });
      } else {
        assert(data.every(r => !r.error && r.data.valid && r.data.trusted && !r.data.routeErrors));
        assert.equal(data.length, count*(name.includes("-cold") ? 20 : 106)*2);
        host.surfaces.push({ name, rows:data.length, sha256:raw.inputSha256 });
      }
      return raw;
    };
    const addPath = (section,id,title,p,main,origin) => {
      assert(p.metrics[main]?.n === p.n);
      for (const column of sampleColumns(section,main,Object.keys(p.metrics))) {
        const { metric, show } = column;
        record(column.section,id,title,p.phase,p.n,metric,metricUnit(metric),p.metrics[metric],origin,p.byOrder,show);
      }
    };
    const jobs = workflowsOnly ? workflowModules(os,moduleRevision,revision) :
      matrix.map(([job,count]) => [os+"f-"+job,count,moduleRevision]);
    for (const [name,count,expectedRevision] of jobs) {
      const stat = fromSamples(name,"module",count,expectedRevision);
      for (const p of stat.paths) {
        if (p.phase === "warm") continue;
        addPath(moduleSection(p.id),p.id,namedModule(p.id),p,"ms",name+".jsonl");
      }
    }
    if (workflowsOnly) continue;
    for (const large of [true,false]) {
      const label = os+(large ? (os==="m" ? "g":"f") : "n");
      const name = label+"-page", size = large ? 20000 : 26;
      const service = json(name+"-service.json"), tree = json(name+"-tree.json");
      const native = json(name+"-native.json"), ref = service.identity;
      const coverage = verifyInputs(label,service,tree,native,files);
      assert.equal(ref.platform,platforms[os]);
      assert.equal(tree.platform,platforms[os]);
      assert.equal(ref.size,size);
      assert.equal(ref.A.revision, large ? control : baseline);
      assert.equal(ref.B.revision, revision);
      assert.deepEqual(native.identity,ref);
      assert.equal(tree.identity.seedHash,ref.seedHash);
      assert.equal(tree.identity.snapshot,ref.snapshot);
      for (const k of sides) {
        assert(tree.identity[k]===ref[k].revision && tree.identity["build"+k]===ref[k].build);
      }
      if (large) assert(service.requestsComplete && service.idleStatus === "observed600s" && service.galleryFiles === 2);
      assert.equal(native.verifiedStarts,126,"缺少启动文档的版本顺序核对");
      const lock = { label,identity:ref, verifiedStarts:native.verifiedStarts, idle:large ? service.trials[20].idle : undefined,
        nativeUnpaired:native.notes.length, boot:service.summary.startup, tree:tree.launchGroups,
        treeCoverage:coverage, treeNotes:tree.notes,
        prefetch:Object.fromEntries(sides.map(k => [k, service.trials.reduce((sum,t) => {
          const p = t[k].assets.prefetch;
          sum.open += p.open;
          sum.search += p.search;
          sum.incomplete += p.missingFinish;
          return sum;
        },{open:0,search:0,incomplete:0})])) };
      // 启动、预热、画面切换、推测预取及退出全部保留。热测的三次启动各自
      // 包含 36、35、35 对，按整批加总，不能把三轮当成 100 对独立样本。
      lock.traffic = {};
      const trafficKeys = [
        "connections","receivedBytes","sentBytes","started","expected403","favicon404","other4xx","errors5xx",
        "unfinished","finishes","assets","dispatch","prefetch",
      ].sort();
      for (const phase of phases) {
        const selected = service.trials.filter(t => (t.launch < 20) === (phase === "cold"));
        const totals = lock.traffic[phase] = {};
        for (const k of sides) {
          const rows = selected.map(t => t[k].traffic);
          assert(rows.every(Boolean), "缺少整轮连接用量 " + label);
          for (const row of rows) assert.deepEqual(Object.keys(row).sort(), trafficKeys, "整轮计数项不一致");
          totals[k] = Object.fromEntries(trafficKeys.map(key => {
            assert(rows.every(r => Number.isSafeInteger(r[key]) && r[key] >= 0));
            return [key, rows.reduce((sum,r) => sum + r[key], 0)];
          }));
        }
        if (phase === "cold") {
          const vectors = Object.keys(totals.A).map(name => ({
            name, A:selected.map(t => t.A.traffic[name]), B:selected.map(t => t.B.traffic[name]),
          }));
          const stats = pairedStatistics(selected.map(t => ({phase,launch:t.launch})), vectors);
          for (const [key, stat] of Object.entries(stats)) {
            record("整轮网络",size+"-"+key,formatSize(size)+" 条 · 完整服务会话",phase,20,key,
              key.endsWith("Bytes") ? "B" : "次",stat,name+"-service.json",null,false);
          }
        }
      }
      host.locks.push(lock);
      for (const phase of phases) {
        const stem = name+"-"+phase;
        for (const menu of large ? [false] : [false,true]) {
          const file = stem+(menu ? "-menu" : "");
          const stats = fromSamples(file,menu?"menu":"gallery",menu ? routes.length : 2);
          verifySurface(file,native,files,service,menu);
          assert.deepEqual(stats.fixtures.seedHashes,[ref.seedHash]);
          for (const k of sides) {
            assert.deepEqual(stats.fixtures[k].revisions,[ref[k].revision]);
            assert.deepEqual(stats.fixtures[k].builds,[ref[k].build]);
          }
          for (const p of stats.paths) {
            if (p.phase === "warm") continue;
            const description = menu ? menuLabels.get(p.id) : formatSize(size)+" 条 · "+
              (p.search ? "搜索指定素材" : "打开素材中心");
            const caption = menu ? "侧栏 · "+description : description;
            const id = size+"-"+p.id;
            assert(description);
            addPath(menu?"菜单切换":"页面操作",id,caption,p,"visibleMs",file+".jsonl");
            const route = native.paths.find(r => r.id === p.id && r.phase === phase);
            assert(route && route.n === p.n && Number.isInteger(route.paired) && route.paired >= 0 && route.paired <= p.n);
            assert(route.paired === p.n ? route.ms?.n === p.n : route.ms === null);
            record("本机服务",id,caption,phase,p.n,"durationMs","ms",route.ms ?? {n:route.paired},name+"-native.json",null,true);
          }
        }
      }
      const initial = tree.trials.slice(0,20), boots = service.trials.slice(0,20);
      const startData = [
        ["startupMs","启动至本机就绪","ms",true],
        ["cpuMs","一轮服务树 CPU","ms",false],
        ["sampledPeakRssMiB","服务树采样峰值","MiB",false],
        ["readMiB","服务树读取","MiB",false],
        ["writeMiB","服务树写入","MiB",false],
        ["maxRSSKiB","服务进程历史峰值","KiB",true],
      ];
      for (const [key,title,unit,isApp] of startData) {
        const observations = isApp ? boots : initial;
        const read = side => observations.map(r => (key === "startupMs" ? r[side].startup :
          key === "maxRSSKiB" ? r[side].process : r[side])[key]);
        const inputs = observations.map(r => ({phase:"cold",launch:r.launch}));
        // 缺失进程树采样只影响该组树指标。保留覆盖对数，禁止用余下几对替代整批。
        const stats = !isApp && coverage.cold.observedPairs !== coverage.cold.expectedPairs
          ? { n:coverage.cold.observedPairs }
          : pairedStatistics(inputs,[{name:key,A:read("A"),B:read("B")}])[key];
        record("启动与资源",size+"-"+key,formatSize(size)+" 条 · "+title,"cold",20,key,unit,stats,
          name+(isApp ? "-service.json":"-tree.json"),null,true);
      }
    }
  }
  const rows = [...byCase.values()];
  const combined = rows.map(row => {
    assert(osList.every(key => Object.hasOwn(row,key)));
    return { ...row, hundred:row.unit === "ms" && row.section !== "最大帧间隔" &&
      !["启动与资源","模块 CPU"].includes(row.section) && reaches(row) };
  });
  return { source, files, csv:csv(all), view:{revision,moduleRevision,baseline,control,rows:combined} };
}

if (import.meta.main) {
  const keys = ["root","revision","module-revision","template","out"];
  const {values:opts} = parseArgs({ options:Object.fromEntries(keys.map(k => [k,{type:"string"}])) });
  const report = reports(opts.root,opts.revision,undefined,opts["module-revision"]);
  const template = readFileSync(opts.template,"utf8");
  const pattern = /(<script id="measurements" type="application\/json">)[\s\S]*?(<\/script>)/;
  assert(pattern.test(template));
  const data = JSON.stringify(report.view).replaceAll("<","\\u003c");
  const html = template.replace(pattern,(_,a,b) => a+data+b);
  const deliver = {
    "comparison.csv":report.csv,
    "performance.html":html,
    "measurement-sources.json":JSON.stringify({
      revision:opts.revision,moduleRevision:report.view.moduleRevision,baseline,control,
      inputs:report.files, sources:report.source, resultsSha256:sha256(report.csv),
    },null,2)+"\n",
  };
  for (const [file,value] of Object.entries(deliver)) {
    assert.equal(basename(file),file);
    writeFileSync(join(opts.out,file),value,{ flag:"wx" });
    console.log(file,Buffer.byteLength(value),sha256(value));
  }
}
