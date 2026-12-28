// 从脱敏回执汇总，不访问用户账号、文档正文或服务器。只把公开的安装版信息纳入仓库。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { createPublicKey } from "node:crypto";
import { officialIdentity, verifyUpdate } from "../../../frontend/scripts/desktop/desktop-update.mjs";

const data = name => JSON.parse(readFileSync(new URL(name, import.meta.url)));
const release = data("../t1532/release.json");
const { signed } = data("../t1533/transfer.json");
const site = data("../t1534/site.json");

export function collect(dir) {
  const get = key => JSON.parse(readFileSync(join(dir, key + ".json")));
  const { pages } = get("pages");
  const confirmed = get("pages-recheck").result;
  const attachments = {};
  for (const channel of ["buyer", "trial"]) {
    const page = pages[channel];
    assert.deepEqual(confirmed[channel], { revision: page.revision, sameDocument: true, sameContent: true });
    assert.ok(page.oldResourcesPreserved && page.currentGuideMatches && page.audiencePreserved);
    const downloads = ["mac", "win"].map((platform, i) => {
      const { page: url, file, size, sha256, checked } = get("feishu-" + channel + "-" + platform);
      assert.equal(url, site.destinations[channel]);
      assert.deepEqual(page.files[i], { name: file, size });
      return { file, size, sha256, checked };
    });
    const { before, revision, oldFiles, oldImages, links, untouchedBlocks } = page;
    attachments[channel] = { before, revision, oldFiles, oldImages, links, untouchedBlocks, downloads };
  }

  const journey = get("journey");
  const live = get("nav-live");
  const widths = live.cases.map(row => {
    assert.ok(row.navOk && row.ok && row.top >= row.header);
    assert.deepEqual(row.overflow, [0, 0, 0]);
    assert.equal(row.buttons.length, 2);
    for (const [i, button] of row.buttons.entries()) {
      assert.ok(button.hit && button.height >= 40);
      assert.equal(button.text, site.buy.downloads[i].buttonLabel);
      assert.equal(button.href, site.buy.downloads[i].href);
    }
    return row.width;
  });
  const direct = get("direct-live").rows.map(row => {
    assert.ok(row.ok && row.navActive && row.top >= row.header);
    assert.deepEqual(row.links, site.buy.downloads.map(x => x.href));
    return [row.width, row.top];
  });
  const slow = get("slow-anchors").series.map(row => {
    assert.deepEqual(row.timing, { galleryMs: 850, productMs: 500 });
    assert.deepEqual(row.output.map(o => o.nav), ["click", "direct"]);
    for (const { before, final } of row.output) {
      assert.equal(before.offset, final.offset);
      assert.ok(final.top >= final.head && final.top <= 100);
    }
    return row.width;
  });
  const previous = get("before-anchor").output.map(o => [o.nav, o.final.top]);
  const variants = get("variants-frame").trials;
  assert.ok(variants.every(row => row.ok));
  const guards = variants.filter(row => row.mode !== "direct" && row.scroll === 0).map(row => row.mode);
  const { checked, scriptSha, baselineSha, exit } = get("two-sites");
  const store = { journey, widths, direct, slow, previous, guards, checked: live.checked,
    regression: { checked, scriptSha, baselineSha, exit } };

  const web = { ...get("web-final"), "products/creatoros.json": get("product-final") };
  for (const [file, row] of Object.entries(web)) {
    assert.equal(new URL(row.url).pathname, "/" + file.replace(/index\.html$/, ""));
    assert.equal(new URL(row.url).origin, "https://buy.aitongban.cloud");
    assert.equal(row.status, 200);
    assert.equal(row.redirected, false);
  }
  const source = get("https-origin").checks;
  const assets = source.map(origin => {
    const record = get("asset-" + basename(origin.url));
    const { url, size, sha256, elapsed, started, finished, head, range, get: status } = record;
    assert.deepEqual(origin, { url, size, sha256 });
    assert.equal(record.contentRange, "bytes 0-1/" + size);
    return { url, size, sha256, elapsed, started, finished, head, range, status };
  });
  const doc = get("latest");
  const key = createPublicKey(readFileSync(new URL("../../../frontend/branding/trust/creatoros-update-root-20260805.pub.pem", import.meta.url)));
  const targets = Object.keys(doc.desktop.platforms);
  assert.deepEqual(targets, ["windows-x86_64"]);
  const verified = verifyUpdate(doc.desktop.platforms[targets[0]], key, officialIdentity);
  for (const name of ["sha256", "size", "url"]) {
    assert.equal(verified[name], signed.platforms[targets[0]][name]);
  }
  assert.equal(verified.version, doc.version);
  const manifest = { version: doc.version, targets, responses: get("manifest"), legacy: get("legacy") };
  // 核对实际切换的文件。购买页样式以修正定位后的第二次上传为准。
  const buy = get("switched-buy"), entry = get("switched-entry"), update = get("switched-manifest");
  const deployed = { ...buy.files, ...entry.files };
  for (const [path, row] of Object.entries(web)) assert.equal(deployed["creatoros-buy/" + path], row.sha256);
  assert.deepEqual(update.files, { "creatoros/updates/latest.json": signed.offer.sha256 });
  const audit = name => {
    const { originalSiteDataUnchanged, backups, oldMac, entries, manifest, at } = get(name);
    return { originalSiteDataUnchanged, backups, oldMac, entries, manifest, at };
  };
  const deployment = { buy: buy.at, entry: entry.at, update: update.at,
    before: audit("check-before"), after: audit("check-after") };
  return { commit: release.commit, run: release.run, web, store, attachments, assets, manifest, deployment };
}
