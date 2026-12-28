import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { officialIdentity } from "../../../frontend/scripts/desktop/desktop-update.mjs";

// 可从仓库根目录指定已冻结的提交，在后续版本上复核本次交付。
const commit = process.argv[2];
if (commit) assert.match(commit, /^[0-9a-f]{40}$/);
const read = (file) => commit
  ? execFileSync("git", ["show", commit + ":frontend/" + file], { encoding: "utf8" })
  : readFileSync(new URL("../../../frontend/" + file, import.meta.url), "utf8");
const pkg = JSON.parse(read("package.json"));
const app = JSON.parse(read("src-tauri/tauri.conf.json"));
assert.equal(pkg.name, "creatoros-frontend");
assert.equal(app.identifier, officialIdentity.appIdentifier);
assert.equal(app.productName, "CreatorOS");
assert.equal(app.bundle.createUpdaterArtifacts, true);
assert.ok(app.plugins.updater.pubkey);
const version = "1.3.0";
for (const origin of [app, pkg]) assert.equal(origin.version, version);
for (const [path, section] of [["Cargo.toml", "[package]"], ["Cargo.lock", "[[package]]"]]) {
  const sections = read("src-tauri/" + path).split(/(?=^\[)/m)
    .filter(s => s.trimStart().startsWith(section) && /^name = "creatoros-desktop"$/m.test(s));
  assert.equal(sections.length, 1, path);
  assert.equal(sections[0].match(/^version = "([^"]+)"$/m)?.[1], version, path);
}
console.log(app.identifier, version, "四处版本及官方更新配置一致");
