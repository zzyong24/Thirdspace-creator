// 仓库根执行。附交付目录时同时核对签名、实际文件，并重放在售旧版的检查逻辑。
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {createPublicKey} from "node:crypto";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {fingerprint, officialIdentity, verifyUpdate} from "../../../frontend/scripts/desktop/desktop-update.mjs";
const read = name => JSON.parse(readFileSync(new URL(name, import.meta.url)));
const r = read("transfer.json"), release = read("../t1532/release.json");
const mac = "darwin-aarch64", win = "windows-x86_64";
const {original, offer, platforms} = r.signed;
assert.equal(r.commit, release.commit);
assert.equal(r.old.commit, "b22f2f2779f6cea24a056d76dbb95c5ef8888340");
assert.equal(r.old.run, 52106263852);
assert.ok(r.old.mainPageLoadFinished && r.old.cliHelpVerified);
assert.deepEqual(Object.keys(platforms).sort(), [mac,win]);
assert.equal(platforms[win].sha256, release.installers.win.sha256);
assert.equal(platforms[win].size, release.installers.win.size);
assert.notEqual(original.sha256, offer.sha256);
for (const os of ["mac","win"]) {
  const [prior, next] = ["current","next"].map(mode=>r.embedded.find(x=>x.os===os && x.mode===mode));
  for (const record of [prior,next]) {
    assert.match(record.sha256, /^[0-9a-f]{64}$/);
    assert.deepEqual(record.matches, {root:true,updater:true,endpoint:true,package:true,schema:true});
  }
  assert.notEqual(prior.sha256,next.sha256);
  assert.equal(next.sha256,release.installers[os].binarySha256);
}
assert.equal(r.legacy.length, 4);
for(const [channel,short] of [["buy","e3151ce89"],["feishu","b9b016d77"]]){
  const runs=r.legacy.filter(x=>x.channel===channel);
  assert.deepEqual(runs.map(x=>[x.offered,x.result,x.requests]),[["0.2.0","uptodate",1],["1.3.0","available",1]]);
  assert.ok(runs.every(x=>x.version==="1.2.0"&&x.commit.startsWith(short)));
  assert.equal(runs[1].downloadPage,"https://creatoros.aitongban.cloud/");
}
assert.deepEqual(r.payloads.map(x=>x.platform),["macos","windows"]);
for (const p of r.payloads) {
  assert.equal(p.fromBuild,r.old.commit.slice(0,9));
  assert.equal(p.toBuild,release.commit.slice(0,9));
  assert.equal(p.old.files,p.removed.files+p.same.files+p.changed.files);
  for(const key of ["files","plainBytes"])assert.equal(p.new[key],p.same[key]+p.added[key]+p.changed[key]);
  assert.equal(p.sameBytePercent,Number((p.same.plainBytes*100/p.new.plainBytes).toFixed(6)));
  const blocks=p.samePositionBlocks;
  assert.ok(blocks.blockBytes===65536 && blocks.plainBytes>=p.same.plainBytes && blocks.plainBytes<=p.new.plainBytes);
  assert.equal(blocks.percent,Number((100*blocks.plainBytes/p.new.plainBytes).toFixed(6)));
  if(p.platform==="windows"){
    const archive=release.windowsRuntime.retainedSignedResources["sidecar.tar.gz"];
    assert.equal(p.new.compressedSha256,archive.sha256);
    assert.equal(p.new.compressedBytes,archive.bytes);
  }
}
const index = new URL(officialIdentity.manifestUrl).pathname;
function trace(rows, expected) {
  assert.deepEqual(rows.map(x=>[x.path,x.length]), expected);
  for (const x of rows) {
    assert.equal(x.range,null);
    assert.ok(x.finished && x.status===200 && x.sent===x.length);
  }
}
assert.equal(r.sameControls.length,2);
for (const rows of r.sameControls) {
  assert.deepEqual(rows.map(x=>x.peer).sort(),["local","peer"]);
  trace(rows,[[index,2565],[index,2565]]);
}
const t=r.transition.proof;
trace(r.transition.requests,[[index,offer.size]]);
assert.deepEqual([t.from,t.to,t.manifest,t.bytes],["1.2.0","1.3.0",offer.sha256,offer.size]);
assert.deepEqual([t.mac,t.macNotes,t.macReady,t.windows,t.sameVersion,t.invalidRejected],["manual",true,false,"signed","current",true]);
assert.equal(t.winHash,platforms[win].sha256);
assert.equal(t.winSize,platforms[win].size);
for (const [run, manifest, target] of [[r.mac,original,mac],[r.cross,offer,win]]) {
  const packet=platforms[target], p=run.proof;
  assert.equal(p.manifest, manifest.sha256);
  assert.deepEqual([p.target,p.from,p.to,p.sha256,p.received,p.size], [target,"1.2.0","1.3.0",packet.sha256,packet.size,packet.size]);
  assert.ok(p.reopened && p.downloadAndVerifyMs>0);
  trace(run.requests,[[index,manifest.size],[new URL(packet.url).pathname,packet.size]]);
}
assert.equal(r.cross.proof.os,"macos"); // 不计作 Windows 本机传输。
assert.equal(r.mac.proof.candidateBinary,release.installers.mac.binarySha256);
assert.ok(r.mac.proof.alterationRejected && r.mac.proof.restored && r.mac.proof.macBundleSwapped);

const root=process.argv[2];
if (root) {
  const key=createPublicKey(readFileSync("frontend/branding/trust/creatoros-update-root-20260805.pub.pem"));
  let full;
  for (const [dir, summary, targets] of [["candidate",original,[mac,win]],["stage",offer,[win]]]) {
    const file=join(root,dir,"updates/latest.json");
    assert.deepEqual(fingerprint(file),summary);
    const doc=JSON.parse(readFileSync(file));
    assert.equal(doc.version,"1.3.0");
    assert.deepEqual(Object.keys(doc.desktop.platforms).sort(),targets);
    if(dir==="candidate")full=doc.desktop.platforms;
    for(const id of targets){
      const entry=doc.desktop.platforms[id];
      assert.deepEqual(entry,full[id]);
      const {size,sha256,relative,target,version}=verifyUpdate(entry,key,officialIdentity);
      assert.equal(target,id);assert.equal(version,"1.3.0");
      assert.equal(relative,platforms[id].relative);
      assert.deepEqual(fingerprint(join(root,dir,"updates",relative)),{size,sha256});
      assert.equal(sha256,platforms[id].sha256);
    }
  }
  const replay=execFileSync(process.execPath,["docs/verification/t1533/legacy.mjs",
    ...["rollback","stage"].map(dir=>join(root,dir,"updates/latest.json"))], {encoding:"utf8"});
  assert.deepEqual(replay.trim().split("\n").map(s=>JSON.parse(s)), r.legacy);
}
console.log("旧版提示、同版检查、平台选择及整包传输记录一致。");

// 两个实验只用于给出复用量。客户端实际请求大小仍以 transfer.json 为准。
const reuse=read("reuse.json");
const {binary,forward,runtime}=reuse;
assert.equal(binary.protocol,"offline-only");
assert.equal(forward.method,"tar-forward-only-zlib-6");
for (const f of ["method","python","zlib"])assert.equal(forward[f],runtime[f]);
for (const x of [binary,forward,runtime])assert.equal(x.measurements.length,2);
for(const [i,target] of [mac,win].entries()){
  const info=r.payloads[i], exact=binary.measurements[i], outer=forward.measurements[i], inner=runtime.measurements[i];
  assert.deepEqual([exact.target,outer.platform,inner.platform],[target,info.platform,info.platform]);
  assert.equal(exact.oldBytes,i===0?r.old.macUpdateBytes:r.old.setupBytes);
  assert.equal(exact.oldDigest,i===0?"d0393a948ce234a34961afe5dad77d217928959dcd4d939d3ed95b4bfba25456":"ca0041b3f0588a4123bced2bde3ab6b885bd1f5c1b3a9e52b64162cbce907eac");
  assert.deepEqual([exact.fullBytes,exact.digest],[platforms[target].size,platforms[target].sha256]);
  assert.equal(exact.newBlocks,exact.copyOps+exact.literalOps);
  assert.equal(exact.copied+exact.literal,exact.fullBytes);
  assert.equal(exact.commandBytes,exact.literal+exact.copyOps*8+exact.literalOps*4);
  assert.equal(exact.savedBytes,exact.fullBytes-exact.commandBytes);
  assert.deepEqual([outer.beforeSigned,outer.afterSigned],[exact.oldBytes,exact.fullBytes]);
  assert.equal(outer.copied+outer.literal,exact.fullBytes);
  assert.equal(outer.signedDigest,exact.digest);
  assert.equal(outer.rebuiltDigest,exact.digest);
  assert.equal(inner.fullRuntimeGzip,info.new.compressedBytes);
  assert.ok(inner.beforeTar>=info.old.plainBytes && inner.afterTar>=info.new.plainBytes);
  assert.equal(inner.copied+inner.literal,inner.afterTar);
  assert.match(inner.tarDigest,/^[a-f0-9]{64}$/);
  assert.equal(inner.rebuiltDigest,inner.tarDigest);
  for(const x of [outer,inner]){
    assert.ok(Number.isSafeInteger(x.streamBytes)&&x.streamBytes>0);
    assert.match(x.streamDigest,/^[a-f0-9]{64}$/);
  }
}
if(root){
  for(const [path,expected] of [["binary-reuse",binary],["binary-forward",forward],["runtime-reuse",runtime]])
    assert.deepEqual(JSON.parse(readFileSync(join(root,"records",path+".json"))),expected);
}
console.log("两端完整包及解压后运行归档的离线重建记录一致。");
