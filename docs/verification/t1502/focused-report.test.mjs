import assert from "node:assert/strict";
import test from "node:test";
import { assistantCsv, retrySummary } from "./focused-report.mjs";
import { readFileSync } from "node:fs";

test("助手表分开写各系统的单位、样本数和时延，零值可复查", () => {
  const stat = n=>({A:{n:1,p50:n,p95:n,max:n},B:{n:1,p50:0,p95:0,max:0}});
  const row = {section:"界面",caption:"点击",phase:"hot",unit:"ms",n:1,m:stat(12),w:stat(2)};
  const text=assistantCsv([row]);
  const [title,mac,win]=text.trimEnd().split("\r\n");
  assert.match(title,/新版 P95/);
  assert.equal(mac,'"Mac","界面","点击","连续操作","ms","1","12","0","12","0","12","0"');
  assert.equal(win,'"Windows","界面","点击","连续操作","ms","1","2","0","2","0","2","0"');
  assert.throws(()=>assistantCsv([{...row,phase:"lost"}]));
  assert.throws(()=>assistantCsv([{...row,n:2}]));
});
test("暂停摘要只用完成核对的两端原始数据，缺页、丢失暂停与错误回执均不算通过", () => {
  const data=JSON.parse(readFileSync(new URL("../t1508/samples.json",import.meta.url)));
  const summary = retrySummary(data);
  assert.deepEqual(summary, { journeys:6, mixed:6, previous:6, hold:3, reload:3, resume:4 });
  for (const bad of [
    d=>d.win32.piPage.page.retry.pop(),
    d=>d.darwin.pi.before.rows.pop(),
    d=>d.win32.piPage.page.retry[0].requests.hold++,
    d=>d.darwin["invalid-tool"].run.runs.pop(),
    d=>d.darwin.mixedPage.page.retry[0].responses.reverse(),
    d=>d.win32.transport.reset.rows[3].requests++,
  ]){
    const copy=structuredClone(data);
    bad(copy);
    assert.throws(()=>retrySummary(copy));
  }
});
