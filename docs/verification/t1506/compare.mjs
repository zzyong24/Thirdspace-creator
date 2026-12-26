import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";

const versions = {
  before:"cf16f8077a3030d3decaad057210aafd29e24f5a",
  after:"59924c48c0c2dde214391b494f3c8e8eeaf5f3dd",
};
const verified = new Map();
function verifySources(sha256,side) {
  // 保留两端原始文件摘要。只接受同一个 Git 对象的 LF 或 CRLF 签出结果。
  if (!verified.has(side)) {
    const choices = ["browser-pool.ts","chromium-guard.ts"].map(file=>{
      const source=execFileSync("git",["show",versions[side]+":ai-worker/src/runtime/browser/"+file],
        {cwd:import.meta.dirname,encoding:"utf8"});
      assert(!source.includes("\r"));
      return [source,source.replaceAll("\n","\r\n")].map(text=>createHash("sha256").update(text).digest("hex"));
    });
    verified.set(side,choices);
  }
  assert(sha256.every((digest,i)=>verified.get(side)[i].includes(digest)), "当前样本的读取池或启动守卫与目标提交不匹配");
}

export function checkOccupancy(sample, os) {
  assert.equal(sample.os,os);
  assert.equal(sample.node,"v25.9.0");
  assert.equal(sample.rounds,25);
  assert.equal(sample.sha256.length,2);
  assert(sample.sha256.every(digest=>/^[0-9a-f]{64}$/.test(digest)));
  const groups = ["closePending","closeRejected","launchPending","active"];
  assert.deepEqual(Object.keys(sample.results).sort(),groups.slice().sort());
  let served = 0;
  for(const kind of groups) {
    const {independent,attempts,opened,closed}=sample.results[kind];
    assert(Number.isInteger(independent) && independent >= 0 && independent <= sample.rounds);
    assert.equal(opened,sample.rounds*2);
    assert.equal(closed,opened);
    const perRound = kind==="active" ? 0 : kind==="closePending" ? 1 : 2;
    assert.equal(attempts,sample.rounds*perRound);
    served += independent;
  }
  return {served,total:sample.rounds*groups.length};
}

// 各故障集合的分母和基线不同。不能将这些计数当成真实网站成功率。
export function compareBrowser(samples) {
  assert(samples.occupancy);
  const output = {};
  for (const [key, os] of [
    ["mac", "darwin"],
    ["windows", "win32"],
  ]) {
    output[key] = {};
    for (const side of ["before", "after"]) {
      const pool = samples.identity[key][side];
      const life = samples.lifecycle[key][side];
      assert.equal(life.os, os);
      assert.equal(pool.platform, os);
      assert.equal(life.rounds, 25);
      assert.equal(pool.rounds, 25);
      const checks = [
        life.wipeFailure,
        life.cancelDuringNewPage,
        life.closeFailure,
      ];
      assert(
        checks.every(
          (r) => Number.isInteger(r.ok) && r.ok >= 0 && r.ok <= life.rounds,
        ),
      );
      const cases = Object.values(pool.results);
      assert.equal(cases.length, 8);
      const sum = (name) => cases.reduce((s, r) => s + r[name], 0);
      assert.equal(sum("opened"), 375);
      assert.equal(sum("closed"), 375);
      assert.equal(sum("busy") + sum("queued") + sum("leaked"), 0);
      const result = {
        passed: checks.reduce((s, r) => s + r.ok, 0),
        scenarios: checks.length * life.rounds,
        identities: cases.length * pool.rounds,
        staleShown: sum("staleShown"),
        staleSaved: sum("staleSaved"),
        extraWipes: sum("extraWipes"),
        coldWipes: sum("coldWipes"),
        conflicts: sum("conflicts"),
      };
      {
        const sample = samples.occupancy[key][side];
        result.occupancy = checkOccupancy(sample, os);
        verifySources(sample.sha256,side);
        if (side === "after") {
          assert.notDeepEqual(sample.sha256, samples.occupancy[key].before.sha256);
          assert.equal(result.occupancy.served,result.occupancy.total);
        }
      }
      if (side === "after") {
        assert.equal(result.passed, result.scenarios);
        assert.equal(result.staleShown + result.staleSaved, 0);
        assert.equal(pool.results.same.extraWipes, 0);
        assert.equal(life.wipeFailure.queued, 0);
        assert.equal(life.closeFailure.premature + life.closeFailure.unsafe, 0);
        assert(checks.every((r) => r.stalled === 0 && r.leaked === 0));
      }
      output[key][side] = result;
    }
  }
  return output;
}
if (import.meta.main)
  console.log(
    JSON.stringify(
      compareBrowser(
        JSON.parse(readFileSync(new URL("./samples.json", import.meta.url))),
      ),
    ),
  );
