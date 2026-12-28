import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const read = p => JSON.parse(readFileSync(new URL(p,import.meta.url)));
const report = read("native.json"), release = read("../t1532/release.json"), update = read("../t1533/transfer.json");
assert.equal(report.commit, release.commit);
assert.equal(report.source, release.run);
assert.ok(report.run && report.run !== release.run);
assert.match(report.validationCommit,/^[0-9a-f]{40}$/);
assert.equal(report.buildJobs,0);
assert.equal(report.priorRun,update.old.run);
assert.equal(report.storeRun,46619769910);
assert.equal(report.jobs.length,2);
assert.deepEqual(report.jobs.map(x=>x.target).sort(),["darwin-aarch64","windows-x86_64"]);
const times = new Map();
function start(s,version){
  assert.ok(s.id.startsWith(version+"-"));
  assert.equal(s.version,version);
  assert.ok(s.firstMs>0);
  assert.ok(s.reopensMs.length===3&&s.reopensMs.every(x=>Number.isSafeInteger(x)&&x>0));
  const median=[...s.reopensMs].sort((a,b)=>a-b)[1];
  return [s.firstMs,median];
}
for (const job of report.jobs) {
  assert.ok(job.id>0 && job.conclusion==="success");
  const {target,fetch,upgrade:u}=job;
  const isMac=target==="darwin-aarch64", os=isMac?"mac":"win";
  const manifest=isMac?update.signed.original:update.signed.offer;
  const packet=update.signed.platforms[target];
  const old=update.embedded.find(x=>x.os===os&&x.mode==="current");
  assert.deepEqual([fetch.from,fetch.to,fetch.target,fetch.manifest],["1.2.0","1.3.0",target,manifest.sha256]);
  assert.ok(fetch.reopened && fetch.sameVersion && fetch.downloadAndVerifyMs>0);
  assert.deepEqual([fetch.sha256,fetch.received,fetch.size],[packet.sha256,packet.size,packet.size]);
  assert.deepEqual(fetch.sent,[
    {path:"/updates/latest.json",range:null,status:200,length:manifest.size},
    {path:new URL(packet.url).pathname,range:null,status:200,length:packet.size},
  ]);
  assert.deepEqual([u.target,u.from,u.to,u.oldHash,u.newHash,u.landed],[target,"1.2.0","1.3.0",old.sha256,release.installers[os].binarySha256,"1.3.0"]);
  assert.deepEqual([u.package,u.size,u.exit,u.rolledBack],[packet.sha256,packet.size,0,false]);
  assert.ok(u.interactive || u.confirmed);
  assert.ok(u.readyCleared&&u.packageCleaned&&u.sessionCleaned&&u.intact&&u.aliveAfterConfirm&&u.applyMs>0);
  const first=start(u.previousStart,u.from),next=start(isMac?u.cleanStart:u.manual.start,u.to);
  assert.deepEqual(job.starts.sort((a,b)=>a.version.localeCompare(b.version)),[u.previousStart,isMac?u.cleanStart:u.manual.start]);
  times.set(os,[first,next]);
  if (isMac) {
    assert.ok(u.cancelled&&u.gatekeeper&&u.signedHostVerified&&u.runtimeStamp);
    assert.match(u.fixtureHash,/^[a-f0-9]{64}$/);
    assert.notEqual(u.fixtureHash,u.oldHash);
    assert.deepEqual(job.signedHost,read("../t1536/assistant-host.json").newHost);
  } else {
    assert.ok(!u.fixtureHash&&u.manual.preserved&&u.manual.cleaned&&u.migrated&&u.uninstalled&&u.userDataAfterUninstall);
    assert.equal(u.initial.id,u.previousStart.id);
    assert.equal(u.runtime,u.manual.next.id);
    assert.equal(u.runtime,u.nextStart.id);
    assert.equal(u.runtime,"1.3.0-"+release.windowsRuntime.retainedSignedResources["sidecar.tar.gz"].sha256.slice(0,12));
    assert.ok(u.nextStart.normalExit&&u.nextStart.bootMs>0);
    assert.ok(u.manual.base.ms>0&&u.manual.next.ms>0&&u.initial.ms>0);
    assert.equal(u.manual.base.id,"1.2.0-16fe917199e4");
  }
}
for (const [os, [before,after]] of times)
  console.log(os,"实测 1.2.0 → 1.3.0。首次启动、三次再开中位数（毫秒）",before,"→",after);

// 对照矩阵每对相邻样本各包含一个版本，平台间不混算。
const trial=read("balanced.json");
for(const key of ["source","priorRun","commit","buildJobs"])assert.equal(trial[key],report[key]);
assert.equal(trial.run,52233192037);
assert.equal(trial.validationCommit,"ef2317fe30448965589389c3ab2143e3e599f686");
assert.deepEqual(trial.jobs.map(j=>j.target),["darwin-aarch64","windows-x86_64"]);
const a="1.2.0",b="1.3.0";
const median4=values=>{
  assert.equal(values.length,4);
  const s=[...values].sort((x,y)=>x-y);
  return (s[1]+s[2])/2;
};
for(const job of trial.jobs){
  const reference=report.jobs.find(x=>x.target===job.target);
  assert.ok(job.id>0&&job.conclusion==="success"&&job.id!==reference.id);
  assert.deepEqual(job.order,[a,b,b,a,b,a,a,b]);
  assert.deepEqual(job.rows.map(r=>r.version),job.order);
  const isMac=job.target==="darwin-aarch64";
  for(const row of job.rows){
    const {version,installMs}=row;
    assert.equal(row.id,reference.starts.find(x=>x.version===version).id);
    if(isMac)assert.equal(installMs,null);
    else assert.ok(Number.isSafeInteger(installMs)&&installMs>0);
    for(const type of ["first","warm"]){
      const ms=row[type+"Ms"],nav=row[type+"NavigationMs"];
      assert.ok(Number.isSafeInteger(ms)&&ms>0);
      assert.ok(nav===null||(Number.isSafeInteger(nav)&&nav>=0&&nav<=ms));
    }
  }
  for(const key of ["firstMs","warmMs"]){
    const before=job.rows.filter(x=>x.version===a).map(x=>x[key]);
    const after=job.rows.filter(x=>x.version===b).map(x=>x[key]);
    console.log(job.target,key,"交替复测中位数（毫秒）",median4(before),"→",median4(after));
  }
}

// 独立 Windows 复测。首次与再开分组保留，校验终点，缺失的可选分段不得填数。
const windows=read("windows-reopens.json"),paired=trial.jobs.find(j=>j.target==="windows-x86_64");
for(const key of ["source","priorRun","commit","buildJobs"])assert.equal(windows[key],trial[key]);
assert.equal(windows.run,52235324111);
assert.equal(windows.validationCommit,"afa85715c6b002ce340885d3be1eecd2418455c3");
assert.equal(windows.id,161532215377);
assert.equal(windows.target,paired.target);
assert.equal(windows.conclusion,"success");
assert.deepEqual(windows.rows.map(x=>x.version),paired.order);
for(const [index,r] of windows.rows.entries()){
  assert.equal(r.index,index+1);
  assert.ok(Number.isSafeInteger(r.installMs)&&r.installMs>0);
  assert.equal(r.reopens.length,3);
  for(const t of [r.first,...r.reopens]){
    assert.equal(t.normalExit,true);
    assert.equal(t.id,paired.rows[index].id);
    assert.ok(Number.isSafeInteger(t.bootMs)&&t.bootMs>0);
    for(const key of ["runtimeMs","outputMs","verifiedMs","navMs"]){
      assert.ok(t[key]===null||(Number.isSafeInteger(t[key])&&t[key]>=0&&t[key]<=t.bootMs));
    }
  }
}
for(const v of [a,b]){
  const list=windows.rows.filter(r=>r.version===v).flatMap(r=>r.reopens.map(t=>t.bootMs)).sort((x,y)=>x-y);
  assert.equal(list.length,12);
  console.log(v,"Windows 再开 12 次，最小值、中位数、最大值（毫秒）",list[0],(list[5]+list[6])/2,list[11]);
}
