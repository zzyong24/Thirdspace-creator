import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { compare, describe } from "./compare.mjs";

const read = () =>
  JSON.parse(readFileSync(new URL("./samples.json", import.meta.url)));
test("小样本保留最大值，中位数按中间两项均值，拒绝空点或非有限值", () => {
  assert.deepEqual(describe([800, 230, 150, 160]), {
    n: 4,
    p50: 195,
    p95: 800,
    max: 800,
  });
  for (const values of [[], [1, null], [1, NaN], [1, Infinity]])
    assert.throws(() => describe(values));
});
test("点击、固定上游、真实模型和状态查询使用各自的起终点与样本数", () => {
  const result = compare(read());
  const find = (id, phase = "hot") => result.find((r) => r.id === id && r.phase === phase);
  assert.equal(find("codex").n, 26);
  assert.equal(find("pi").n, 26);
  assert.equal(find("live"), undefined);
  assert.equal(find("live", "all").n, 3);
  assert.equal(find("live", "all").w.B.max, 30437.815);
  assert.equal(find("live", "all").m.A.p50, 6385.843);
  assert.equal(find("codex", "early").n, 4);
  assert.equal(find("pi", "early").n, 4);
  assert.equal(find("status").n, 3);
  assert.equal(find("chat").n, 8 * read().matchedUi.length);
  assert.equal(find("chat").n, 32);
  assert.equal(find("chat","cold").n, 4);
  assert.equal(find("chat-confirm").n, 16);
  assert.equal(find("positioning-confirm","cold").n, 2);
  assert.equal(find("chat-confirm-maxIntervalMs").unit,"ms");
  assert.equal(find("chat-peakKiB","all").unit,"MiB");
  assert.equal(find("chat-peakKiB","all").n,2);
  assert.equal(find("positioning-gapsOver50").unit, "次");
  assert.equal(find("chat-pageLayoutMs").section, "操作流畅度");
  assert.equal(find("pi-preview").n, 26);
  assert.equal(find("positioning").n, find("chat").n);
  assert.equal(find("status400000").n, 60);
  assert.ok(
    result.every(
      (row) => row.m.n === row.w.n && row.m.n === row.n && !row.hundred,
    ),
  );
});
test("失败、串版本、重发、空回执、换模型和重复账本不能混入结果", () => {
  for (const damage of [
    (d) => (d.live.windows.after.rows[0].ok = false),
    (d) => (d.live.mac.after.model = "other"),
    (d) => d.repeat.mac.codex.before.rows[0].pop(),
    (d) => d.finalRepeat.mac.codex.after.rows.pop(),
    (d) => d.finalEngine.windows.pi.after.rows[0][11]++,
    (d) => d.matched11.windows.chat.after.rows.pop(),
    (d) => (d.matched11.mac.chat.after.rows[0][5] = -1),
    (d) => (d.matched12.mac.chat.before.build = "other"),
    (d) => (d.matched14.mac.chat.after.build = d.repeatUi.mac.chat.after.build),
    (d) => d.engine.windows.pi.after.rows[3][10]++,
    (d) => d.repeat.mac.pi.after.rows[2][11]++,
    (d) => d.repeatUi.windows.chat.after.rows.pop(),
    (d) => (d.repeatUi.mac.positioning.after.build = "other"),
    (d) => (d.repeatUi.mac.positioning.after.catalog.publicSearch = false),
    (d) => (d.repeatUi.mac.chat.before.rows[2][0] = false),
    (d) => (d.repeatUi.windows.chat.before.rows[2][9] = 2),
    (d) => d.idle.mac.pairs.status400000.pop(),
    (d) => d.matchedUi.push("repeatUi"),
    (d) => d.confirmedUi.pop(),
    (d) => d.priorUi.pop(),
    (d) => (d.confirmed21.windows.chat.after.build=d.confirmed17.windows.chat.after.build),
    (d) => (d.confirmed22.mac.positioning.after.rows[2][9]=2),
    (d) => (d.confirmed17.mac.chat.after.build=d.matched11.mac.chat.after.build),
    (d) => (d.confirmed18.windows.positioning.before.memory.beforeModelKiB=0),
    (d) => (d.confirmed18.mac.chat.after.memory.peakKiB=1),
  ]) {
    const data = read();
    damage(data);
    assert.throws(() => compare(data));
  }
});
