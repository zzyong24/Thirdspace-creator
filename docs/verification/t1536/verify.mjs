import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const read=name=>JSON.parse(readFileSync(new URL(name, import.meta.url)));
const r=read("assistant-host.json"), release=read("../t1532/release.json");
const upgrade=read("../t1533/transfer.json");
assert.equal(r.commit,release.commit);
assert.equal(r.prior,"dcb0a499b8fc0aeb4c2bd24c2fcf720e33baa1fd");
assert.equal(r.oldHelper.cleanupTestCode,101);
assert.equal(r.oldHelper.launched,false);
assert.deepEqual(r.releaseTests,{files:4,tests:59});
assert.deepEqual(r.updaterTests,{files:7,tests:53});
assert.deepEqual(r.macNative.map(x=>x.passed),[11,1,1,1]);
assert.deepEqual(r.macNative.map(x=>x.ignored),[3,0,0,0]);
const cases=new Set(r.macNative.flatMap(x=>x.cases));
assert.equal(cases.size,14);
for (const name of [
  "install::mac_helper_cleanup_preserves_installed_binary",
  "install::platform::session_is_fresh_and_owned_by_this_app",
  "tests::isolated_https_release_smoke","tests::native_installer_smoke","install::isolated_full_package"
]) assert.ok(cases.has(name));
assert.deepEqual(r.newHost,{sha256:release.installers.mac.binarySha256,version:"1.3.0",waiting:true,sameVersionExit:42,untouched:true});
assert.deepEqual(r.rejection.map(x=>x.scenario),["foreign","stale","target","wrong-hash","invalid-id","cancel"]);
for(const step of r.rejection) {
  assert.equal(step.exit,42);
  assert.ok(step.preserved);
  assert.equal(step.listening,step.scenario==="cancel");
}
assert.deepEqual(r.recovery.map(x=>x.changed),[false,true]);
for(const result of r.recovery){
  assert.equal(result.package,upgrade.signed.platforms["darwin-aarch64"].sha256);
  assert.equal(result.exit,42);
  assert.ok(result.missingAfterListening && result.intact && result.cleaned);
  assert.equal(result.rolledBack,!result.changed);
  assert.equal(result.restarted,!result.changed);
}
assert.deepEqual(r.localManualChecks.map(x=>x.from),["b9b016d77","e3151ce89","b22f2f277"]);
assert.ok(r.localManualChecks.every(x=>x.to==="1.3.0" && x.bundle==="verified" && x.sentinel && x.restored));
assert.deepEqual(r.newHost,r.dmgHost);
assert.ok(r.archiveMainFilesMatchDMG);
assert.deepEqual(r.tickets,{dmg:true,appFromDmg:false,appFromDmgExit:65,appFromUpdate:true,gatekeeper:true});
assert.deepEqual(r.archiveDiff,["Contents/CodeResources"]);
console.log("正式签名进程、取消、变更目标保护、丢包恢复与手动覆盖记录一致。");
