// 以 1.3.2 的固定制品和公开清单复核读回记录。可另传本次发行目录做离线文件校验。
import assert from "node:assert/strict";
import { createPublicKey, createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  fingerprint, officialIdentity, releaseIdentity, verifyUpdate,
} from "../../../frontend/scripts/desktop/desktop-update.mjs";

const read = name => readFileSync(new URL(name, import.meta.url));
const json = name => JSON.parse(read(name));
const sha = b => createHash("sha256").update(b).digest("hex");
const pair = ({ size, sha256 }) => ({ size, sha256 });
const native = json("../t1538/results.json");
const site = json("site.json");
const prior = json("../t1537/receipt.json");
const report = json("receipt.json");
const { commit, version, run, packages, siteChecks, pages, delivery, windows } = report;
const win = "windows-x86_64";
const root = createPublicKey(read("../../../frontend/branding/trust/creatoros-update-root-20260805.pub.pem"));
assert.equal(sha(root.export({ type: "spki", format: "der" })), releaseIdentity.releaseTrustRootSha256);
assert.equal(commit, "cebeaf2a511544cac02857c3fa6525fc168b174c");
assert.deepEqual([version, run, commit], ["1.3.2", 52281815455, native.commit]);
assert.deepEqual([site.version, Number(site.run), site.commit], [version, native.workflow.id, commit]);

const data = read("latest.json");
const doc = JSON.parse(data);
assert.equal(doc.version, version);
assert.deepEqual(Object.keys(doc.desktop.platforms), [win]);
const release = verifyUpdate(doc.desktop.platforms[win], root, officialIdentity);
assert.equal(release.version, version);
assert.deepEqual(pair(release), pair(native.packages[win]));
assert.deepEqual(pair(release.delta), {
  sha256: native.packages[win].indexSha256, size: native.packages[win].indexSize,
});
assert.deepEqual(pair(packages.win), pair(release));
assert.equal(packages.mac.sha256, native.manual.toDmg);
assert.equal(packages.mac.size, 910436603);
assert.equal(sha(data), "c22c2e004c94a9f1118b32c2f8b2bb6f0a57e99da596dcbe62671cb839ce3fe9");
assert.equal(site.buy.oldHash, prior.web["products/creatoros.json"].sha256);
assert.equal(siteChecks.buySha256, site.buy.nextHash);
assert.equal(siteChecks.oldWindowsHref, site.buy.downloads[1].href);
assert.equal(siteChecks.oldWindowsHref, prior.store.journey.links[1].href);
assert.deepEqual(siteChecks.links, site.buy.downloads.map(({ href, buttonLabel }) => [href, buttonLabel]));
assert.equal(siteChecks.home, prior.store.journey.home);
assert.equal(siteChecks.buy, prior.store.journey.stepTwo);
assert.equal(siteChecks.buyer, prior.store.journey.buyer);
assert.equal(siteChecks.reportSha256, sha(read("../t1434/r9/frontend-report.md")));
assert.equal(siteChecks.widths.length, new Set(siteChecks.widths).size);
for (const w of [320, 390, 1440, 3440]) assert.ok(siteChecks.widths.includes(w));
for (const [name, count] of [["buyer", 19], ["trial", 10]]) {
  const page = pages[name];
  assert.equal(page.before, prior.attachments[name].revision);
  assert.ok(page.after > page.before && page.referencesPreserved && page.historicalTextVerified);
  assert.equal(page.retainedAttachments, count);
  for (const id of ["win", "mac"]) {
    const download = page.downloads[id];
    assert.deepEqual(pair(download), pair(packages[id]));
    assert.equal(download.file, packages[id].file);
    assert.ok(download.ms > 0);
  }
}

const { files, origins, legacy, previous, pointers } = delivery;
for (const [id, expected] of [["mac", packages.mac], ["win", release], ["index", release.delta]]) {
  const r = files[id];
  assert.deepEqual(pair(r), pair(expected));
  assert.ok(r.status === 200 && r.ms > 0);
}
assert.deepEqual(origins.map(x => x.origin), ["tauri://localhost", "https://tauri.localhost"]);
for (const r of origins) {
  assert.deepEqual([r.status, r.cors, r.cache, r.size, r.sha256], [200, "*", "no-cache", data.length, sha(data)]);
}
assert.equal(legacy.length, 2);
assert.deepEqual(legacy.map(r => r.channel), ["buy", "feishu"]);
for (const r of legacy) {
  assert.deepEqual([r.version, r.offered, r.result, r.requests], ["1.2.0", version, "available", 1]);
  assert.equal(r.downloadPage, prior.store.journey.home);
}
assert.deepEqual(previous.map(r => r.size), prior.assets.map(r => r.size));
assert.ok(previous.every(r => r.status === 206));
assert.deepEqual(pointers.map(x => [x.action, x.after.buy, x.after.latest]), [
  ["assets", "previous", "previous"], ["buy", "new", "previous"],
  ["latest", "new", "new"], ["verify", "new", "new"],
]);
assert.ok(pointers.every((p,i) => i === 0 || p.time >= pointers[i - 1].time));

const lab = native.observations.find(x => x.target === win && x.kind === "delta");
const { full, delta, replay } = windows;
assert.equal(windows.run, 52308650861);
assert.equal(windows.measuredFrom, lab.fromVersion);
assert.equal(delta.verifiedPreviousSha256, lab.oldSha256);
assert.equal(full.verifiedPreviousSha256, null);
// 回环计量的 localBytes 是整个制品减去 HTTP 区间，包含索引自带的小块。
const parts = json("windows-parts.json");
assert.equal(parts.run, windows.run);
assert.equal(parts.previousSha256, lab.oldSha256);
assert.equal(parts.indexSha256, release.delta.sha256);
assert.deepEqual(pair(parts), pair(release));
assert.deepEqual(parts.network, { ranges: delta.ranges, bytes: lab.withBase.packageBytes });
assert.equal(parts.local.bytes + parts.inline.bytes, lab.withBase.localBytes);
assert.equal(lab.withBase.localBytes + parts.network.bytes, release.size);
assert.ok(parts.local.blocks > 0 && parts.inline.blocks > 0);
assert.ok(parts.inline.blocks <= native.packages[win].inline && parts.inline.bytes <= release.delta.size);
assert.equal(parts.network.bytes + release.delta.size + data.length, delta.bytes);
for (const [result, local, useBase] of [[full, lab.noBase, false], [delta, lab.withBase, true]]) {
  assert.deepEqual([result.from, result.to, result.target, result.size], [lab.fromVersion, version, win, release.size]);
  assert.deepEqual([result.usedBaseArgument, result.reopened, result.sameVersion], [useBase, true, true]);
  assert.equal(result.manifestSha256, sha(data));
  assert.equal(result.sha256, release.sha256);
  assert.equal(result.reconstructedBytes, release.size);
  assert.equal(result.ranges, local.rangeRequests);
  assert.equal(result.bytes, local.packageBytes + local.indexBytes + data.length);
  assert.equal(result.sameVersionBytes, data.length);
  assert.ok(result.reopenAndVerifyMs > 0);
  assert.ok(result.checkDownloadAndVerifyMs >= result.downloadAndVerifyMs && result.downloadAndVerifyMs > 0);
}
assert.ok(delta.bytes < full.bytes && delta.checkDownloadAndVerifyMs < full.checkDownloadAndVerifyMs);
assert.deepEqual([replay.ranges, replay.bytes], [delta.ranges, delta.bytes]);
assert.ok(replay.ms > 0);

if (process.argv[2]) {
  const dir = process.argv[2];
  for (const [path, expected] of [
    ["creatoros/updates/" + release.relative, release],
    ["creatoros/updates/" + release.relative + ".blocks", release.delta],
    ["creatoros" + new URL(site.buy.downloads[0].href).pathname, packages.mac],
    ["feishu/" + packages.mac.file, packages.mac], ["feishu/" + packages.win.file, packages.win],
  ]) assert.deepEqual(fingerprint(join(dir, path)), pair(expected));
  assert.ok(readFileSync(join(dir, "creatoros/updates/latest.json")).equals(data));
  assert.equal(sha(readFileSync(join(dir, "creatoros-buy/products/creatoros.json"))), site.buy.nextHash);
}
console.log("版本、签名、官网、两页四份附件、Windows 整包与增量实测一致。");
