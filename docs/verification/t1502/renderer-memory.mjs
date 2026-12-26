// 独立于计时。只在专用验收页打开素材、切换选择并验证成功后触发一次垃圾回收。
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

export async function rendererMemory(p, origin, group) {
  const state = () => p.evaluate(({ host, id }) =>
    location.origin === host && location.pathname === "/assets" && !document.hidden &&
    localStorage.getItem("creatoros:current-group") === id &&
    !!document.querySelector('button[data-slot=asset-card-button][aria-pressed=true]') &&
    !document.querySelector("[data-slot=route-loading]"), { host: origin, id: group });
  assert(await state(), "回收前页面不符");
  const before = await p.cdp("Runtime.getHeapUsage");
  await p.cdp("HeapProfiler.collectGarbage");
  const after = await p.cdp("Runtime.getHeapUsage");
  const dom = await p.cdp("Memory.getDOMCounters");
  await p.snapshot();
  assert(await state(), "回收后页面不符");
  const values = {
    beforeBytes: before.usedSize, usedBytes: after.usedSize, totalBytes: after.totalSize,
    documents: dom.documents, nodes: dom.nodes, listeners: dom.jsEventListeners,
  };
  for (const value of Object.values(values)) assert(Number.isSafeInteger(value) && value > 0);
  assert(values.totalBytes >= values.usedBytes);
  return values;
}

export function summarizeMemory(rows, pairs) {
  assert(Number.isInteger(pairs) && pairs >= 2 && pairs % 2 === 0 && pairs <= 20);
  assert.equal(rows.length, 4 * (pairs + 2));
  const identity = {};
  const records = [];
  for (const [i, row] of rows.entries()) {
    const pair = Math.floor(i/4) - 2, order = pair % 2 ? "BA" : "AB";
    const key = order[Math.floor(i/2)%2], search = Boolean(i%2);
    assert(row.launch === 0 && row.pair === pair && row.key === key && row.order === order);
    assert(row.phase === (pair < 0 ? "warm" : "hot") && row.search === search);
    assert(row.data.valid && row.data.trusted && row.data.interactive && !row.error);
    assert.equal(row.data.cardCount,search ? 1 : 24);
    assert(["win32","darwin"].includes(row.platform) && row.renderer === "darwin");
    assert(row.size === 20000 || row.size === 26);
    for (const k of ["seedHash","snapshot","size","platform","renderer"]) {
      assert(row[k] && row[k] === (identity[k] ??= row[k]));
    }
    const variant = { build:row.build, revision:row.revision };
    assert(variant.build && variant.revision);
    assert.deepEqual(variant, identity[key] ??= variant);
    const { beforeBytes, usedBytes, totalBytes, documents, nodes, listeners } = row.memory;
    for (const v of [beforeBytes, usedBytes, totalBytes, documents, nodes, listeners]) {
      assert(Number.isSafeInteger(v) && v > 0);
    }
    assert(usedBytes <= totalBytes);
    if (pair >= 0) records.push({ key, search, ...row.memory });
  }
  assert.notEqual(identity.A.build,identity.B.build);
  assert.notEqual(identity.A.revision,identity.B.revision);
  const describe = xs => {
    const sorted = xs.toSorted((a,b) => a-b);
    assert.equal(xs.length,pairs);
    return { n:xs.length, p50:sorted[pairs/2-1], p95:sorted[Math.ceil(pairs*.95)-1],
      max:sorted.at(-1), first:xs[0], last:xs.at(-1) };
  };
  const summary = {};
  for (const [name,search] of [["open",false],["search",true]]) {
    const operation = summary[name] = {};
    for (const key of ["A","B"]) {
      const source = records.filter(r => r.key === key && r.search === search);
      const fields = ["beforeBytes","usedBytes","totalBytes","documents","nodes","listeners"];
      operation[key] = Object.fromEntries(fields.map(k => [k,describe(source.map(r => r[k]))]));
    }
  }
  return { identity, summary, pairs, warm:2, launches:1 };
}

if (import.meta.main) {
  const [file,output,count="20"] = process.argv.slice(2);
  const bytes = readFileSync(file);
  const rows = bytes.toString("utf8").trim().split(/\r?\n/).map(s => JSON.parse(s));
  const report = summarizeMemory(rows,Number(count));
  report.sha256 = createHash("sha256").update(bytes).digest("hex");
  writeFileSync(output, JSON.stringify(report,null,2)+"\n",{flag:"wx"});
  for (const [id,path] of Object.entries(report.summary)) {
    console.log(report.identity.platform,id,report.pairs,path.A.usedBytes.p50,path.B.usedBytes.p50);
  }
}
