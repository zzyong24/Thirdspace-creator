import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { checkRetry, checkPage, checkTransport } from "./check-results.mjs";

function fixture(engine) {
  const pi=engine==="pi";
  const attempts=pi?[1,2,3,3,4,4,5]:[1,1,1,1];
  return {
    engine,os:"darwin",node:"v25.9.0",requests:pi?5:1,errors:0,mode:"fixed",
    messages:pi?2:1,after:pi?"succeeded":"cancelled",
    checks:{restartScope:"chat-runtime",restarts:pi?2:3,earlyClaimsBlocked:pi?3:0,resumes:pi?2:0,observations:pi?5:4},
    rows:attempts.map((attempt,i)=>{
      const common={attempt,requests:attempt,ledger:attempt,budget:[null,null,null],onlyModels:true,tools:0};
      if(!pi)return {...common,status:"unknown_result",reason:"CODEX_MODEL_RATE_LIMITED",stream:"limited",retryMs:null,
        ...(i?{restart:i}:{})};
      if(i===6)return {...common,status:"succeeded",reason:null,stream:"answer",retryMs:null};
      if(i<2)return {...common,status:"retry_wait",reason:"http_429",retryMs:3000};
      return {...common,status:"waiting_user",reason:"CHAT_MODEL_RETRY_PAUSED",stream:"paused",
        ...(i===3?{restart:1}:i===5?{restart:2}:{}),retryMs:i===5?-65000:3000};
    }),
  };
}

for (const engine of ["pi","codex"]) test(engine+" 的重启、账本和副作用都必须逐轮吻合",()=>{
  const valid=fixture(engine);
  const check=value=>checkRetry(value,"darwin",engine,true);
  check(valid);
  for(const mutation of [
    value=>value.rows.pop(),value=>value.rows.find(r=>r.restart).restart++,
    value=>value.rows[1].requests++,value=>value.rows[2].ledger++,
    value=>value.rows[1].tools++,value=>value.rows[2].stream="unknown",
    value=>value.messages++,value=>value.checks.earlyClaimsBlocked++,
    value=>value.rows[2].retryMs=100,
    value=>value.rows[0].onlyModels=false,
  ]){
    const data=structuredClone(valid);
    mutation(data);
    assert.throws(()=>check(data));
  }
});
test("Pi 重启时核对剩余等待，过期仍不能自动恢复",()=>{
  for(const [i,patch] of [[3,{retryMs:null}],[5,{status:"queued"}],[5,{retryMs:0}],[6,{retryMs:1}]]){
    const data=fixture("pi");
    Object.assign(data.rows[i],patch);
    assert.throws(()=>checkRetry(data,"darwin","pi",true));
  }
});

test("断线、503 和交替故障不能互换，断线退避、手动继续和真实页面次序必须完整", () => {
  const data = JSON.parse(readFileSync(new URL("./samples.json", import.meta.url)));
  for(const os of ["darwin","win32"]) {
    const host = data[os];
    checkTransport(host,os);
    for(const change of [
      d=>d.transport.reset.rows[0].retryMs=499,
      d=>d.transport.mixed.rows[1].reason="http_503",
      d=>d.transport["503"].rows[1].retryMs=2999,
      d=>d.transport.mixed.rows[5].requests++,
      d=>d.transport.mixed=d.transport.reset,
      d=>d.mixedPage.page.retry[0].responses.reverse(),
      d=>d.mixedPage.page.retry[2].requests.reload++,
      d=>d.mixedPage=d.piPage,
    ]) {
      const copy=structuredClone(host);
      change(copy);
      assert.throws(()=>checkTransport(copy,os));
    }
  }
});

test("正式页面需要原问题、三次暂停、一次继续和冷却期内的排队反馈", () => {
  const data = JSON.parse(readFileSync(new URL("./samples.json", import.meta.url)));
  for (const os of ["darwin", "win32"]) {
    const { piPage, build } = data[os];
    const check = value => checkPage(value, os, build);
    check(piPage);
    for (const change of [
      d => d.run.runs.push({}),
      d => d.run.build = "other",
      d => d.page.retry[0].requests.reload++,
      d => d.page.retry[1].actions.push("send"),
      d => d.page.retry[2].remainingMs = -100,
      d => d.page.retry[2].intervalsMs[2] = 14999,
      d => d.page.retry[2].queuedNotice = "编导思考中…",
      d => d.page.captures.pop(),
      d => d.page.captures[4].text = d.page.captures[1].text,
    ]) {
      const copy = structuredClone(piPage);
      change(copy);
      assert.throws(() => check(copy));
    }
  }
});
