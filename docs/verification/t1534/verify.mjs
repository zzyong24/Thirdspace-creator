// 离线复核 12 月 28 日的网页快照与候选变更。不会访问网站或改动飞书。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const s = JSON.parse(readFileSync(new URL("site.json", import.meta.url)));
const sha = data => createHash("sha256").update(data).digest("hex");
assert.equal(s.commit, "6802b5c5990de34ac11c59d938836c27e8f2c41b");
const source = path => execFileSync("git", ["show", s.commit + ":website/buy/" + path]);
const raw = source("products/creatoros.json");
const original = JSON.parse(raw);
const [config, latest, old, ...future] = s.public.checks;
assert.equal(config.url, "https://buy.aitongban.cloud/products/creatoros.json");
assert.equal(latest.url, "https://creatoros.aitongban.cloud/updates/latest.json");
assert.equal(old.url, original.downloads[0].href);
assert.equal(old.bytes, 845127298);
assert.equal(latest.sha256, "a8039031f596028d82c7039bf00374f9397d4a7d529378cefb12b07fe4105b31");
assert.ok([config, latest, old].every(r => r.status === 200));
assert.equal(sha(raw), config.sha256);
assert.equal(sha(raw), s.buy.oldHash);
assert.equal(sha(source("assets/screenshots.css")), s.optional.oldHash);
assert.ok(source("creatoros/index.html").includes(s.destinations.buyer));
assert.equal(original.downloads[1].href.split("?")[0], s.destinations.trial);

// 仅允许顶栏版本、副标题、两个平台的说明和按钮文案以及 Mac 下载地址变化。
const candidate = structuredClone(original);
assert.equal(s.buy.header,"OFFICIAL STORE · v1.3.0");
candidate.brand.documentNo = s.buy.header;
candidate.downloadSection.subtitle = s.buy.subtitle;
for (const [i, entry] of s.buy.downloads.entries()) {
  assert.match(entry.buttonLabel, /v1\.3\.0/);
  for (const key of ["copy", "buttonLabel"]) candidate.downloads[i][key] = entry[key];
}
candidate.downloads[0].href = s.buy.downloads[0].href;
assert.deepEqual(candidate.downloads, s.buy.downloads);
assert.equal(sha(JSON.stringify(candidate, null, 2) + "\n"), s.buy.nextHash);
assert.deepEqual(future.map(r => r.url), [
  candidate.downloads[0].href,
  ...["darwin-aarch64.app.tar.gz", "windows-x86_64-setup.exe"]
    .map(name => new URL("desktop/1.3.0/" + name, latest.url).href),
]);
assert.ok(future.every(r => r.method === "HEAD" && r.status === 404));
assert.equal(s.before.guide.buildText, "b9b016d77");
assert.equal(s.before.trial.date, s.before.guide.date);
assert.equal(s.before.guide.cards.length, 2);
assert.deepEqual(s.before.guide.cards.map(({name, mb}) => ({name, mb})), s.before.trial.cards);
for (const item of s.before.guide.cards) {
  assert.equal(Number((item.bytes / 1024 ** 2).toFixed(2)), item.mb);
  assert.match(item.sha256, /^[0-9a-f]{64}$/);
}
assert.deepEqual(s.base.filter(r => r.page !== 0).map(r => [r.width, r.page]), [[768,22],[1024,22]]);
assert.deepEqual(s.adjusted.map(r => r.width), [320,390,430,680,681,768,900,1024,1099,1100,1101,1440,3440]);
assert.ok(s.adjusted.every(r => r.page === 0));
for (const row of [...s.base, ...s.adjusted]) {
  assert.ok(row.headerClear && row.visibleAndHit && row.download === 0 && row.grid === 0);
  assert.ok(row.linkHeights.length === 2 && row.linkHeights.every(h => h >= 44));
}

const delivery = process.argv[2];
if (delivery) {
  const recorded = name => JSON.parse(readFileSync(join(delivery,"records",name+".json")));
  assert.deepEqual(recorded("public-final").checks,s.public.checks);
  const previews=recorded("feishu-preview");
  assert.equal(previews.checks.length,4);
  for(const page of ["buyer","trial"]) for(const {name} of s.before.guide.cards){
    const p=previews.checks.find(x=>x.page===page && x.name===name);
    assert.ok(p?.visible && p.enabled);
  }
  const file = name => readFileSync(join(delivery, "stage", name));
  assert.equal(sha(file("buy/products/creatoros.json")), s.buy.nextHash);
  assert.equal(sha(file("optional/buy/assets/screenshots.css")), s.optional.nextHash);
  const { installers } = JSON.parse(readFileSync(new URL("../t1532/release.json", import.meta.url)));
  for (const name of ["正式版", "体验版"]) {
    const body = file("feishu/" + name + ".md").toString();
    for (const x of Object.values(installers)) {
      for (const token of [x.name, x.sha256, x.size.toString(), "1.3.0", "安装并重启"]) {
        assert.ok(body.includes(token), name + "缺少 " + token);
      }
    }
    assert.match(body,/从 1\.2\.0 升级请手动安装一次/);
    assert.match(body,/完整更新包/);
    assert.match(body,/未做 Windows 代码签名/);
    assert.match(body,/6802b5c59/);
    assert.doesNotMatch(body, /CreatorOS_1\.2\.0_|当前版本为 v1\.2|未公证|仅下载差分/);
  }
}
console.log("两个飞书入口、购买页变更范围和 20 组预演记录一致。");

// 隔离目录中逐个替换一项，检查错件被拒绝，换回正确文件仍能通过。
const staging=JSON.parse(readFileSync(new URL("staging-check.json",import.meta.url)));
assert.equal(staging.commit,s.commit);
assert.ok(staging.cleaned);
assert.deepEqual(staging.cases.map(c=>c.name),[
  "完整交付","错发旧版 Mac 安装器","错发旧版 Windows 安装器","飞书受众文稿放反",
  "购买页仍为旧配置","过渡清单误换成双端清单","还原原件",
]);
assert.deepEqual(staging.cases.map(c=>c.exit),[0,1,1,1,1,1,0]);
for(const c of staging.cases)assert.equal(c.expected,c.exit===0?"accept":"reject");
if(delivery)assert.deepEqual(staging,JSON.parse(readFileSync(join(delivery,"records/staging-check.json"))));
console.log("五种交付错件逐一拦截，还原后通过。");
