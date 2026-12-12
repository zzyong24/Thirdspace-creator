// 读取 T-1495 原样本命令的 JSON。缺失读数与零必须分开断言。
import assert from 'node:assert/strict';

let raw = '';
process.stdin.setEncoding('utf8');
for await (const chunk of process.stdin) raw += chunk;
const r = JSON.parse(raw);
const [old, zero, missing, unknown, none] = r.after;
assert.equal(r.linked, false);
assert.deepEqual(r.typed, [['like_count', 8], ['view_count', 90]]);
assert.equal(old.works, 1);
assert.equal(old.browses, 10);
assert.equal(old.likes, 1);
assert.equal(old.covered, 1);
assert.equal(old.published, 1);
assert.deepEqual(r.recovered, old);
assert.equal(r.outage.browses, 10);
assert.equal(zero.browses, 0);
assert.equal(zero.covered, 1);
assert.equal(missing.browses, null);
assert.equal(missing.covered, 0);
assert.doesNotMatch(missing.coverage, /1 条作品有数据/);
assert.equal(unknown.works, 0);
assert.match(unknown.coverage, /另有 1 条作品/);
assert.equal(none.works, 0);
assert.ok(r.after.every(day => day.followers === 123));

assert.equal(r.editing.checkedConflict, true);
assert.equal(r.editing.otherVersionPreserved, true);
assert.equal(r.editing.restoredVersion, 1);
assert.equal(r.editing.versionCount, 3);
assert.deepEqual(r.editing.pages.map(page => page.returned), [[3], [2]]);
assert.equal(r.review.total, 101);
assert.deepEqual(r.review.latest, [40, 60]);
assert.equal(r.publishingTrend.publicationCount, 1);
assert.equal(r.publishingTrend.total, 9);
assert.deepEqual(r.publishingTrend.daily.map(day => day.plays), [8, 1]);
assert.deepEqual(r.publishingTrend.scopedTrend.map(point => point.value), [8, 1]);
console.log("作品去重与覆盖、旧版恢复与分页、跨页复盘、组趋势已核实。");
