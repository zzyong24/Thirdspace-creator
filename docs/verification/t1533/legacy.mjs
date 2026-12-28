// Node 25。在项目根执行，仅代入 Tauri 版本接口和已保存的 GET 响应，不连接用户应用。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";

const releases = [
  ["buy", "e3151ce89b2dfa6be5d5743965d11b486982f9e3"],
  ["feishu", "b9b016d77b421e1a13cec4796baaeefde6fd2a9a"],
];
const esm = src => "data:text/javascript;base64," + Buffer.from(src).toString("base64");
const documents = process.argv.slice(2).map(p => JSON.parse(readFileSync(p)));
assert.deepEqual(documents.map(d => d.version), ["0.2.0", "1.3.0"]);
const origin = "https://creatoros.aitongban.cloud/";
for (const [channel, commit] of releases) {
  const show = p => execFileSync("git", ["show", commit + ":frontend/" + p], {encoding:"utf8"});
  const version = JSON.parse(show("src-tauri/tauri.conf.json")).version;
  assert.equal(version,"1.2.0");
  const code = p => stripTypeScriptTypes(show("src/lib/" + p + ".ts"));
  const brand = esm("const process = {env:{}};\n" + code("package-brand"));
  const tauri = esm("export async function getVersion(){return " + JSON.stringify(version) + "}");
  const updater = code("desktop-updater")
    .replace('"./package-brand"', JSON.stringify(brand))
    .replace('"@tauri-apps/api/app"', JSON.stringify(tauri));
  const probe = [
    "const window={__TAURI_INTERNALS__:{}};",
    "export const requests=[]; let reply;",
    "export function feed(d){reply=d;requests.length=0}",
    "async function fetch(url,options){requests.push({url,...options}); return {ok:true,json:async()=>reply}}",
    updater,
  ].join("\n");
  const app = await import(esm(probe));
  assert.equal(app.PACKAGE_DOWNLOAD_URL, origin);
  for (const doc of documents) {
    app.feed(doc);
    const result = await app.checkLatestVersion();
    assert.deepEqual(app.requests, [{url:origin+"updates/latest.json",method:"GET",cache:"no-store",redirect:"error"}]);
    assert.equal(result.kind, doc.version === "0.2.0" ? "uptodate" : "available");
    if (result.kind === "available") {
      assert.equal(result.info.downloadUrl, origin);
      assert.equal(result.info.latestVersion, doc.version);
      assert.equal(result.info.releaseNotes, doc.notes);
      assert.equal(result.info.updateAvailable, true);
    }
    console.log(JSON.stringify({channel,commit,version,offered:doc.version,result:result.kind,requests:app.requests.length,downloadPage:result.info?.downloadUrl??null}));
  }
}
