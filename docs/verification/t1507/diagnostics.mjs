// 将两台主机的诊断批次投影到预定数字字段。使用内存库和假上游，无凭据或用户内容。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe } from "./compare.mjs";

function times(rows, n) {
  assert.equal(rows.length, n);
  assert(rows.every(ms => Number.isFinite(ms) && ms >= 0));
  const {p50, p95, max} = describe(rows);
  return {n,p50,p95,max};
}
function schema(data) {
  const local = {}, failures = {};
  for (const field of ["zodOk","zodInvalid","compileAndNormalize","badBraces4096"]) {
    local[field] = times(data.local[field], field === "badBraces4096" ? 12 : 30);
  }
  assert.equal(data.network.length, 12);
  for (const [mode,requests] of [["format",3],["empty",2]]) {
    const batch = data.network.filter(row => row.mode === mode);
    assert.equal(batch.length, 6);
    for (const [i,r] of batch.entries()) {
      assert.equal(r.warmup, i === 0);
      assert.equal(r.requests, requests);
      assert.equal(r.settled, requests);
      assert.equal(r.saved, 0);
      assert.equal(r.reason, "STRUCTURED_OUTPUT_INVALID");
    }
    failures[mode] = {requests, settled:requests, saved:0, ...times(batch.slice(1).map(v=>v.ms), 5)};
  }
  return {local, failures};
}

function memory(data, os, engine) {
  assert.equal(data.os, os);
  assert.equal(data.engine, engine);
  assert.deepEqual(data.retained.map(v => v.turn), [5,15,25,35,45]);
  assert.equal(data.rows.length,45);
  const index = key => data.columns.indexOf(key);
  for (const row of data.rows) {
    assert.equal(row[index("requests")],1);
    assert.equal(row[index("ledger")],1);
    assert(row[index("first")] > 0 && row[index("done")] >= row[index("first")]);
  }
  const series = {turns:data.rows.length};
  for (const key of ["turn","rss","heapUsed","external","arrayBuffers","maxRSSKiB"]) {
    const values = data.retained.map(v=>v[key]);
    assert(values.every(n=>Number.isSafeInteger(n) && n >= 0));
    series[key] = values;
  }
  return series;
}

export function diagnosticReport(read, batch = "ret13") {
  assert(["ret13","ret17","ret18"].includes(batch));
  const result = {};
  for(const [key,os] of [["m","darwin"],["w","win32"]]) {
    function load(name) {
      const data = read(name+".json");
      assert.equal(data.node,"v25.9.0");
      return data;
    }
    const host=result[os]={schema:schema(load("schema11-"+key))};
    for (const engine of ["codex","pi"]) {
      const values = host[engine] = {};
      for(const [letter,side] of [["a","before"],["b","after"]]) {
        values[side] = memory(load([batch,key,letter,engine].join("-")), os, engine);
      }
    }
  }
  return result;
}

if (import.meta.main) {
  assert(process.argv[2],"需指定独立运行的证据目录");
  const output = diagnosticReport(file => JSON.parse(
    readFileSync(join(process.argv[2],file),"utf8").trim().split(/\r?\n/).at(-1),
  ), process.argv[3]);
  console.log(JSON.stringify(output,null,2));
}
