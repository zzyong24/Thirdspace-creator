// 真实签名应用的非破坏性检查。无论被测版本如何，都不会发送安装提交字节。
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createPublicKey, randomBytes } from "node:crypto";
import { once } from "node:events";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { fingerprint, officialIdentity, verifyUpdate } from "../../../frontend/scripts/desktop/desktop-update.mjs";

assert.equal(process.platform, "darwin");
assert.equal(process.argv.length, 4);
const app = resolve(process.argv[2]);
const source = resolve(process.argv[3]);
const exe = join(app, "Contents/MacOS/CreatorOS");
execFileSync("/usr/bin/codesign", ["--verify","--deep","--strict",app]);
const version = execFileSync("/usr/bin/plutil", ["-extract","CFBundleShortVersionString","raw",join(app,"Contents/Info.plist")], {encoding:"utf8"}).trim();
assert.equal(version,"1.3.0");
const entry=JSON.parse(readFileSync(source)).desktop.platforms["darwin-aarch64"];
const key=createPublicKey(readFileSync("frontend/branding/trust/creatoros-update-root-20260805.pub.pem"));
const offer=verifyUpdate(entry,key,officialIdentity);
assert.equal(offer.version,version);
const identity=fingerprint(exe);
const home=mkdtempSync(join(tmpdir(),"t1536-probe-"));
try {
  const cache=join(home,"Library/Application Support",officialIdentity.appIdentifier,"desktop-update-v1");
  const dir=join(cache,"apply-"+randomBytes(16).toString("hex"));
  mkdirSync(dir,{recursive:true});
  const ready=join(cache,"ready.json");
  copyFileSync(source,ready);
  const args=["--creatoros-apply-verified-update"];
  const options={cwd:dir,stdio:["pipe","ignore","ignore"],timeout:30000,
    env:{HOME:home,TMPDIR:home,PATH:"/usr/bin:/bin",LANG:"en_US.UTF-8"}};
  // 先用立即关闭的管道完成首次系统检查，避免把 Gatekeeper 检查时间算作助手等待。
  const cold=spawnSync(exe,args,{...options,input:""});
  assert.equal(cold.status,42);
  const child=spawn(exe,args,options);
  const done=once(child,"exit");
  let writeError;
  child.stdin.on("error",e=>{writeError=e});
  // 正确的助手会等待匿名管道中的指令。老版本在检查到裸文件路径不匹配时直接退出。
  child.stdin.write("{");
  await pause(4000);
  const waiting=child.exitCode===null && child.signalCode===null && child.stdin.writable;
  if(waiting)child.stdin.end(JSON.stringify({executable:exe,hash:offer.sha256}).slice(1)+"\n");
  const [exit,signal]=await done;
  assert.ok(waiting,"签名程序没有进入助手等待阶段");
  assert.equal(writeError,undefined);
  assert.equal(signal,null);
  assert.equal(exit,42);
  assert.deepEqual(readdirSync(dir),[]);
  assert.deepEqual(fingerprint(ready),fingerprint(source));
  assert.deepEqual(fingerprint(exe),identity);
  console.log("SIGNED_HOST_13 "+JSON.stringify({version,sha256:identity.sha256,waiting,sameVersionExit:exit,untouched:true}));
} finally {
  rmSync(home,{recursive:true});
}
