import assert from "node:assert/strict";
import test from "node:test";
import { diagnosticReport } from "./diagnostics.mjs";

function fixture(file) {
  const node = "v25.9.0";
  if (file.startsWith("schema")) {
    const sample = Array(30).fill(0.02);
    return {
      node,
      local:{zodOk:sample, zodInvalid:sample, compileAndNormalize:sample, badBraces4096:sample.slice(0,12)},
      network:["format","empty"].flatMap(mode=>Array.from({length:6},(_,i)=>{
        const requests=mode==="format"?3:2;
        return {mode, requests, settled:requests, warmup:i===0, ms:i===0?300:5, saved:0, reason:"STRUCTURED_OUTPUT_INVALID"};
      })),
    };
  }
  return {
    node, os:file.includes("-m-")?"darwin":"win32",
    engine:file.includes("codex")?"codex":"pi",
    retained:[5,15,25,35,45].map(turn=>({turn,rss:1048576,heapUsed:1000,external:300,arrayBuffers:100,maxRSSKiB:1280})),
    columns:["first","done","requests","ledger"],
    rows:Array.from({length:45},()=>[230,280,1,1]),
  };
}
test("固定回复和错误预算独立检查，保留第五轮到第四十五轮五个采样点",()=>{
  const report=diagnosticReport(fixture);
  assert.equal(report.darwin.schema.failures.format.max,5);
  assert.equal(report.win32.schema.failures.empty.requests,2);
  assert.deepEqual(report.win32.pi.after.turn,[5,15,25,35,45]);
  assert.equal(report.darwin.codex.before.turns,45);
});
test("拒绝少样本、未结算、错误写入、网络重放或漏采内存",()=>{
  for(const [file,mutate] of [
    ["schema11-m.json",d=>d.network.pop()],
    ["schema11-w.json",d=>d.network[6].settled--],
    ["schema11-w.json",d=>d.network[1].saved++],
    ["ret13-m-b-codex.json",d=>d.rows[44][2]++],
    ["ret13-w-a-pi.json",d=>d.retained[1].turn++],
    ["ret13-m-a-codex.json",d=>delete d.retained[1].rss],
  ]) {
    assert.throws(()=>diagnosticReport(name=>{
      const d=fixture(name);
      if(file===name) mutate(d);
      return d;
    }));
  }
});

test("收尾批次只能读取对应的 45 轮数据，不能误用第一轮", () => {
  const latest=[];
  diagnosticReport(file => { latest.push(file); return fixture(file); }, "ret18");
  assert.equal(latest.filter(file => file.startsWith("ret18-")).length,8);
  assert.equal(latest.filter(file => file.startsWith("ret17-")).length,0);
  const seen=[];
  diagnosticReport(file => { seen.push(file); return fixture(file); }, "ret17");
  assert.equal(seen.filter(file => file.startsWith("ret17-")).length,8);
  assert.equal(seen.filter(file => file.startsWith("ret13-")).length,0);
  assert.throws(() => diagnosticReport(fixture, "../unrelated"));
});
