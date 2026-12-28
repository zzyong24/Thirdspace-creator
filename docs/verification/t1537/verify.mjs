// 仓库根执行。传入发布回执目录时，额外复验实际返回的清单及平台签名。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { officialIdentity } from "../../../frontend/scripts/desktop/desktop-update.mjs";
import { collect } from "./collect.mjs";

const data = name => JSON.parse(readFileSync(new URL(name, import.meta.url)));
const release = data("../t1532/release.json");
const { signed, legacy } = data("../t1533/transfer.json");
const site = data("../t1534/site.json");
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const folder = process.argv[2];
const record = process.argv[3] === "--record";
const r = record ? collect(folder) : data("receipt.json");

assert.equal(r.commit, "6802b5c5990de34ac11c59d938836c27e8f2c41b");
assert.equal(r.commit, release.commit);
assert.equal(r.run, 52223926688);
assert.equal(r.run, release.run);

const webFiles = ["assets/screenshots.css", "assets/screenshots.js", "creatoros/index.html", "products/creatoros.json"];
assert.deepEqual(Object.keys(r.web).sort(), webFiles);
for (const [path, response] of Object.entries(r.web)) {
  const source = readFileSync(new URL("../../../website/buy/" + path, import.meta.url));
  assert.equal(response.sha256, sha(source));
  assert.equal(response.size, source.length);
  assert.equal(response.status, 200);
  assert.equal(response.redirected, false);
}
assert.equal(r.web["products/creatoros.json"].sha256, site.buy.nextHash);
const { journey, widths, direct, slow, previous, guards } = r.store;
assert.equal(journey.home, new URL("/", officialIdentity.manifestUrl).href);
assert.equal(journey.stepOne, "https://buy.aitongban.cloud/creatoros/");
assert.equal(journey.stepTwo, journey.stepOne + "#download");
assert.equal(journey.brand, site.buy.header);
assert.equal(journey.subtitle, site.buy.subtitle);
assert.ok(journey.css);
assert.equal(journey.buyer, site.destinations.buyer);
assert.deepEqual(journey.links, site.buy.downloads.map(({ href, buttonLabel }) => ({ href, buttonLabel, external: true })));
assert.equal(new Set(widths).size, 33);
for (const { width } of site.adjusted) assert.ok(widths.includes(width));
assert.deepEqual(direct, [[1440,72], [390,72], [1024,72], [320,72]]);
assert.deepEqual(slow, [320,390,768,901,1024,1440,1728,3440]);
assert.deepEqual(previous, [["click",1992], ["direct",-1452]]);
assert.deepEqual(guards, ["keyboard","source","empty"]);
const regression = r.store.regression;
assert.equal(regression.exit, 0);
for (const [path, value] of [["verify-website.mjs", regression.scriptSha], ["r7/visible-copy.json", regression.baselineSha]]) {
  assert.equal(sha(readFileSync(new URL("../t1434/" + path, import.meta.url))), value);
}

const { mac, win } = release.installers;
for (const [name, retained] of [["buyer",17],["trial",8]]) {
  const page = r.attachments[name];
  assert.ok(page.revision > page.before);
  assert.equal(page.oldFiles, retained);
  assert.equal(page.downloads.length, 2);
  for (const [i, item] of page.downloads.entries()) {
    const expected = [mac, win][i];
    assert.deepEqual([item.file, item.sha256, item.size], [expected.name, expected.sha256, expected.size]);
  }
}

const expected = [[site.buy.downloads[0].href, mac], ...Object.values(signed.platforms).map(x => [x.url, x])];
assert.equal(r.assets.length, expected.length);
for (const [url, { size, sha256 }] of expected) {
  const file = r.assets.find(f => f.url === url);
  assert.ok(file && file.elapsed > 0, url);
  assert.deepEqual([file.head, file.range, file.status, file.size, file.sha256], [200, 206, 200, size, sha256]);
}
assert.equal(r.manifest.version, "1.3.0");
assert.deepEqual(r.manifest.targets, ["windows-x86_64"]);
assert.deepEqual(r.manifest.responses.map(x => x.origin), ["tauri://localhost", "https://tauri.localhost"]);
for (const row of r.manifest.responses) {
  assert.equal(row.url, officialIdentity.manifestUrl);
  assert.deepEqual([row.status, row.redirected, row.cors, row.cache], [200, false, "*", "no-cache"]);
  assert.deepEqual({ size: row.size, sha256: row.sha256 }, signed.offer);
}
assert.deepEqual(r.manifest.legacy, legacy);
const { buy, entry, before, update, after } = r.deployment;
assert.ok(buy <= entry && entry <= before.at && before.at <= update && update <= after.at);
for (const [audit, manifest] of [[before, "previous"], [after, "1.3.0"]]) {
  assert.equal(audit.manifest, manifest);
  assert.equal(audit.originalSiteDataUnchanged, 5);
  assert.equal(audit.backups, 6);
  assert.equal(audit.entries, webFiles.length);
  assert.ok(audit.oldMac);
}

if (folder) {
  assert.equal(sha(readFileSync(join(folder, "latest.json"))), signed.offer.sha256);
  if (!record) assert.deepEqual(collect(folder), r);
}
if (record) console.log(JSON.stringify(r, null, 2));
else console.log("v1.3.0 官网、33 组尺寸、飞书四份附件、三个分发文件与过渡清单记录一致。");
