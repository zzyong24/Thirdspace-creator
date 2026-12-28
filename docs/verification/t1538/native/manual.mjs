import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { elapsed, hash } from "./runner.mjs";
import { session, installPrior, boot, verifyInstalled } from "./app.mjs";

const { app, args, commit, install, mac, next, prior, reportDir, run, state, target, temp, userData, work } = session;
assert.ok(mac && args.expect === "full" && target === "darwin-aarch64");
assert.equal(args["dmg-sha256"], "6f7f985837f65e231baab987468bf1aa6aea9ccc636832978d0f908a79f262cf");
assert.equal(prior.version, "1.3.0");
assert.equal(next.version,"1.3.2");
const before=join(temp,"from-dmg","CreatorOS_"+prior.version+"_aarch64.dmg");
const latest=join(temp,"to-dmg","CreatorOS_"+next.version+"_aarch64.dmg");
const latestSHA=process.env.EXPECT_DMG;
assert.match(latestSHA,/^[a-f0-9]{64}$/);
assert.equal(realpathSync(args.dmg),before);
for(const [p,sha] of [[before,args["dmg-sha256"]],[latest,latestSHA]]){
 assert.ok(lstatSync(p).isFile() && realpathSync(p)===p);
 assert.equal(hash(p),sha);
 run("/usr/bin/hdiutil",["verify",p]);
 run("/usr/bin/codesign",["--verify","--strict",p]);
 run("/usr/bin/xcrun",["stapler","validate",p]);
 run("/usr/sbin/spctl",["--assess","-t","open","--context","context:primary-signature",p]);
}
const report={target,commit,runId:process.env.GITHUB_RUN_ID,runnerImage:process.env.ImageVersion,method:"dmg-replacement",
 from:prior.version,to:next.version,fromDmg:args["dmg-sha256"],toDmg:latestSHA,initial:installPrior()};
assert.equal(realpathSync(install),install);
assert.equal(realpathSync(app),join(install,"CreatorOS.app"));
mkdirSync(state,{recursive:true,mode:0o700});
const specimen=randomBytes(112),sentinel=join(userData,"t1538-manual-preserve.bin");
writeFileSync(join(state,"disabled"),"off",{flag:"wx",mode:0o600});
writeFileSync(sentinel,specimen,{flag:"wx",mode:0o600});
report.initial.boot=await boot(prior);
assert.ok(readFileSync(sentinel).equals(specimen));
console.log("T1538_DMG_BOOT",prior.version,report.initial.boot.pageMs);
const volume=join(work,"volume-new");
const old=join(work,"previous.app");
assert.ok(!existsSync(old));
mkdirSync(volume);
run("/usr/bin/hdiutil",["attach","-quiet","-readonly","-nobrowse","-noautoopen","-mountpoint",volume,latest]);
const start=performance.now();
try{
 const mounted=join(volume,"CreatorOS.app");
 assert.ok(lstatSync(mounted).isDirectory());
 run("/usr/bin/codesign",["--verify","--deep","--strict",mounted]);
 run("/usr/sbin/spctl",["--assess","--type","execute",mounted]);
 const incoming=join(work,"incoming.app");
 run("/usr/bin/ditto",[mounted,incoming]);
 assert.equal(hash(join(incoming,"Contents/MacOS/CreatorOS")),next.main);
 assert.equal(hash(join(incoming,"Contents/Resources/sidecar.tar.gz")),next.sidecar);
 renameSync(app,old);
 try{renameSync(incoming,app)}catch(e){renameSync(old,app);throw e}
 report.replaceMs=elapsed(start);
}finally{run("/usr/bin/hdiutil",["detach",volume])}
report.files=verifyInstalled(next,{file:latest,sha256:latestSHA});
report.boot=await boot(next);
assert.equal(hash(join(old,"Contents/MacOS/CreatorOS")),prior.main);
assert.ok(readFileSync(sentinel).equals(specimen));
assert.ok(!existsSync(join(state,"ready.json")));
Object.assign(report,{sentinel:true,autoDisabled:true,previousIntact:true,gatekeeper:true,stapled:true,stapledContainer:"dmg",applicationGatekeeper:true});
writeFileSync(join(reportDir,"manual.json"),JSON.stringify(report,null,2)+"\n",{flag:"wx"});
console.log("T1538_MANUAL",report.from,report.to,report.initial.boot.pageMs,report.replaceMs,report.boot.pageMs,report.sentinel);
rmSync(work,{recursive:true,force:true,maxRetries:3});
