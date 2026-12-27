// 复算已封存的双端结果。不启动程序、不读用户配置、不调用模型。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

const read = path => readFileSync(new URL(path,import.meta.url),"utf8");
const all = JSON.parse(read("measurements.json"));
if (process.argv.includes("--check-source")) {
  for (const [file,digest] of Object.entries(all.production)) {
    assert(/^(ai-worker|backend|frontend)\//.test(file) && !file.includes(".."));
    const src = read("../../../" + file).replaceAll("\r\n","\n");
    assert.equal(createHash("sha256").update(src).digest("hex"),digest,file);
  }
}
const median = values => {
  const a=[...values].sort((a,b)=>a-b);
  assert(a.length && a.every(Number.isFinite));
  return (a[(a.length-1)>>1]+a[a.length>>1])/2;
};
function show(label,values) {
  const ordered=[...values].sort((a,b)=>a-b);
  const p95=ordered[Math.ceil(.95*values.length)-1];
  console.log(label,values.length,median(values).toFixed(2),p95.toFixed(2),Math.max(...values).toFixed(2));
}
const platforms = {darwin:"arm64",win32:"x64"};
function environment(d,os) {
  assert.equal(d.os,os);
  assert.equal(d.arch,platforms[os]);
  assert.equal(d.node,"v25.9.0");
}
function session(d,os,count,mode) {
  environment(d,os);
  assert.equal(d.codex,"0.159.3");
  assert.equal(d.mode,mode);
  assert.equal(d.rows.length,count*2);
  d.rows.forEach((r,i)=>{
    assert.equal(r.round,1+(i>>1));
    const setupFirst=(r.round%2===1)===(mode==="--local");
    assert.equal(r.version,(i%2===0)===setupFirst?"setup":"candidate");
    assert(r.ok && r.routed && r.account.length===1);
    assert(r.preAccount>0 && r.account[0]>0 && r.thread>0);
    assert(r.ready>=Math.max(r.preAccount,r.account[0]) && r.verified>=r.ready && r.total>=r.verified);
    assert(r.starts===r.closed && r.starts===r.configs);
    assert(r.checks===r.checkClosed && r.checks<=1 && r.direct<=r.checks && r.direct===r.applied);
    if (r.direct) assert(r.checkExit===0 && r.starts===2 && r.checkMs>0);
    if (r.round===1 || os!=="win32" || r.version==="setup") assert.equal(r.checks,0);
    for (const failure of r.failures??[]) {
      assert(failure.method==="account/read" && failure.code===-32603 && failure.ms>0);
    }
  });
}
function paired(os,batches) {
  const warm=batches.flatMap(b=>b.rows.filter(r=>r.round>1));
  const samples=v=>warm.filter(r=>r.version===v);
  for(const key of ["preAccount","account","ready","thread","verified"]){
    // ready 截点包含同一进程的可选重读。单次成功返回的 account[0] 会漏掉第一次失败耗时。
    const times=v=>samples(v).map(r=>key==="account"?r.ready-r.preAccount:r[key]);
    const a=times("setup"),b=times("candidate");
    show(os+"/原策略/"+key,a);
    show(os+"/新策略/"+key,b);
    console.log(key,"更快",b.filter((t,i)=>t<a[i]).length,"配对节省中位数",median(a.map((t,i)=>t-b[i])).toFixed(2));
  }
  const hits=samples("candidate").filter(r=>r.direct);
  console.log(os,"直连命中",hits.length,"/",samples("candidate").length);
  if(hits.length)show(os+"/检测",hits.map(r=>r.checkMs));
}
function live(d,os,n,nfailed,label) {
  environment(d,os);
  assert.equal(d.model,"gpt-6.1-sol");
  assert.equal(d.engine,"codex");
  assert.equal(d.rows.length,n);
  assert.equal(d.errors,0);
  const failures=d.rows.filter(r=>!r.ok);
  assert.equal(failures.length,nfailed);
  if(nfailed) {
    assert.equal(failures[0],d.rows.at(-1));
    assert.equal(failures[0].code,"CODEX_SESSION_PRECHECK_REJECTED");
    console.log(os,label,"保留失败",failures[0].code,failures[0].elapsed);
  }
  const rows=d.rows.filter(r=>r.ok);
  for(const r of rows) {
    assert(r.ledger===1 && r.first>0 && r.done>=r.first);
    assert(/^[WAXDNYP]+$/.test(r.processes));
    if(os==="darwin")assert(!/[PD]/.test(r.processes));
    if(r.processes.includes("D"))assert(r.processes.includes("PY"));
  }
  show(os+"/"+label+"/成功首段",rows.map(r=>r.first));
}
function ui(d,os) {
  assert.equal(new Set(Object.values(d).map(x=>x.build)).size,1);
  for(const k of ["b14","c14","c14b","b14b","p14"]) {
    const v=d[k], pos=k==="p14", n=pos?5:9;
    assert.equal(v.mode,pos?"positioning":"chat");
    assert.equal(v.verified,n);
    assert.equal(v.timings.length,n);
    assert.equal(v.requests.length,n);
    assert.deepEqual(v.codes,[]);
    assert(v.requests.every(([bytes,elapsed])=>bytes>0 && elapsed>0));
    if(pos)assert(v.catalog.positioning && v.distinct===n);
    for(const t of v.timings)assert(t.posts===1 && t.trusted && t.first>0 && t.frame>=t.first && t.clickFrameMs>0);
  }
  for(const label of ["b","c"]) {
    const groups=[d[label+"14"],d[label+"14b"]];
    const warm=groups.flatMap(g=>g.timings.slice(1));
    show(os+"/"+label+"/首次点击",groups.map(g=>g.timings[0].first));
    for(const k of ["first","frame","clickFrameMs","maxIntervalMs"])show(os+"/"+label+"/连续点击/"+k,warm.map(t=>t[k]));
    console.log(os,label,"超过50毫秒的间隔数",warm.reduce((n,t)=>n+t.gapsOver50,0));
  }
  show(os+"/定位",d.p14.timings.map(t=>t.first));
}

console.log("毫秒计时 分组 样本量 中位数 P95 最大值");
for(const os of Object.keys(platforms)) {
  const d=all[os],win=os==="win32";
  environment(d.staged,os);
  if(win) {
    assert(d.staged.size>0 && d.staged.defaultCases===4 && d.staged.called===1 && d.staged.closed===1 && d.staged.direct);
    session(d.confirm,os,4,"--local");
    live(d.diagnostic,os,6,0,"诊断");
    for(const r of d.diagnostic.rows) {
      for(const method of ["thread/start","account/read","turn/start"])assert.equal(r.rpc.filter(e=>e.method===method&&e.code===0).length,1);
      assert(r.rpc.every(e=>e.ms>=0 && e.code===0));
    }
  } else {assert.equal(d.staged.probe,null);}
  session(d.pairs[0],os,10,"--local");
  session(d.pairs[1],os,10,"--reverse");
  session(d.final,os,10,"--local");
  for(const pair of [d.pairs[1],d.final]){
    assert.equal(pair.bundle,d.staged.bundle);
    assert.equal(pair.probe,d.staged.probe??"");
  }
  paired(os,[d.pairs[1],d.final]);
  for(const name of ["base","candidate"]) {
    const f=d.fixed[name];
    environment(f,os);
    assert.equal(f.rows.length,12);
    const table=f.rows.map(row=>Object.fromEntries(f.columns.map((k,i)=>[k,row[i]])));
    for(const r of table)assert(r.ledger===1 && r.requests===1 && r.first>0 && r.done>=r.first);
    show(os+"/"+name+"/固定响应",table.slice(1).map(r=>r.first));
    const [first,second]=d.live[name];
    assert.equal(first.batch,2);
    assert.equal(second.batch,1);
    const short=win&&name==="candidate";
    live(first,os,win?6:4,0,name+"/首批");
    live(second,os,short?3:win?6:4,short?1:0,name+"/第二批");
  }
  ui(d.ui,os);
}
console.log("原始样本、停止边界、进程回收、账本和页面校验通过");
