// 只读取同目录的去标识化采样，不发请求。运行 node summarize.mjs。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = name => JSON.parse(readFileSync(new URL(name + ".json", import.meta.url), "utf8"));
const round = n => Math.round(n * 1000) / 1000;
function stats(samples) {
  assert(samples.length && samples.every(Number.isFinite));
  const xs = [...samples].sort((a,b) => a-b);
  const n = xs.length;
  return {
    n,
    p50: round((xs[(n - 1) >> 1] + xs[n >> 1]) / 2),
    p95: xs[Math.ceil(0.95 * n) - 1],
  };
}

const clicks = read("mac-clicks").run;
assert.deepEqual(clicks.map(r => r.id), ["old1","new1","new2","old2"]);
const out = {};
for (const platform of ["mac","windows"]) {
  const { runs, columns } = read(platform + "-finalflow");
  assert.deepEqual(runs.map(r => r.stage[0]+r.engine[0]), ["oc","op","nc","np","np","nc","op","oc"]);
  const workerHashes = new Set();
  for (const stage of ["old","new"]) {
    const row = out[platform + "-" + stage] = {};
    const selected = runs.filter(r => r.stage === stage);
    const hashes = new Set(selected.map(r => r.worker));
    assert.equal(hashes.size, 1);
    workerHashes.add(selected[0].worker);
    for (const engine of ["pi","codex"]) {
      const batches = selected.filter(r => r.engine === engine);
      const col = (item, field) => item[columns.indexOf(field)];
      const warm = batches.flatMap(({rows}) => {
        assert.equal(rows.length, 11);
        for (const s of rows) {
          assert.equal(col(s, "requests"), 1);
          assert.equal(col(s, "ledger"), 1);
        }
        return rows.slice(1);
      });
      const values = row[engine] = { cold: batches.map(r => col(r.rows[0], "first")) };
      for (const field of ["first","done","toUpstream","fromUpstream","hostCpu","hostRssMiB"]) {
        values[field] = stats(warm.map(s => col(s,field)));
      }
    }
    const {stream,binding,identity,admission} = read(platform+"-measures"+stage);
    const large = data => data.rows.find(r => r.bytes === 4*1024**2);
    const model = stream.rows.find(r => r.path === "model" && r.bytes === 4*1024**2);
    const bind = large(binding);
    row.model = { ...stats(model.ms), statements:model.statements, bytes:model.lockRowBytes };
    row.pin = { ...stats(large(identity).pin.ms), bytes:large(identity).writeBytes };
    row.usage = stats(bind.usage.ms);
    // 按同一轮的四次记录求和，不能相加四个分位数。
    row.fourWrites = stats(bind.thread.ms.map((_,i) =>
      round(["thread","tool","usage","facts"].reduce((sum,k) => sum + bind[k].ms[i], 0))
    ));
    const admissionRow = admission.rows.find(r => r.engine === "codex" && r.history === 500);
    row.admission = { ...stats(admissionRow.ms), bytes:admissionRow.allRowBytes };
    if (platform !== "mac") continue;
    const groups = clicks.filter(g => g.id.startsWith(stage));
    const warm = groups.flatMap(({ verified, timings, requests }) => {
      assert.equal(timings.length, 11);
      assert.equal(verified, 11);
      assert.equal(requests, 11);
      assert(timings.every(t => t.trusted && t.posts === 1 && t.frame >= t.first));
      return timings.slice(1);
    });
    row.click = {
      cold: groups.map(g => g.timings[0].first),
      gapsOver50: warm.reduce((n,t) => n + t.gapsOver50, 0),
    };
    for (const field of ["first","frame","headers","clickFrameMs","maxIntervalMs","pageTaskMs",
      "pageLayoutMs","toUpstream","upstreamMs","afterUpstream"]) {
      row.click[field] = stats(warm.map(t => t[field]));
    }
  }
  assert.equal(workerHashes.size, 2);
}
console.log(JSON.stringify(out, null, 2));
