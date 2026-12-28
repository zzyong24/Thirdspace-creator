// 只测入口拒绝。子进程没有工作区、runner 临时目录、安装材料或可用的 GitHub 执行身份。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkPair, checkNsis, checkNodePair, checkRepairPath, cleanPowerShellError, NODE_SHA } from "./runner.mjs";

const file = fileURLToPath(new URL("upgrade.mjs", import.meta.url));
const action = { GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: "workflow_dispatch" };
const thisRepo = { ...action, GITHUB_REPOSITORY: "zzyong24/Thirdspace-creator" };
for (const [name, env, reason] of [
  ["本地运行", {}, /仅允许 GitHub Actions/],
  ["自动触发", { ...action, GITHUB_EVENT_NAME: "push" }, /workflow_dispatch/],
  ["外部仓库", { ...action, GITHUB_REPOSITORY: "other/repo" }, /zzyong24\/Thirdspace-creator/],
  ["自托管机器", { ...thisRepo, CHECK_RUNNER: "self-hosted" }, /github-hosted/],
  ["声明与实际 runner 冲突", { ...thisRepo, CHECK_RUNNER: "github-hosted", RUNNER_ENVIRONMENT: "self-hosted" }, /github-hosted/],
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

test("整包和增量都固定验收同一正式版本，不误把对照版当作新版", () => {
  checkPair("full", "1.3.0", "1.3.2");
  checkPair("delta", "1.3.1", "1.3.2");
  for (const args of [
    ["full", "1.3.0", "1.3.1"], ["full", "1.3.1", "1.3.2"],
    ["delta", "1.3.0", "1.3.2"], ["delta", "1.3.1", "1.3.3"], ["?", "1.3.1", "1.3.2"],
  ]) assert.throws(() => checkPair(...args));
});

test("NSIS 清单需能识别主程序、归档及签名，防止空输出或改名宿主误通过", () => {
  const listing = ["CreatorOS.exe", "sidecar.tar.gz", "sidecar.tar.gz.sig"]
    .map(name => "Path = " + name + "\r\nSize = 1024\r\n").join("\r\n");
  const old = listing + "Path = creatoros-server.exe\r\n";
  assert.equal(checkNsis(old, true).outerHosts, 1);
  assert.equal(checkNsis(listing, false).outerHosts, 0);
  assert.throws(() => checkNsis("", false));
  assert.throws(() => checkNsis(listing, true));
  assert.throws(() => checkNsis(listing.replace("sidecar.tar.gz.sig", "other"), false));
  for (const name of ["CreatorOS-Server.EXE", "bin/creatoros-server-x86_64-pc-windows-msvc.exe", "cli\\node.exe"]) {
    assert.throws(() => checkNsis(listing + "Path = " + name + "\r\n", false));
  }
});

const host = { regular: true, standalone: true, canonical: true, id: "0:20", sha256: NODE_SHA };
const cli = { ...host, id: "0:40" };
test("宿主与 CLI 必须是两个独立、可验证的普通文件", () => {
  checkNodePair(host, cli);
  for (const bad of [{ regular: false }, { standalone: false }, { canonical: false }, { sha256: "0".repeat(64) }]) {
    assert.throws(() => checkNodePair({ ...host, ...bad }, cli));
    assert.throws(() => checkNodePair(host, { ...cli, ...bad }));
  }
  assert.throws(() => checkNodePair(host, host));
  assert.throws(() => checkNodePair({ ...host, sha256: "fake" }, { ...cli, sha256: "fake" }));
});

test("故障注入只允许当前临时工作目录下的新版宿主，拒绝旧版、别名及目录逃逸", () => {
  const temp = "D:\\a\\_temp";
  const work = temp + "\\creatoros-t1538-B27jg1";
  const install = work + "\\CreatorOS 验收";
  const path = install + "\\creatoros-server.exe";
  const input = { temp, work, install, path, actual: path, version: "1.3.2" };
  checkRepairPath(input);
  for (const bad of [
    { version: "1.3.0" }, { version: "1.3.1" }, { work: temp }, { temp: "C:\\Other" },
    { install: work + "\\CreatorOS 验收-old" }, { actual: "C:\\User\\creatoros-server.exe" },
    { path: install + "\\..\\creatoros-server.exe" }, { path: install + "\\CreatorOS.exe" },
  ]) assert.throws(() => checkRepairPath({ ...input, ...bad }));
});

test("PowerShell 失败仅输出固定分支、数字和布尔，丢弃命令、异常正文和敏感值", () => {
  const error = {
    status: 1, message: "secret-command", stderr: "credential password",
    stdout: "ignored\nT1538_PS " + JSON.stringify({
      stage: "parent_mismatch", kind: "RuntimeException", processes: 2, matching: 1,
      expectedParent: 456, actualParent: 333, pid: 555,
      digestMatches: false, interactive: true, exited: false, command: "secret-command", env: "api-token",
    }),
  };
  const safe = cleanPowerShellError(error);
  assert.deepEqual(safe, {
    status: 1, stage: "parent_mismatch", kind: "RuntimeException", processes: 2, matching: 1,
    expectedParent: 456, actualParent: 333, pid: 555, digestMatches: false, interactive: true, exited: false,
  });
  assert.deepEqual(cleanPowerShellError({ ...error, stdout: 'T1538_PS {"stage":"token","pid":"secret","kind":"secret"}' }),
    { status: 1, stage: "unclassified" });
  assert.deepEqual(cleanPowerShellError({ ...error, stdout: "T1538_PS {bad JSON", stderr: "ParserError secret" }),
    { status: 1, stage: "unclassified", kind: "ParserError" });
  for (const stage of [
    "match_path", "parent_lookup", "digest_mismatch", "already_confirmed", "already_exited",
    "stop_candidate", "stop_timeout", "host_count", "host_path",
  ]) {
    assert.deepEqual(cleanPowerShellError({
      status: 1, stdout: "T1538_PS " + JSON.stringify({ stage, progress: true, canonicalPath: "secret" }),
    }), { status: 1, stage, progress: true });
  }
});
