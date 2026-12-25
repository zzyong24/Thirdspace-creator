import { test } from "vitest";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { generateKeyPairSync } from "node:crypto";
import {
  buildUpdate,
  mergeUpdates,
  officialIdentity,
  locateArtifact,
  validateIdentity,
} from "./desktop-update.mjs";

function fixture(t, target = "darwin-aarch64", version = "1.3.1", overrides = {}) {
  const folder = mkdtempSync(join(tmpdir(), "creatoros-sign-test-"));
  t.onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(
    folder,
    target.startsWith("darwin") ? "CreatorOS.app.tar.gz" : "CreatorOS_1.3.1_x64-setup.exe",
  );
  writeFileSync(file, "test content for " + target);
  writeFileSync(
    file + ".sig",
    Buffer.from("untrusted comment: synthetic signature for " + target).toString("base64"),
  );
  const options = { target, version, folder, identity: officialIdentity, ...overrides };
  return { file, folder, options };
}

test("按目标选择唯一的签名桌面制品，拒绝历史重复、歧义和无签名制品", (t) => {
  const { folder, file } = fixture(t);
  writeFileSync(join(folder, "unrelated.msi.sig"), "old");
  assert.equal(locateArtifact(folder, "darwin-aarch64"), file);
  assert.throws(() => locateArtifact(folder, "windows-x86_64"));
  writeFileSync(join(folder, "Old.app.tar.gz"), "old");
  writeFileSync(join(folder, "Old.app.tar.gz.sig"), "ignored");
  assert.throws(() => locateArtifact(folder, "darwin-aarch64"));
  assert.throws(() => locateArtifact(folder, "unknown"));
});

test("两个平台独立签名，合并后保持旧版只读字段，固定同源路径与摘要", (t) => {
  const { publicKey: root, privateKey: key } = generateKeyPairSync("ed25519");
  const mac = fixture(t),
    win = fixture(t, "windows-x86_64");
  const entries = [mac, win].map(({ options }) => buildUpdate({ ...options, key }));
  const merged = mergeUpdates(entries, { root, identity: officialIdentity, notes: "版本更新" });
  assert.equal(merged.version, "1.3.1");
  assert.equal(merged.notes, "版本更新");
  assert.deepEqual(Object.keys(merged.desktop.platforms).sort(), ["darwin-aarch64", "windows-x86_64"]);
  const meta = JSON.parse(Buffer.from(merged.desktop.platforms["windows-x86_64"].payload, "base64"));
  assert.equal(meta.packageRef, "creatoros-official");
  assert.equal(meta.channelRef, "official");
  assert.match(meta.sha256, /^[0-9a-f]{64}$/);
  assert.equal(meta.size, readFileSync(win.file).length);
  assert.equal(
    meta.url,
    "https://creatoros.aitongban.cloud/updates/desktop/1.3.1/windows-x86_64-setup.exe",
  );
  assert.throws(() => mergeUpdates([...entries, entries[0]], { root, identity: officialIdentity }));
  for (const field of ["payload", "signature"]) {
    const damaged = structuredClone(entries);
    damaged[0][field] = damaged[0][field].replace(/^./, "$");
    assert.throws(() => mergeUpdates(damaged, { root, identity: officialIdentity }));
  }
  const foreign = {
    ...officialIdentity,
    channelRef: "another",
    packageRef: "another",
    appIdentifier: "com.example.another",
    manifestUrl: "https://sub.example.com/updates/latest.json",
  };
  assert.throws(() => mergeUpdates(entries, { root, identity: foreign }));
  assert.throws(() =>
    mergeUpdates(entries, { root: generateKeyPairSync("ed25519").publicKey, identity: officialIdentity }),
  );
  const different = buildUpdate({ ...win.options, key, version: "1.3.2" });
  assert.throws(() => mergeUpdates([entries[0], different], { root, identity: officialIdentity }));
  assert.throws(() => mergeUpdates([], { root, identity: officialIdentity }));
});

test("渠道没有固定 HTTPS 源时禁止自动发行，旧包仍可独立制作", (t) => {
  const { options } = fixture(t);
  const { privateKey: key } = generateKeyPairSync("ed25519");
  for (const version of ["", "1", "../latest", "v2.1.0", "1.0.0-beta.1", "1.0.0+local", "01.2.3"]) {
    assert.throws(() => buildUpdate({ ...options, key, version }));
  }
  for (const manifestUrl of [
    "",
    "http://site/updates/latest.json",
    "https://a:b@site/latest.json",
    "https://site/latest.json#x",
    "https://site/latest.json?x=1",
    "https://site/%2f/latest.json",
    "https://site/../latest.json",
  ]) {
    assert.throws(() => validateIdentity({ ...officialIdentity, manifestUrl }));
  }
});

test("发行合并只复制核对过的最终文件，拒绝换包和缺少指定平台", async (t) => {
  const { writePart, assemble } = await import("./desktop-update-release.mjs");
  const { publicKey: root, privateKey: key } = generateKeyPairSync("ed25519");
  const mac = fixture(t);
  const win = fixture(t, "windows-x86_64");
  const input = join(mac.folder, "parts");
  const output = join(mac.folder, "deploy");
  const identity = officialIdentity;
  writePart({ ...mac.options, root, key, out: input });
  assert.throws(() =>
    assemble({ input, output, root, identity, targets: ["darwin-aarch64", "windows-x86_64"] }),
  );
  writePart({ ...win.options, root, key, out: input });
  assemble({ input, output, root, identity, targets: ["darwin-aarch64", "windows-x86_64"] });
  const live = JSON.parse(readFileSync(join(output, "latest.json")));
  assert.equal(live.version, "1.3.1");
  const path = "desktop/1.3.1/windows-x86_64-setup.exe";
  assert.deepEqual(readFileSync(join(output, path)), readFileSync(win.file));
  writeFileSync(join(input, path), "different installer");
  assert.throws(() => assemble({ input, output: output + "-bad", root, identity }));
  assert.throws(() => readFileSync(join(output + "-bad", "latest.json")));
});

test("共用官网域名时渠道路径也必须精确对应", () => {
  const channel = {
    packageRef: "unit-test",
    channelRef: "partner-demo",
    appIdentifier: "com.example.unit",
    manifestUrl: "https://creatoros.aitongban.cloud/updates/v2/packages/unit-test/stable/latest.json",
  };
  assert.equal(validateIdentity(channel), channel);
  assert.throws(() => validateIdentity({ ...channel, manifestUrl: officialIdentity.manifestUrl }));
  assert.throws(() => validateIdentity({ ...channel, packageRef: "unit-test-wrong" }));
});
