// 仅在一次性原生 CI 用户进行。先验证真实回退，再用同一份下载结果明确重试。
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  constants, copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, rmSync, writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { elapsed, hash, read, waitFor } from "./runner.mjs";
import {
  boot, failCandidate, installPrior, removeWindows, runtime, session, verifyInstalled, verifyRelaunch, verifyRepair,
} from "./app.mjs";
const { app, args, base, childEnv, commit, data, exe, install, mac, next, prior,
  reportDir, state, target, userData, work } = session;

const write = (path, contents) => writeFileSync(path, contents, { mode: 0o600, flag: "wx" });
const record = (name, value) => write(join(reportDir, name + ".json"), JSON.stringify(value, null, 2) + "\n");
const ready = join(state, "ready.json");
const name = next.offer.sha256 + ".package";
const pkg = join(state, name);
const rolled = join(state, "rolled-back");
const confirmed = join(state, "confirmed");
const sentinel = join(userData, "t1538-preserve.bin");
const sample = randomBytes(96);
function preserved() {
  assert.ok(readFileSync(sentinel).equals(sample), "现有用户文件发生变化");
  return true;
}
function cleared() {
  assert.ok(!existsSync(ready) && !existsSync(pkg));
  assert.ok(!readdirSync(state).some(n => n.startsWith("incoming-") || n.endsWith(".package")));
  if (mac) assert.ok(!readdirSync(install).some(n => n.startsWith(".creatoros-upgrade-")));
  return true;
}

function download(cache) {
  const folder = join(work, "transport");
  execFileSync(process.execPath, [
    "docs/verification/t1538/transport/run.mjs",
    "--from", prior.folder, "--to", next.folder, "--base", base,
    "--work", folder, "--data", cache, "--expect", args.expect,
  ], { env: childEnv, stdio: "inherit", windowsHide: true, timeout: 5400000 });
  const report = JSON.parse(read(join(folder, "report.json")));
  assert.equal(report.source.commit, commit);
  assert.equal(report.source.clean, true);
  assert.equal(report.summary.target, target);
  assert.equal(report.summary.mode, args.expect);
  assert.equal(report.summary.from, prior.version);
  assert.equal(report.summary.to, next.version);
  assert.equal(report.old.sha256, prior.offer.sha256);
  assert.equal(report.next.sha256, next.offer.sha256);
  assert.equal(report.baseline.sha256, prior.sidecar);
  assert.equal(report.withBase.sha256, next.offer.sha256);
  assert.ok(report.withBase.reopened && report.withBase.sameVersion);
  record("transport", report);
  return report.summary;
}

function reuse(cache) {
  const stored = join(cache, "desktop-update-v1");
  assert.ok(!existsSync(ready) && !existsSync(pkg));
  // 仅链接生产下载器已验签的制品。回退后同一文件可供主动重试，无需再复制一份大包。
  linkSync(join(stored, name), pkg);
  copyFileSync(join(stored, "ready.json"), ready, constants.COPYFILE_EXCL);
  assert.equal(hash(pkg), next.offer.sha256);
  assert.ok(readFileSync(ready).equals(readFileSync(next.latest)));
}

async function apply(cache, rollback) {
  const expected = rollback ? prior : next;
  assert.equal(hash(exe), prior.main);
  assert.ok(!existsSync(confirmed));
  if (rollback) assert.ok(!existsSync(rolled));
  else assert.equal(read(rolled), next.version, "失败版本的自动重试拦截记录没有保留");
  reuse(cache);
  const dir = join(state, "apply-" + randomBytes(16).toString("hex"));
  mkdirSync(dir, { mode: 0o700 });
  const helper = mac ? exe : join(dir, "upgrade-host.exe");
  if (!mac) copyFileSync(exe, helper, constants.COPYFILE_EXCL);
  assert.equal(hash(helper), prior.main);
  const started = performance.now();
  const child = spawn(helper, ["--creatoros-apply-verified-update"], {
    cwd: dir, env: childEnv, stdio: ["pipe", "ignore", "ignore"], windowsHide: true,
  });
  let error;
  child.once("error", e => { error = e; });
  child.stdin.once("error", e => { error = e; });
  const finished = () => {
    if (error) throw error;
    assert.equal(child.signalCode, null);
    return child.exitCode !== null;
  };
  child.stdin.write(JSON.stringify({ executable: exe, hash: next.offer.sha256 }) + "\n");
  try {
    await waitFor(() => {
      assert.ok(!finished(), "旧版助手在交接前退出，退出码 " + child.exitCode);
      return read(join(dir, "listening")) === "1";
    }, 60000, "旧版助手未就绪");
  } catch (e) {
    child.stdin.destroy();
    throw e;
  }
  const listenMs = elapsed(started);
  const began = performance.now();
  child.stdin.end("!");
  let progress = false, interactive = false, confirmation = false, injected = null;
  await waitFor(() => {
    const done = finished();
    progress ||= existsSync(join(dir, "progress"));
    interactive ||= read(join(dir, "interactive")) === next.version;
    confirmation ||= read(confirmed) === next.version;
    if (rollback && progress && !injected && !done) {
      assert.ok(!interactive && !confirmation);
      injected = failCandidate(child.pid, dir);
    }
    return done;
  }, 45 * 60_000, "升级助手未结束", 25);
  const applyMs = elapsed(began);
  const outcome = {
    helperSha256: prior.main, listenMs, applyMs, progress, interactive, confirmation,
    exit: child.exitCode, injected, rolledBackVersion: read(rolled) || null,
  };
  console.log("T1538_HELPER", JSON.stringify(outcome));
  assert.equal(child.exitCode, rollback ? 42 : 0);
  if (rollback) {
    assert.ok(injected && !interactive && !confirmation);
    assert.equal(read(rolled), next.version);
  } else {
    assert.ok(interactive || confirmation, "没有观测到由真实应用写入的确认");
    assert.ok(!existsSync(rolled));
  }
  outcome.files = verifyInstalled(expected);
  if (rollback) assert.deepEqual(outcome.files, status.initial.files);
  outcome.cacheCleared = cleared();
  outcome.preserved = preserved();
  assert.ok(!existsSync(join(dir, "setup.exe")) && !existsSync(join(dir, "previous")));
  if (mac) assert.ok(!existsSync(dir));
  else if (existsSync(dir)) {
    assert.equal(read(join(dir, "finished")), "1");
    assert.ok(readdirSync(dir).every(f => ["finished", "upgrade-host.exe"].includes(f)));
  }
  Object.assign(outcome, await verifyRelaunch(expected));
  outcome.reopen = await boot(expected);
  assert.ok(!existsSync(dir), "下次启动未回收助手会话");
  outcome.sessionCleaned = true;
  preserved();
  return outcome;
}

const status = {
  commit, target, os: process.platform, arch: process.arch, node: process.version,
  runId: process.env.GITHUB_RUN_ID, attempt: process.env.GITHUB_RUN_ATTEMPT,
  runnerImage: process.env.ImageVersion,
  from: prior.version, to: next.version, fromPackage: prior.offer.sha256, toPackage: next.offer.sha256,
  nsis: mac ? undefined : { before: prior.nsis, after: next.nsis, previousHost: prior.host, expectedHost: next.host },
  initial: installPrior(),
};
if (!mac) status.initial.installedRuntime = runtime(prior, install);
mkdirSync(userData, { recursive: true });
mkdirSync(state, { recursive: true, mode: 0o700 });
// 关闭隔离用户的自动联网检查，防止公网清单干扰本轮正式包对比。绝不模拟应用的安装状态回执。
write(join(state, "disabled"), "off");
write(sentinel, sample);
status.initial.boot = await boot(prior);
status.initial.preserved = preserved();
cleared();
record("initial", status.initial);
if (!mac) record("nsis", status.nsis);
console.log("T1538_INITIAL", target, prior.version, status.initial.boot.pageMs);
const cache = mkdtempSync(join(dirname(data), "creatoros-t1538-cache-"));
try {
  status.transport = download(cache);
  status.rollback = await apply(cache, true);
  record("rollback", status.rollback);
  status.upgrade = await apply(cache, false);
  record("upgrade", status.upgrade);
} finally {
  rmSync(cache, { recursive: true, force: true, maxRetries: 3 });
}
if (!mac) {
  status.repairs = [];
  for (const scenario of ["missing", "stale"]) {
    const recovery = await verifyRepair(scenario);
    recovery.userDataPreserved = preserved();
    recovery.updateCacheCleared = cleared();
    status.repairs.push(recovery);
    record("repair-" + scenario, recovery);
  }
  await removeWindows();
  status.uninstall = {
    cleaned: true, hostRemoved: true, readOnlyHost: true, installFailureLogRemoved: true,
    processExited: true, userDataPreserved: preserved(),
  };
} else {
  assert.ok(existsSync(app));
}
status.finishedAt = new Date().toISOString();
record("native", status);
console.log("T1538_NATIVE", JSON.stringify({
  target, from: prior.version, to: next.version, commit,
  rollback: status.rollback.exit, upgrade: status.upgrade.exit,
  reopenedMs: status.upgrade.reopen.pageMs, preserved: status.upgrade.preserved,
}));
