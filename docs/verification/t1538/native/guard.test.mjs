// 只测入口拒绝。子进程没有工作区、runner 临时目录、安装材料或可用的 GitHub 执行身份。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const file = fileURLToPath(new URL("upgrade.mjs", import.meta.url));
const action = { GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: "workflow_dispatch" };
const thisRepo = { ...action, GITHUB_REPOSITORY: "zzyong24/Thirdspace-creator" };
for (const [name, env, reason] of [
  ["本地运行", {}, /仅允许 GitHub Actions/],
  ["自动触发", { ...action, GITHUB_EVENT_NAME: "push" }, /workflow_dispatch/],
  ["外部仓库", { ...action, GITHUB_REPOSITORY: "other/repo" }, /zzyong24\/Thirdspace-creator/],
  ["自托管机器", { ...thisRepo, CHECK_RUNNER: "self-hosted" }, /github-hosted/],
  ["发布标签", { ...thisRepo, CHECK_RUNNER: "github-hosted", GITHUB_REF: "refs\/tags\/v1" }, /refs.*heads/],
]) {
  test("入口拒绝" + name, () => {
    const result = spawnSync(process.execPath, [file, "--expect", "delta"], {
      encoding: "utf8", env, windowsHide: true, timeout: 10000,
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, reason);
    assert.equal(result.stdout, "");
  });
}
