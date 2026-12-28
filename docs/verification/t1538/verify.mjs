// 在仓库根执行，可额外传入正式构建的合并更新目录。
import assert from "node:assert/strict";
import { createHash, createPublicKey } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  fingerprint, maxIndexBytes, officialIdentity, releaseIdentity, verifyUpdate,
} from "../../../frontend/scripts/desktop/desktop-update.mjs";
import { verifyIndex } from "../../../frontend/scripts/desktop/desktop-update-blocks.mjs";

const read = path => readFileSync(path, "utf8");
const config = path => JSON.parse(read(path));
const { version } = config("frontend/package.json");
assert.equal(config("frontend/src-tauri/tauri.conf.json").version, version);
for (const file of ["Cargo.lock", "Cargo.toml"]) {
  assert.equal(read("frontend/src-tauri/" + file)
    .match(/^name = "creatoros-desktop"\r?\nversion = "([^"]+)"$/m)?.[1], version);
}
const win = config("frontend/src-tauri/tauri.windows.conf.json").bundle;
assert.deepEqual(win.externalBin, []);
assert.deepEqual(config("frontend/src-tauri/tauri.dev.conf.json").bundle.externalBin,
  config("frontend/src-tauri/tauri.conf.json").bundle.externalBin);
assert.equal(win.windows.nsis.compression, "none");
assert.ok(win.resources.includes("sidecar.tar.gz.sig"));
assert.ok(!win.resources.includes("sidecar.tar.gz"));
const hook = read("frontend/src-tauri/windows/installer-hooks.nsh");
assert.equal((hook.match(/^\s*File .*oname=sidecar\.tar\.gz"/gm) || []).length, 1);
const root = createPublicKey(readFileSync("frontend/branding/trust/creatoros-update-root-20260805.pub.pem"));
assert.equal(createHash("sha256").update(root.export({ type:"spki",format:"der" })).digest("hex"),
  releaseIdentity.releaseTrustRootSha256);
const folder = process.argv[2];
if (!folder) {
  console.log("版本与打包配置一致，未传入制品，本次只检查源码配置。");
} else {
  const file = join(folder, "latest.json");
  assert.ok(lstatSync(file).size <= 64 * 1024);
  const { desktop, version: actual } = config(file);
  assert.equal(actual, process.argv[3] || version);
  assert.equal(desktop.schema, "creatoros-desktop-update/v1");
  for (const target of ["windows-x86_64", "darwin-aarch64"]) {
    const entry = desktop.platforms[target];
    const offer = verifyUpdate(entry, root, officialIdentity);
    assert.equal(offer.target, target);
    assert.equal(offer.version, actual);
    assert.ok(offer.delta && offer.delta.size <= maxIndexBytes, "该目标缺少有效签名索引");
    const { delta, ...legacy } = entry;
    assert.equal(verifyUpdate(legacy, root, officialIdentity).sha256, offer.sha256);
    const artifact = join(folder, offer.relative);
    const index = artifact + ".blocks";
    for (const [path, {size,sha256}] of [[artifact,offer], [index,offer.delta]]) {
      const meta = lstatSync(path);
      assert.ok(meta.isFile() && meta.size === size);
      assert.deepEqual(fingerprint(path), {size,sha256});
    }
    verifyIndex(artifact, index, offer);
    const { blocks } = config(index);
    const inline = blocks.filter(block => block.inline).length;
    console.log(JSON.stringify({target,version:actual,size:offer.size,sha256:offer.sha256,
      indexSize:offer.delta.size,indexSha256:offer.delta.sha256,blocks:blocks.length,inline}));
  }
}
