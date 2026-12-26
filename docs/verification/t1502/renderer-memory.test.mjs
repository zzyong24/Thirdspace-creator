import test from "node:test";
import assert from "node:assert/strict";
import { rendererMemory, summarizeMemory } from "./renderer-memory.mjs";

function input() {
  return Array.from({length:16}, (_,i) => {
    const pair = Math.floor(i/4)-2, order = pair%2 ? "BA" : "AB";
    const key = order[Math.floor(i/2)%2], search = Boolean(i%2);
    return {
      key, search, order, pair, phase: pair<0?"warm":"hot", launch:0,
      renderer:"darwin", platform:"win32", build:"app-"+key, revision:"sha-"+key,
      size:20000, snapshot:"same", seedHash:"fixture",
      data:{valid:true,trusted:true,interactive:true,cardCount:search?1:24},
      memory:{usedBytes:100+i, beforeBytes:200+i, totalBytes:300, nodes:12, listeners:25, documents:2},
    };
  });
}

test("内存分开报告两次操作，丢弃两对预热但不裁掉慢样本", () => {
  const stats = summarizeMemory(input(),2);
  assert.equal(stats.summary.open.A.usedBytes.p50,108);
  assert.equal(stats.summary.search.B.usedBytes.max,113);
  assert.equal(stats.summary.search.A.usedBytes.last,115);
  assert.equal(stats.summary.open.B.usedBytes.first,110);
});

test("少记录、回收指标缺失、回执不实或错用机器时不计算", () => {
  for (const patch of [
    rows => rows.pop(), rows => delete rows[2].memory.usedBytes, rows => rows[1].data.trusted=false,
    rows => rows[1].platform="darwin", rows => rows[3].snapshot="other",
    rows => rows.reverse(), rows => rows[5].memory.totalBytes=0,
    rows => rows[6].memory.usedBytes=500,
  ]) {
    const rows = input();
    patch(rows);
    assert.throws(() => summarizeMemory(rows,2));
  }
});

test("只在验收页与归属都正确时回收，并在结束后复核", async () => {
  const calls = [];
  let reads = 0;
  const page = {
    evaluate:async()=>++reads !== 1,
    snapshot:async()=>calls.push("snapshot"),
    cdp:async(name)=>{
      calls.push(name);
      if(name==="Runtime.getHeapUsage") return {usedSize:20,totalSize:60};
      if(name==="Memory.getDOMCounters") return {documents:2,nodes:10,jsEventListeners:4};
    },
  };
  await assert.rejects(rendererMemory(page,"test","g"),/回收前/);
  assert.deepEqual(calls,[]);
  assert.equal((await rendererMemory(page,"test","g")).usedBytes,20);
  assert.equal(reads,3);
  assert.deepEqual(calls,["Runtime.getHeapUsage","HeapProfiler.collectGarbage","Runtime.getHeapUsage","Memory.getDOMCounters","snapshot"]);
});
