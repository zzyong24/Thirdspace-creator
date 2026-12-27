import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const read = name => readFileSync(new URL(name, import.meta.url), "utf8");
const data = JSON.parse(read("measurements.json"));
const median = xs => {
  const a = [...xs].sort((x, y) => x - y);
  assert(a.length && a.every(x => Number.isFinite(x) && x > 0));
  return (a[Math.floor(a.length / 2)] + a[Math.floor((a.length - 1) / 2)]) / 2;
};
const report = (key, xs) => {
  const n = xs.length;
  const sorted = [...xs].sort((a, b) => a - b);
  console.log(key, n, median(xs).toFixed(2), sorted[Math.ceil(n * .95) - 1].toFixed(2));
};
if (process.argv.includes("--check-source")) {
  for (const [file, expected] of Object.entries(data.production)) {
    const code = read("../../../ai-worker/src/execution/" + file).replaceAll("\r\n", "\n");
    assert.equal(createHash("sha256").update(code).digest("hex"), expected);
  }
}
console.log("分组 样本数 中位数(毫秒) P95(毫秒)");
for (const os of ["darwin", "win32"]) {
  const d = data[os];
  assert.equal(d.network.length, 5);
  report(os + "/TLS对照", d.network.map(([http, dns, tcp, tls, first, total]) => {
    assert.equal(http, 405);
    assert(0 < dns && dns <= tcp && tcp < tls && tls <= first && first <= total);
    return (tls - tcp) * 1000;
  }));
  assert(d.catalog.matched.includes("gpt-6.1-sol"));
  assert.equal(d.paired.rows.length, 12);
  assert.equal(d.paired.codex, "0.159.3");
  assert.equal(d.paired.os, os);
  for (const [i, row] of d.paired.rows.entries()) {
    const before = [0, 3].includes(i % 4);
    assert.equal(row.version, before ? "before" : "after");
    assert.equal(row.round, 1 + Math.floor(i / 2));
    assert(row.ok && row.routed && row.account.length === 1);
    assert.equal(row.starts, before || row.round === 1 ? 2 : 1);
    assert.equal(row.starts, row.closed);
    // account 从请求包装器入口开始计时，preAccount 在校验参数后才截点，两者有毫秒级重叠。
    assert(row.preAccount > 0 && row.account[0] > 0);
    assert(row.ready >= Math.max(row.preAccount, row.account[0]));
    assert(row.preAccount + row.account[0] - row.ready <= 1);
    assert(row.thread > 0 && row.verified >= row.ready + row.thread && row.total >= row.verified);
  }
  for (const mode of ["before", "after"]) {
    const name = os + "/" + mode;
    const setup = d.setup[mode];
    assert.equal(setup.mode, "stub");
    assert.equal(setup.os, os);
    assert.equal(setup.version, "0.159.3");
    assert.equal(setup.rows.length, 12);
    for (const [i, row] of setup.rows.entries()) {
      assert.equal(row.disabled, 2);
      assert.equal(row.initializations, mode === "before" || !i ? 2 : 1);
      assert.equal(row.phases.filter(([method]) => method === "account/read").length, 1);
      assert.equal(row.phases.filter(([method]) => method === "close").length, row.initializations);
    }
    report(name + "/隔离配置", setup.rows.slice(1).map(row => row.ms));
    const pairs = d.paired.rows.filter(r => r.version === mode && r.round > 1);
    for (const key of ["preAccount", "account", "ready", "thread", "verified"]) {
      report(name + "/" + key, pairs.map(r => key === "account" ? r.account[0] : r[key]));
    }
    for (const phase of ["initialControlled", "controlled"]) {
      const sample = d[phase][mode];
      assert.equal(sample.rows.length, 12);
      assert.equal(sample.os, os);
      assert.equal(sample.engine, "codex");
      const values = sample.rows.map(row => Object.fromEntries(sample.columns.map((key, i) => [key, row[i]])));
      for (const row of values) {
        assert.equal(row.requests, 1);
        assert.equal(row.ledger, 1);
        assert(row.done >= row.first && row.first >= row.toUpstream);
      }
      report(name + "/" + phase, values.slice(1).map(row => row.first));
      report(name + "/" + phase + "/上游收到", values.slice(1).map(row => row.toUpstream));
    }
    for (const phase of ["defaultModel", "fixedModel"]) {
      const batch = d[phase][mode];
      assert.equal(batch.os, os);
      assert.equal(batch.node, "v25.9.0");
      assert.equal(batch.engine, "codex");
      assert.equal(batch.errors, 0);
      assert.equal(batch.rows.length, 4);
      if (phase === "fixedModel") assert.equal(batch.model, "gpt-6.1-sol");
      assert(batch.rows.every(row => row.ok && row.first > 0 && row.done >= row.first && row.ledger === 1));
      report(name + "/" + phase + "/" + batch.model, batch.rows.map(row => row.first));
    }
  }
}
const { experiment } = data;
assert.equal(experiment.os, "win32");
assert.equal(experiment.codex, "0.159.3");
assert.equal(experiment.rows.length, 12);
for (const [i, row] of experiment.rows.entries()) {
  const altered = [1, 2].includes(i % 4);
  assert(row.ok && row.routed && row.implicit && row.configs === 2 && row.ms.length === 1);
  assert.equal(row.mode, altered ? "single" : "default");
  assert.equal(!!row.applied, altered);
  assert.equal(!!row.readback, altered);
}
for (const mode of ["default", "single"]) {
  report("仅诊断/" + mode, experiment.rows.filter(row => row.mode === mode).map(row => row.ms[0]));
}
