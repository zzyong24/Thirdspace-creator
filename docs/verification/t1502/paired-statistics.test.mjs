import assert from "node:assert/strict";
import { test } from "node:test";
import { pairedStatistics, repetitions } from "./paired-statistics.mjs";

const stats = (A, B, slots = A.map((_, launch) => ({ phase: "cold", launch }))) =>
  pairedStatistics(slots, [{ name: "duration", A, B }]).duration;

test("按两侧最近秩分位数相除，保留慢样本，配对重抽不打乱两侧关系", () => {
  const A = [900, ...Array.from({ length: 19 }, (_, i) => i + 1)];
  const result = stats(A, A.map(v => v / 5));
  assert.deepEqual(result.A, { n: 20, p50: 10, p95: 19, max: 900 });
  assert.deepEqual(result.ci95, { p50: [5, 5], p95: [5, 5], max: [5, 5] });
  const opposite = A.slice().reverse();
  const second = stats(A, opposite);
  assert.equal(second.ratio.p50, 1);
  assert(second.ci95.p50[0] < 1 && second.ci95.p50[1] > 1);
});

test("保持每次热启动内的配对样本量，冷启动间可重复抽取", () => {
  const a = [2, 2, 20, 20], b = [1, 1, 1, 1];
  const hot = stats(a, b, [3, 3, 4, 4].map(launch => ({ phase: "hot", launch })));
  assert.deepEqual(hot.ci95.p50, [2, 2]);
  assert.deepEqual(stats(a, b).ci95.p50, [2, 20]);
});

test("未观察值保留覆盖数，出现零分母时不展示无穷大或幸存样本的区间", () => {
  const partial = stats([2, 4], [1, undefined]);
  assert.equal(partial.n, 1);
  assert.equal(partial.A.n, 2);
  assert.equal(partial.B.n, 1);
  assert.equal(partial.ratio, null);
  const zero = stats([2, 2], [0, 0]);
  assert.equal(zero.ratio.p50, null);
  assert.equal(zero.undefinedDraws.p50, repetitions);
  const variable = stats([2, 2, 2], [0, 1, 2]);
  assert.equal(variable.ratio.p50, 2);
  assert(variable.undefinedDraws.p50 > 0);
  assert.equal(variable.ci95.p50, null);
});

test("两侧长度、阶段或启动批次无效时拒绝比较", () => {
  assert.throws(() => stats([1], [2, 3]));
  assert.throws(() => stats([1], [2], [{ phase: "hot" }]));
  assert.throws(() => stats([1,2],[2,3], [{ phase: "cold", launch: 1 },{ phase: "hot", launch: 2 }]));
});
