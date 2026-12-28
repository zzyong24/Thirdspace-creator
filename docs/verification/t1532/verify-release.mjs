// 从仓库根执行。可附加交付目录参数，逐个复算安装器、内含程序与 actions 回执。
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fingerprint, officialIdentity } from "../../../frontend/scripts/desktop/desktop-update.mjs";

const receipt = JSON.parse(readFileSync(new URL("release.json", import.meta.url)));
const {commit, installers: {mac, win}, windowsRuntime: installed} = receipt;
assert.equal(commit, "6802b5c5990de34ac11c59d938836c27e8f2c41b");
assert.equal(receipt.verify.run, 52223919250);
assert.equal(receipt.verify.passed, 29);
assert.equal(receipt.run, 52223926688);
assert.equal(receipt.assembly.conclusion, "success");
assert.ok(mac.signed && mac.notarized && !win.signed);
assert.equal(mac.name, "CreatorOS_1.3.0_aarch64.dmg");
assert.equal(win.name, "CreatorOS_1.3.0_x64-setup.exe");
assert.equal(mac.buildBinarySha256, mac.binarySha256);
assert.equal(win.bundleType.verifiedBuildHash, win.buildBinarySha256);
assert.notEqual(win.buildBinarySha256, win.binarySha256);
assert.equal(installed.setupBytes, win.size);
assert.ok(installed.firstLaunchMilliseconds < 120000);
assert.ok(installed.cliHelpVerified && installed.mainPageLoadFinished);
assert.ok(installed.installMilliseconds > 0 && installed.firstLaunchMilliseconds > 0);
const required = {win: [32,33,35,36,37,38,39,40,41,42,43,44,48,49,50], mac: [32,33,35,36,37,38,40,44,45,46,47,48,52]};
for (const os of ["win","mac"]) {
  const item = receipt.installers[os];
  assert.equal(item.creator, commit);
  assert.equal(item.appIdentifier, officialIdentity.appIdentifier);
  assert.equal(item.publishAuthorized, false);
  assert.equal(item.claimEnabled, false);
  const job = receipt.builds[os];
  assert.equal(job.conclusion, "success");
  assert.ok(required[os].every(n => job.passed.includes(n)));
  assert.match(item.sha256, /^[0-9a-f]{64}$/);
  assert.ok(Number.isSafeInteger(item.size) && item.size > 0);
}

const root = process.argv[2];
if (root) {
  for (const [os, info] of Object.entries({win,mac})) {
    const zip = join(root, "records", os + "id.zip");
    const binding = receipt.artifacts.find(a => a.name.startsWith("t635-product-identity-" + (os === "mac" ? "darwin" : "windows")));
    assert.equal("sha256:" + fingerprint(zip).sha256, binding.digest);
    const origin = JSON.parse(execFileSync("unzip", ["-p", zip, "creatoros-release-attestation.json"]));
    assert.equal(origin.productIdentity.binarySha256, "sha256:" + info.buildBinarySha256);
    assert.equal(origin.releaseCommits.creator, commit);
    assert.equal(origin.releaseCommits.complete, true);
    const installers = origin.artifacts.filter(a => a.path.endsWith("/" + info.name));
    assert.equal(installers.length, 1);
    assert.equal(installers[0].sha256, "sha256:" + info.sha256);
    assert.equal(installers[0].bytes, info.size);
    assert.deepEqual(fingerprint(join(root,"candidate",info.name)), {size:info.size,sha256:info.sha256});
  }

  // Tauri 在打进 NSIS 时写入包类型。回执指向构建目录的程序，安装器内的程序需另外核实。
  // 检查两个原始摘要和字段位置，全程不修改程序或签名。
  const exe = execFileSync("7zz", ["e","-so",join(root,"candidate",win.name),"CreatorOS.exe"], {maxBuffer:64*1024*1024});
  assert.equal(createHash("sha256").update(exe).digest("hex"), win.binarySha256);
  const prefix = "__TAURI_BUNDLE_TYPE_VAR_";
  const index = exe.indexOf(prefix);
  assert.ok(index >= 0 && exe.lastIndexOf(prefix) === index);
  const at = index + prefix.length;
  assert.equal(at, win.bundleType.at);
  assert.equal(exe.subarray(at,at+3).toString(), "NSS");
  const build = createHash("sha256").update(exe.subarray(0,at)).update("UNK").update(exe.subarray(at+3)).digest("hex");
  assert.equal(build, win.buildBinarySha256);
}
console.log("双端发行回执、构建身份、安装与启动检查一致。");
