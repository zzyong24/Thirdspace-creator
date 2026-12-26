// 共用最近秩分位数和配对重采样。输入顺序与启动分组是原始证据的一部分。
import { strict as assert } from "node:assert";

export const repetitions = 10000, seed = 0x15021502;
const quantiles = ["p50","p95","max"];
const compare = (a,b) => a-b;
const ratio = (a,b) => a >= 0 && b > 0 && Number.isFinite(a/b) ? a/b : null;
function describe(xs) {
  const sorted = xs.filter(Number.isFinite).sort(compare), n = sorted.length;
  if (!n) return null;
  return { n, p50: sorted[Math.ceil(n/2)-1], p95: sorted[Math.ceil(0.95*n)-1], max: sorted[n-1] };
}
function point({ A, B }) {
  const a = describe(A), b = describe(B);
  const n = A.filter((v,i) => Number.isFinite(v) && Number.isFinite(B[i])).length;
  return { n, A: a, B: b,
    ratio: n === A.length ? Object.fromEntries(quantiles.map(k => [k, ratio(a[k], b[k])])) : null };
}

// 按原始样本值预排序一次。每次重采样直接按索引出现次数查找最近秩，等价于展开后重排。
function ranked(values) {
  return values.map((v,i) => ({ v,i })).sort((a,b) => a.v - b.v);
}
function weighted(sorted, weights, out) {
  const n = sorted.length, mid = Math.ceil(n/2), high = Math.ceil(0.95*n);
  let count = 0;
  for (const { v, i } of sorted) {
    const next = count + weights[i];
    if (count < mid && next >= mid) out[0] = v;
    if (count < high && next >= high) out[1] = v;
    if (next === n) { out[2] = v; return; }
    count = next;
  }
}

function intervals(items, vectors, result) {
  const indices = items.map((_,i) => i);
  // 冷测的一次独立启动就是一个样本。按启动分层将使区间退化成点。
  const strata = items[0].phase === "cold"
    ? [indices] : [...Map.groupBy(indices, i => items[i].launch).values()];
  const weights = new Uint32Array(items.length);
  let state = seed;
  function random() {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4294967296;
  }
  const active = [];
  for (const { name, A, B } of vectors) {
    const stat = result[name];
    if (!stat.ratio) continue;
    stat.ci95 = {};
    stat.undefinedDraws = {};
    if (A.every(x => x === A[0]) && B.every(x => x === B[0])) {
      for (const k of quantiles) {
        const r = stat.ratio[k];
        stat.ci95[k] = r === null ? null : [r,r];
        if (r === null) stat.undefinedDraws[k] = repetitions;
      }
    } else {
      active.push({ stat, a: ranked(A), b: ranked(B), samples: quantiles.map(() => new Float64Array(repetitions)) });
    }
  }
  const qa = [], qb = [];
  for (let draw = 0; draw < repetitions && active.length; draw++) {
    weights.fill(0);
    for (const ids of strata) {
      for (let i = 0; i < ids.length; i++) weights[ids[Math.floor(random()*ids.length)]]++;
    }
    for (const { stat, a, b, samples } of active) {
      weighted(a, weights, qa);
      weighted(b, weights, qb);
      for (let j = 0; j < quantiles.length; j++) {
        const r = ratio(qa[j], qb[j]);
        if (r !== null) samples[j][draw] = r;
        else {
          const k = quantiles[j];
          stat.undefinedDraws[k] = (stat.undefinedDraws[k] ?? 0) + 1;
        }
      }
    }
  }
  for (const { stat, samples } of active) {
    for (const [j,k] of quantiles.entries()) {
      if (stat.undefinedDraws[k] || stat.ratio[k] === null) stat.ci95[k] = null;
      else {
        const sorted = samples[j].sort();
        stat.ci95[k] = [sorted[Math.ceil(0.025*repetitions)-1], sorted[Math.ceil(0.975*repetitions)-1]];
      }
    }
  }
}

export function pairedStatistics(items, vectors, bootstrap = true) {
  assert(Array.isArray(items) && Array.isArray(vectors));
  if (!items.length) {
    assert(!vectors.length);
    return {};
  }
  assert(items.every(x => x.phase === items[0].phase && Number.isInteger(x.launch)));
  assert(["hot", "cold"].includes(items[0].phase));
  assert.equal(new Set(vectors.map(v => v.name)).size, vectors.length);
  for (const { A, B } of vectors) {
    assert.equal(A.length, items.length);
    assert.equal(B.length, items.length);
  }
  const result = Object.fromEntries(vectors.map(v => [v.name, point(v)]));
  if (bootstrap) intervals(items, vectors, result);
  return result;
}
