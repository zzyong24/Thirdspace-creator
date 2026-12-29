// 只回读双端现场。--record 从已采集的原生观测生成可见文案，不能代替 native.mjs。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, createPublicKey } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { officialIdentity, releaseIdentity, verifyUpdate } from "../../../frontend/scripts/desktop/desktop-update.mjs";

const url = file => new URL(file, import.meta.url);
const read = file => readFileSync(url(file));
const json = file => JSON.parse(read(file));
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const signed = read("../t1539/latest.json");
assert.equal(sha(signed), "c22c2e004c94a9f1118b32c2f8b2bb6f0a57e99da596dcbe62671cb839ce3fe9");
const key = createPublicKey(read("../../../frontend/branding/trust/creatoros-update-root-20260805.pub.pem"));
assert.equal(sha(key.export({ type: "spki", format: "der" })), releaseIdentity.releaseTrustRootSha256);
const manifest = JSON.parse(signed);
const windows = verifyUpdate(manifest.desktop.platforms["windows-x86_64"], key, officialIdentity);
assert.equal(manifest.desktop.platforms["darwin-aarch64"], undefined);
assert.equal(windows.version, "1.3.2");

const captures = [];
const labels = {
  offer: "发现新版", details: "展开说明", ready: "校验完成", busy: "正在工作",
  unsaved: "未保存编辑", later: "延后提醒", reopen: "重开后读回",
};
function check(platform, rows) {
  const mac = platform === "macos";
  assert.equal(rows.length, 4);
  for (const [index, row] of rows.entries()) {
    const { view, reminder, observedMs } = row;
    const small = index >= 2;
    const reopen = index % 2 === 1;
    const [width, height] = small ? [800, 600] : [1440, 900];
    assert.equal(row.platform, platform);
    assert.equal(row.arch, mac ? "aarch64" : "x86_64");
    assert.match(row.runtime, /^\d+(?:\.\d+){2,}$/);
    assert.equal(row.version, windows.version);
    assert.equal(row.phase, mac ? "manual" : "ready");
    assert.equal(row.bytes, mac ? 0 : windows.size);
    assert.equal(view.failure, undefined);
    assert.equal(view.visible, "visible");
    assert.equal(view.mode, reopen ? "reopen" : "first");
    assert.deepEqual([view.width, view.height], [width, height]);
    assert.equal(view.phases.at(-1), row.phase);
    assert.equal(reminder.version, row.version);
    const remaining = reminder.untilMs - observedMs;
    assert(remaining > 0 && remaining <= 6 * 3600_000);
    if (reopen) {
      assert.deepEqual(reminder, rows[index - 1].reminder);
      assert(observedMs > rows[index - 1].observedMs);
    }
    const actions = ["interactive", small && !reopen ? "check" : "automatic"];
    if (!mac && small && !reopen) actions.push("download");
    if (!reopen) actions.push("later");
    assert.deepEqual(row.actions, actions);
    const ids = reopen ? ["reopen"] : ["offer", "details"];
    if (!reopen && !mac) {
      assert(view.phases.includes("downloading"));
      if (small) ids.push("ready", "busy", "unsaved");
    }
    if (!reopen) ids.push("later");
    assert.deepEqual(view.checkpoints.map(point => point.id), ids);
    for (const { id, card, settings, bounds } of view.checkpoints) {
      assert(settings.includes(row.version));
      if (id === "reopen" || id === "later") {
        assert.equal(card, null);
        assert(settings.includes(mac ? "前往下载页" : "安装并重启"));
      } else {
        const [x, y, w, h] = bounds;
        assert(x >= 0 && y >= 0 && w > 0 && h > 0 && x + w <= width && y + h <= height);
        assert(card.includes(row.version) && card.includes("稍后提醒"));
        if (id === "offer") {
          assert(card.includes(mac ? "前往下载页" : small ? "立即更新" : "正在后台下载"));
          assert(!card.includes("安装并重启") && !card.includes(manifest.notes.split("\n")[0]));
        }
        if (id === "details") assert(card.includes(manifest.notes));
        if (id === "ready") assert(card.includes("安装并重启"));
        if (id === "busy") assert(card.includes("请先完成当前操作再安装"));
        if (id === "unsaved") assert(card.includes("还有未保存的编辑"));
      }
      captures.push({
        checkpoint: [mac ? "Mac" : "Windows", width, labels[id]].join(" "),
        check_ids: [["ready", "busy", "unsaved"].includes(id) ? "protection" : id],
        text: card ?? settings,
        viewport: { width, height },
      });
    }
  }
}

check("macos", json("mac.json"));
check("windows", json("windows.json"));
const file = "visible-copy.json";
const record = process.argv[2] === "--record";
if (!record) assert.equal(process.argv[2], "--reuse");
const commit = record ? execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim()
  : json(file).commit_sha;
assert.match(commit, /^[a-f0-9]{40}$/);
const artifact = { schema: "frontend-visible-copy/v1", task_id: "T-1542", commit_sha: commit, captures };
if (record) writeFileSync(url(file), JSON.stringify(artifact, null, 2) + "\n", { flag: "wx" });
assert.deepEqual(json(file), artifact);
console.log("双端更新提醒回读通过，8 次原生窗口启动，" + captures.length + " 处可见文案。");
