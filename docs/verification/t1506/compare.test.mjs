import { test } from "node:test";
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { compareBrowser, checkOccupancy } from "./compare.mjs";
const read = () =>
  JSON.parse(readFileSync(new URL("./samples.json", import.meta.url)));
test("备用成员测试要等故障仍然存在时就完成，拒绝漏关、抢关或无限补关", () => {
  const fixture = () => ({
    os:"darwin",node:"v25.9.0",rounds:25,sha256:["1".repeat(64),"2".repeat(64)],
    results:Object.fromEntries(["closePending","closeRejected","launchPending","active"].map(
      kind=>[kind,{independent:25,attempts:kind==="active"?0:kind==="closePending"?25:50,opened:50,closed:50}],
    )),
  });
  assert.deepEqual(checkOccupancy(fixture(),"darwin"),{served:100,total:100});
  for (const corrupt of [
    d=>delete d.results.active,
    d=>d.results.closePending.closed--,
    d=>d.results.closeRejected.attempts++,
    d=>d.results.active.attempts++,
    d=>d.results.launchPending.independent++,
    d=>d.rounds++,
    d=>d.os="win32",
  ]) {
    const d=fixture();
    corrupt(d);
    assert.throws(()=>checkOccupancy(d,"darwin"));
  }
});
test("两平台的实际计数分别核对，不把旧状态展示和写回相加", () => {
  const samples = read();
  for (const result of Object.values(compareBrowser(samples))) {
    const { before, after } = result;
    assert.equal(before.passed, 0);
    assert.equal(before.staleShown, 125);
    assert.equal(before.staleSaved, 150);
    assert.equal(after.scenarios, 75);
    assert.equal(after.identities, 200);
    assert.equal(after.conflicts, 25);
    assert.deepEqual(before.occupancy, {served:0,total:100});
    assert.deepEqual(after.occupancy, {served:100,total:100});
  }
  assert.deepEqual(
    samples.pages.map((p) => [p.status, p.after.results, p.after.closed]),
    [
      [200, 9, 1],
      [200, 8, 1],
      [202, null, 1],
    ],
  );
  assert.equal(samples.pages[2].after.reason, "login_or_challenge");
});
test("缺测试、迟到写回、关窗未完成、队列残留时拒绝汇总", () => {
  for (const alter of [
    (d) => delete d.identity.mac.after.results.logout,
    (d) => d.identity.windows.after.results.relogin.staleSaved++,
    (d) => d.identity.windows.after.results.same.closed--,
    (d) => d.lifecycle.mac.after.wipeFailure.queued++,
    d => d.occupancy.windows.before.sha256[0] = "1".repeat(64),
    d => d.occupancy.windows.after.sha256.reverse(),
    d => d.occupancy.mac.after.sha256 = d.occupancy.windows.before.sha256,
    d => delete d.occupancy,
  ]) {
    const sample = read();
    alter(sample);
    assert.throws(() => compareBrowser(sample));
  }
});
