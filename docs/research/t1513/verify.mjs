import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const load = file => JSON.parse(readFileSync(new URL(file, import.meta.url), "utf8"));
const median = values => {
  const sorted = [...values].sort((a, b) => a - b);
  const i = Math.floor(sorted.length / 2);
  return (sorted[i] + sorted[sorted.length - i - 1]) / 2;
};
const base = load("baseline.json");
const paired = load("paired.json");
const discover = ["initialize", "config/read"];
const reads = ["account/read", "account/read"];
for (const os of ["darwin", "win32"]) {
  const a = base[os], b = paired[os];
  for (const data of [a, b]) {
    assert.equal(data.os, os);
    assert.equal(data.node, "v25.9.0");
    assert.equal(data.codex ?? data.version, "0.159.3");
  }
  assert.equal(a.mode, "local");
  assert.equal(a.rows.length, 6);
  const cold = a.rows.map(row => {
    assert.deepEqual(row.phases.map(([method]) => method),
      [...discover, "close", ...discover, "account/read", "close"]);
    const ms = row.phases[5][1];
    assert(ms > row.ms / 2 && ms <= row.ms);
    return ms;
  });
  assert.equal(b.rows.length, 8);
  const first = [], second = [], empty = [], thread = [];
  for (const [index, row] of b.rows.entries()) {
    const local = index % 4 === 1 || index % 4 === 2;
    assert.equal(row.mode, local ? "local" : "empty");
    assert(row.ok && row.close > 0 && row.ready > 0);
    assert.deepEqual(row.rpc.map(step => step.method), local
      ? [...discover, ...discover, ...reads, "thread/start", "mcpServerStatus/list", "account/read", "model/list"]
      : [...discover, ...reads]);
    for (const step of row.rpc) {
      assert(step.ms >= 0 && !step.error);
      if (step.method === "account/read") {
        assert.equal(step.loggedIn, local);
        assert.equal(step.routed, local);
      }
    }
    const [initial, again, after] = row.rpc.filter(step => step.method === "account/read");
    if (!local) {
      empty.push(initial.ms);
      continue;
    }
    assert(row.models > 0 && initial.ms > 50 * Math.max(again.ms, after.ms));
    first.push(initial.ms);
    second.push(again.ms);
    thread.push(row.rpc.find(step => step.method === "thread/start").ms);
  }
  assert(median(first) > 50 * median(empty));
  console.log(os, "中位数（毫秒）", Object.fromEntries(Object.entries({
    cold, first, second, empty, thread,
  }).map(([key, values]) => [key, +median(values).toFixed(2)])));
}
