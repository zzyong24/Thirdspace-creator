// 离线核对本次发布凭据。可选传入发行归档目录，流式校验安装包、索引和替换前后的线上配置。
import assert from "node:assert/strict";
import { createHash, createPublicKey } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  fingerprint, officialIdentity, releaseIdentity, verifyUpdate,
} from "../../../frontend/scripts/desktop/desktop-update.mjs";

const read = name => readFileSync(new URL(name, import.meta.url));
const json = name => JSON.parse(read(name));
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const pair = ({ size, sha256 }) => ({ size, sha256 });
const previous = json("../t1539/receipt.json");
const site = json("site.json");
const { commit, run, version, packages, build, native, regression, installed, siteChecks, pages, delivery, windows } = json("receipt.json");
const win = "windows-x86_64";
assert.deepEqual([commit, run, version], ["f386ab3ac831c2f93202dc1d363c85b0f0dec291", 52527154656, "1.3.3"]);
assert.deepEqual([site.commit, Number(site.run), site.version], [commit, run, version]);
assert.deepEqual([build.main.commit, build.main.run, build.main.success], [commit, 52527144093, 29]);
assert.ok(build.mac.developerId && build.mac.notarized && build.mac.ticket && build.mac.gatekeeper && build.mac.boot);
assert.ok(build.win.installed && build.win.uninstalled && build.win.upgradeRuntimeReplaced);
assert.equal(build.win.authenticode, false);
assert.equal(build.win.size, packages.win.size);
assert.equal(build.win.firstLaunchWarning, build.win.bootMs > 45000);
assert.deepEqual(build.windowsComparison.map(v => v.run), [previous.run, run]);
assert.ok(build.windowsComparison.every(v => v.installMilliseconds > 0 && v.mainPageLoadFinished && v.cliHelpVerified));
assert.ok(Math.abs(build.windowsComparison[1].firstLaunchMilliseconds - build.win.bootMs) <= 1);

const key = createPublicKey(read("../../../frontend/branding/trust/creatoros-update-root-20260805.pub.pem"));
assert.equal(sha(key.export({ type: "spki", format: "der" })), releaseIdentity.releaseTrustRootSha256);
const data = read("latest.json");
const latest = JSON.parse(data);
assert.equal(latest.version, version);
assert.deepEqual(Object.keys(latest.desktop.platforms), [win]);
const offer = verifyUpdate(latest.desktop.platforms[win], key, officialIdentity);
assert.equal(offer.version, version);
assert.deepEqual(pair(offer), pair(packages.win));
assert.equal(packages.win.sha256, "10c09645319d4330f98fd52428fa18b3848cb0109a9538aa9e684a29bd4015bc");
assert.equal(packages.mac.sha256, "3c990c86561bd54de5a65a330e5d889d139279d7247653835b9cf8ae851f7918");
assert.equal(sha(data), "379659204717e9d1b743125bea5994c70b5a628bccb3d54e23175b8e550495b9");
assert.deepEqual(build.index.map(e => e.target).sort(), ["darwin-aarch64", win]);
for (const item of build.index) {
  const expected = item.target === win ? offer : build.macArchive;
  assert.deepEqual(pair(item), pair(expected));
  assert.deepEqual({ size: item.indexSize, sha256: item.indexSha256 }, pair(expected.delta ?? expected.index));
  assert.ok(item.version === version && item.blocks > 0);
}

assert.deepEqual([native.run, native.commit], [52534740789, "eae94a382e2ce6045564297b16f3fa0f0c16e03c"]);
assert.equal(native.source, previous.commit);
assert.deepEqual(regression.led047, { files: 8, passed: 301 });
assert.deepEqual(regression.led053, { passed: 206, skipped: 1 });
assert.deepEqual(regression.windowsCmd.map(j => j.job), [162536991141, 162536991277]);
assert.ok(regression.windowsCmd.every(j => j.run === native.run && j.passed && j.name.includes("Windows真实cmd入口")));
for (const mode of ["full", "delta"]) {
  const t = native[mode];
  const from = mode === "delta" ? "1.3.2" : "1.3.0";
  assert.deepEqual([t.from, t.to, t.compiled, t.transport.mode], [from, version, from, mode]);
  assert.equal(t.fromPackage, mode === "delta" ? previous.packages.win.sha256 : "920bd340895d2302009b2ba77853845654a63925a4e5038bdd0d9d2e02c2c900");
  assert.equal(t.toPackage, offer.sha256);
  assert.equal(t.transport.sha256, offer.sha256);
  assert.deepEqual([t.transport.target, t.transport.from, t.transport.to], [win, from, version]);
  assert.equal(t.transport.fullBytes - t.transport.measuredBytes, t.transport.savedBytes);
  assert.deepEqual([t.rollback.exit, t.rollback.version, t.rollback.main], [42, from, t.initialMain]);
  assert.deepEqual([t.upgrade.exit, t.upgrade.version], [0, version]);
  assert.notEqual(t.initialMain, t.upgrade.main);
  for (const s of [t.rollback, t.upgrade]) {
    assert.ok(s.preserved && s.cacheCleared && s.sessionCleaned && s.aliveAfterHelper && s.reopenMs > 0);
  }
  assert.ok(t.uninstall.cleaned && t.uninstall.hostRemoved && t.uninstall.processExited && t.uninstall.userDataPreserved);
  assert.deepEqual(t.repairs.map(x => x.scenario), ["missing", "stale"]);
  assert.ok(t.repairs.every(x => x.updateCacheCleared && x.userDataPreserved && x.recoveredSha256 === t.repairs[0].recoveredSha256));
}
assert.equal(native.delta.upgrade.main, native.full.upgrade.main);
assert.equal(native.full.transport.savedBytes, 0);
const mac = native.manual;
assert.deepEqual([mac.from, mac.fromDmg, mac.to, mac.toDmg], [previous.version, previous.packages.mac.sha256, version, packages.mac.sha256]);
assert.equal(mac.stapledContainer, "dmg");
assert.ok(mac.autoDisabled && mac.gatekeeper && mac.replaceMs > 0 && mac.beforeMs > 0);
assert.ok(mac.sentinel && mac.previousIntact && mac.stapled && mac.applicationGatekeeper && mac.afterMs > 0);
assert.deepEqual([installed.fromVersion, installed.toVersion, installed.dmg, installed.main, installed.sidecar],
  ["1.2.0", version, mac.toDmg, mac.main, mac.sidecar]);
assert.ok(installed.atomicSwap && installed.restoredBackup && installed.launch.mainPageLoaded && installed.launch.stillRunning && installed.launch.sidecar);

assert.ok(installed.launch.executableMatchesArchive && installed.launch.signedServer && installed.launch.loopbackListener);
assert.equal(site.buy.oldHash, previous.siteChecks.buySha256);
assert.equal(siteChecks.buySha256, site.buy.nextHash);
assert.equal(siteChecks.reportSha256, sha(read("../t1434/r10/frontend-report.md")));
assert.deepEqual(siteChecks.widths, [...previous.siteChecks.widths].sort((a, b) => a - b));
assert.ok(siteChecks.staticUnchanged && siteChecks.buy === previous.siteChecks.buy);
assert.deepEqual(siteChecks.links, site.buy.downloads.map(({ href, buttonLabel }) => ({ href, buttonLabel })));
assert.equal(siteChecks.links[1].href, previous.siteChecks.oldWindowsHref);
assert.equal(siteChecks.links[0].href, "https://creatoros.aitongban.cloud/updates/CreatorOS_1.3.3_f386ab3ac_macos-arm64.dmg");
const click = siteChecks.windowsClick;
assert.equal(click.button, siteChecks.links[1].buttonLabel);
assert.equal(click.title, "当前安装包｜CreatorOS v1.3.3（体验与正式版通用）");
assert.deepEqual(click.files, [packages.mac.file, packages.win.file]);
assert.equal(click.preview, true);
for (const role of ["buyer", "trial"]) {
  const p = pages[role];
  assert.equal(p.before, previous.pages[role].after);
  assert.ok(p.after > p.before && p.sameDocument && p.referencesPreserved && p.historicalTextVerified);
  assert.equal(p.retainedAttachments, previous.pages[role].retainedAttachments + 2);
  assert.equal(p.originalBlocks, previous.pages[role].originalBlocks + previous.pages[role].newBlocks);
  assert.equal(p.originalBlocks - p.unchangedBlocks, 2);
  assert.equal(p.newBlocks, 19);
  assert.match(p.contentSha256, /^[a-f0-9]{64}$/);
  for (const k of ["mac", "win"]) {
    const d = p.downloads[k];
    assert.equal(d.file, packages[k].file);
    assert.deepEqual(pair(d), pair(packages[k]));
    assert.ok(d.ms > 0 && d.method.includes("Ego Lite"));
  }
}

const { files, pointers, legacy, partial, origins } = delivery;
const checks = { mac: packages.mac, win: offer, index: offer.delta, latest: { sha256: sha(data), size: data.length } };
for (const [k, ref] of Object.entries(checks)) assert.deepEqual(pair(files[k]), pair(ref));
assert.ok(Object.values(files).every(f => f.status === 200 && f.ms > 0));
assert.equal(files.buy.sha256, site.buy.nextHash);
assert.deepEqual(origins.map(x => x.origin), ["tauri://localhost", "https://tauri.localhost"]);
for (const o of origins) assert.deepEqual([o.status, o.cors, o.cache, o.sha256], [200, "*", "no-cache", sha(data)]);
assert.ok(partial.length === 3 && partial.every(x => x.status === 206 && x.etag === partial[0].etag));
assert.match(partial[0].etag, /^".+"$/);
assert.deepEqual(partial.map(p => p.span), [[0, 1023], [1310720, 1311743], [offer.size - 2048, offer.size - 1]]);
assert.ok(partial.every(p => p.bytes === p.span[1] - p.span[0] + 1));
assert.ok(delivery.previous.length === 6 && delivery.previous.every(x => x.status === 206));
assert.deepEqual(legacy.map(x => x.channel), ["buy", "feishu"]);
for (const e of legacy) assert.deepEqual([e.version, e.offered, e.result, e.requests], ["1.2.0", version, "available", 1]);
const before = { buy: site.buy.oldHash, latest: sha(read("../t1539/latest.json")) };
const after = { buy: site.buy.nextHash, latest: sha(data) };
assert.deepEqual(pointers.map(p => p.action), ["stage", "buy", "latest", "verify"]);
assert.deepEqual(pointers.map(p => p.current), [before, { ...before, buy: after.buy }, after, after]);
for (const [i, p] of pointers.entries()) assert.deepEqual(p.previous, i ? pointers[i - 1].current : before);

const { full, delta, replay, parts } = windows;
assert.equal(windows.run, "52547726621");
assert.equal(windows.validator, "9d0cfc773c4e29e115ba6d2bbc934b57c02e5c4c");
assert.deepEqual(pair(parts), pair(offer));
assert.equal(parts.previousSha256, previous.packages.win.sha256);
assert.equal(parts.indexSha256, offer.delta.sha256);
assert.equal(parts.network.bytes + parts.inline.bytes + parts.local.bytes, offer.size);
assert.ok(parts.local.bytes > 0 && parts.inline.bytes <= offer.delta.size);
assert.deepEqual([replay.ranges, replay.bytes], [parts.network.ranges, parts.network.bytes + offer.delta.size + data.length]);
assert.deepEqual([delta.ranges, delta.bytes, full.ranges, full.bytes], [replay.ranges, replay.bytes, 0, offer.size + data.length]);
assert.ok(delta.ranges > 0 && delta.ranges <= 128);
assert.equal(native.delta.transport.ranges, delta.ranges);
assert.equal(native.delta.transport.savedBytes, full.bytes - delta.bytes);
for (const v of [full, delta]) {
  assert.deepEqual([v.from, v.to, v.manifestSha256, v.target, v.sha256], [previous.version, version, sha(data), win, offer.sha256]);
  assert.equal(v.verifiedPreviousSha256, v === delta ? previous.packages.win.sha256 : null);
  assert.ok(v.reopened && v.sameVersion && v.sameVersionBytes === data.length && v.reconstructedBytes === offer.size);
  assert.ok(v.checkDownloadAndVerifyMs >= v.downloadAndVerifyMs && v.downloadAndVerifyMs > 0 && v.reopenAndVerifyMs > 0);
}
assert.ok(delta.bytes < full.bytes && delta.checkDownloadAndVerifyMs < full.checkDownloadAndVerifyMs);

if (process.argv[2]) {
  const root = process.argv[2];
  for (const [file, expected] of [
    ["creatoros/updates/" + offer.relative, offer],
    ["creatoros/updates/" + offer.relative + ".blocks", offer.delta],
    ["creatoros" + new URL(siteChecks.links[0].href).pathname, packages.mac],
    ["feishu/" + packages.mac.file, packages.mac], ["feishu/" + packages.win.file, packages.win],
    ["creatoros/updates/latest.json", files.latest], ["creatoros-buy/products/creatoros.json", files.buy],
    ["previous/creatoros/updates/latest.json", previous.delivery.files.latest],
    ["previous/creatoros-buy/products/creatoros.json", previous.delivery.files.buy],
  ]) assert.deepEqual(fingerprint(join(root, file)), pair(expected), file);
}
console.log("安装包与签名、双端升级和本机安装、下载页面、四份附件及公网传输记录均一致。");
