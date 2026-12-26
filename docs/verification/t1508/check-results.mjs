/** 不启动模型。可读取两端原始输出重新生成证据，也可直接复核仓库中的精简结果。 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkFault } from "../t1507/faults.mjs";

export function checkRetry(data, os, engine, fixed, fault = "429") {
  const pi = engine === "pi";
  const { rows } = data;
  assert(fault === "429" || (fixed && pi && ["503","reset","mixed"].includes(fault)));
  assert.equal(data.fault, fault === "429" ? undefined : fault);
  assert.equal(data.engine,engine);
  assert.equal(data.os,os);
  assert.equal(data.node,"v25.9.0");
  assert.equal(data.errors,0);
  assert.equal(data.after,pi && fixed ? "succeeded" : "cancelled");
  assert.equal(data.requests,pi ? (fixed ? 5 : 6) : 1);
  assert.equal(data.mode,fixed ? "fixed" : undefined);
  if (fixed) {
    assert.deepEqual(data.checks, {
      restartScope:"chat-runtime", restarts:pi ? 2 : 3,
      earlyClaimsBlocked:pi ? 3 : 0, resumes:pi ? 2 : 0, observations:pi ? 5 : 4,
    });
    assert.equal(data.messages,pi ? 2 : 1);
  }
  const attempts = pi ? (fixed ? [1,2,3,3,4,4,5] : [1,2,3,4,5,6]) : (fixed ? [1,1,1,1] : [1,2,3]);
  assert.deepEqual(rows.map(r=>r.attempt),attempts);
  for (const [i,r] of rows.entries()) {
    const restart = pi ? (i===3 ? 1 : i===5 ? 2 : undefined) : i || undefined;
    assert.equal(r.restart,fixed ? restart : undefined);
    assert.equal(r.requests,pi ? attempts[i] : 1);
    assert.equal(r.ledger,r.requests);
    assert.equal(r.tools,0);
    assert.equal(r.onlyModels,true);
    assert.deepEqual(r.budget,[null,null,null]);
    if (pi) {
      const waiting=fixed && r.attempt>=3 && r.attempt<5;
      const done=fixed && r.attempt===5;
      assert.equal(r.status,done ? "succeeded" : waiting ? "waiting_user" : "retry_wait");
      const kind=fault==="mixed"?["429","reset","503","reset"][r.attempt-1]:fault;
      const reason=kind==="reset"?"CHAT_MODEL_CONNECTION_INTERRUPTED":"http_"+kind;
      assert.equal(r.reason,done ? null : waiting ? "CHAT_MODEL_RETRY_PAUSED" : reason);
      assert.equal(r.stream,done ? "answer" : waiting ? "paused" : undefined);
      if (done) assert.equal(r.retryMs,null);
      else if (r.restart===1) assert.equal(r.retryMs,rows[i-1].retryMs);
      else if (r.restart===2) assert.equal(r.retryMs,-65000);
      else assert(Number.isSafeInteger(r.retryMs) &&
        r.retryMs>=(kind==="reset"?500 * 2 ** (r.attempt-1):3000));
    } else {
      assert.equal(r.retryMs,null);
      assert.equal(r.status,"unknown_result");
      assert.equal(r.reason,fixed || i===0 ? "CODEX_MODEL_RATE_LIMITED" : "CODEX_RPC_REJECTED");
      assert.equal(r.stream,fixed || i===0 ? "limited" : "unconfirmed");
    }
  }
}

export function checkPage({ page, run }, os, build, mixed=false) {
  assert(build && build === run.build);
  assert.equal(run.os,os);
  assert.deepEqual(run.runs,[], "Pi 实验不调用 Codex 端点");
  assert.deepEqual(run.codes,["CHAT_MODEL_RETRY_PAUSED"]);
  assert.equal(page.retry.length,3);
  assert.equal(page.captures.length,9);
  const screens = [[1440,900],[800,600],[3440,1370]];
  for (const [i, [width,height]] of screens.entries()) {
    const r = page.retry[i];
    assert.deepEqual(r.responses, mixed ? ["429","reset","503","answer"] : undefined);
    assert.deepEqual(r.viewport, { width, height });
    assert.deepEqual(r.requests, {hold:3, reload:3, resume:4});
    assert.deepEqual(r.actions, ["send","resume","observe"]);
    assert.equal(r.intervalsMs.length,3);
    assert(r.intervalsMs.every(Number.isSafeInteger));
    assert(r.intervalsMs[0]>=3000 && r.intervalsMs[1]>=1000);
    assert(Number.isSafeInteger(r.pauseCooldownMs) && r.pauseCooldownMs >= (i===2 ? 15000 : 1000));
    assert(r.intervalsMs[2]>=r.pauseCooldownMs && Number.isSafeInteger(r.remainingMs));
    assert.equal(r.remainingMs > 0,i===2);
    assert.match(r.retryNotice,/正在等待重试/);
    if (i===2) assert.match(r.queuedNotice,/已排队/);
    const count = 8+i;
    for (const [j,key] of ["hold","reload","resume"].entries()) {
      const c=page.captures[3*i+j];
      assert.deepEqual(c.viewport,r.viewport);
      assert.deepEqual(c.check_ids,[key]);
      assert.equal(c.zoom,i===2 ? 1.5 : 1);
      assert(c.text.startsWith("把 "+count*6+" 条笔记平均分给 6 组，每组分到几条？\n"));
      if (key==="resume") assert(c.text.endsWith("每组分到 "+count+" 条笔记。"));
      else assert.match(c.text,/连续 3 轮.*已暂停自动重试[\s\S]*继续原任务[\s\S]*取消任务/);
    }
  }
}

export function checkTransport(host, os) {
  assert.deepEqual(Object.keys(host.transport).sort(),["503","mixed","reset"]);
  for (const fault of ["503","reset","mixed"])
    checkRetry(host.transport[fault],os,"pi",true,fault);
  checkPage(host.mixedPage,os,host.build,true);
}

export function paired(read, builds) {
  const result={};
  for(const [machine,os] of [["m","darwin"],["w","win32"]]){
    const host=result[os]={};
    for(const engine of ["pi","codex"]){
      const pair=host[engine]={};
      for(const [name,rev] of [["before","pr14"],["after","pr19"]]){
        const trial=read(`${rev}-${machine}-${engine}.json`);
        checkRetry(trial,os,engine,name==="after");
        pair[name]=trial;
      }
    }
    host.build=builds[os];
    const piId="tt-"+machine+"-pi21";
    host.piPage={page:read(piId+"-click.json"),run:read(piId+"-runs.json")};
    checkPage(host.piPage,os,host.build);
    host.transport={};
    for (const fault of ["503","reset","mixed"])
      host.transport[fault]=read(`transport19-${machine}-${fault}.json`);
    const mixedId="tt-"+machine+"-pi-mixed21";
    host.mixedPage={page:read(mixedId+"-click.json"),run:read(mixedId+"-runs.json")};
    checkTransport(host,os);
    for(const mode of ["rate-limit","invalid-tool"]){
      const id="tt-"+machine+"-"+(mode==="rate-limit"?"rate":"bad")+"21";
      const page=read(id+"-click.json"), run=read(id+"-runs.json");
      checkFault(page,run,os,host.build,mode);
      host[mode]={page,run};
    }
  }
  return result;
}

if (import.meta.main) {
  if (process.argv[2]) {
    assert(process.argv[3] && process.argv[4],"需要两端构建编号");
    const read=f=>JSON.parse(readFileSync(join(process.argv[2],f),"utf8").trim().split(/\r?\n/).at(-1));
    const result=paired(read,{darwin:process.argv[3],win32:process.argv[4]});
    const text=JSON.stringify(result,null,2);
    assert(!/(?:Bearer |https?:\/\/|\/Users\/|\\\\Users\\\\|sk-[a-z0-9]{12,})/i.test(text));
    console.log(text);
  } else {
    const data=JSON.parse(readFileSync(new URL("./samples.json",import.meta.url),"utf8"));
    assert.deepEqual(Object.keys(data), ["darwin", "win32"]);
    for (const os of ["darwin","win32"]) {
      const host=data[os];
      checkTransport(host,os);
      checkPage(host.piPage,os,host.build);
      for(const engine of ["pi","codex"]){
        checkRetry(host[engine].before,os,engine,false);
        checkRetry(host[engine].after,os,engine,true);
      }
      for(const mode of ["rate-limit","invalid-tool"]){
        checkFault(host[mode].page,host[mode].run,os,host.build,mode);
      }
    }
    console.log("两端限流、取消、继续、重启与错误停止检查通过");
  }
}
