// 只面向 GitHub 托管的一次性原生 runner。任何安装和启动前都要通过该入口。
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, createPublicKey } from "node:crypto";
import { once } from "node:events";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { setTimeout as pause } from "node:timers/promises";
import {
  fingerprint, officialIdentity, releaseIdentity, verifyUpdate,
} from "../../../../frontend/scripts/desktop/desktop-update.mjs";

const env = process.env;
export const mac = process.platform === "darwin";
export const target = mac ? "darwin-aarch64" : "windows-x86_64";
assert.equal(env.GITHUB_ACTIONS, "true", "仅允许 GitHub Actions");
assert.equal(env.GITHUB_EVENT_NAME, "workflow_dispatch");
assert.equal(env.GITHUB_REPOSITORY, "zzyong24/Thirdspace-creator");
assert.equal(env.CHECK_RUNNER, "github-hosted");
assert.match(env.GITHUB_REF, /^refs\/heads\//);
assert.match(env.GITHUB_SHA, /^[0-9a-f]{40}$/);
assert.match(env.GITHUB_RUN_ID, /^[0-9]+$/);
assert.ok(mac ? process.arch === "arm64" : process.platform === "win32" && process.arch === "x64");
assert.equal(env.RUNNER_OS, mac ? "macOS" : "Windows");
assert.equal(env.RUNNER_ARCH, mac ? "ARM64" : "X64");
assert.ok(env.RUNNER_TEMP && env.GITHUB_WORKSPACE);
assert.ok(!env.CREATOROS_UPDATE_TRIAL);
assert.equal(realpathSync(process.cwd()), realpathSync(env.GITHUB_WORKSPACE));

export const { values: args } = parseArgs({ options: {
  expect: { type: "string" }, dmg: { type: "string" }, "dmg-sha256": { type: "string" },
} });
assert.ok(["full", "delta"].includes(args.expect), "请显式选择 --expect full 或 --expect delta");
if (args.dmg || args["dmg-sha256"]) {
  assert.ok(mac && args.dmg);
  assert.match(args["dmg-sha256"], /^[0-9a-f]{64}$/);
}
export const childEnv = Object.fromEntries(Object.entries(env).filter(([key]) =>
  key === "RUNNER_TRACKING_ID" ||
  !/^(ACTIONS_|GITHUB_|RUNNER_|INPUT_|CREATOROS_)|TOKEN|PASSWORD|SECRET|PRIVATE_KEY|CREDENTIAL|AUTH/i.test(key)));
export function run(tool, argv, options = {}) {
  return execFileSync(tool, argv, {
    stdio: ["ignore", "pipe", "ignore"], windowsHide: true, encoding: "utf8",
    timeout: 1_800_000, env: childEnv, ...options,
  }).trim();
}
export const commit = run("git", ["rev-parse", "HEAD"]);
assert.equal(commit, env.GITHUB_SHA, "实际签出提交必须与本次手动运行一致");
assert.equal(run("git", ["status", "--porcelain", "--untracked-files=all", "--",
  "docs/verification/t1538", "frontend/scripts/desktop", "frontend/src-tauri/src/desktop_update",
  "frontend/src-tauri/Cargo.lock", "frontend/src-tauri/tauri.conf.json", "frontend/branding/trust"]), "");

export const elapsed = start => Math.round(performance.now() - start);
export async function waitFor(probe, ms, reason, interval = 100) {
  const start = performance.now();
  for (;;) {
    const found = probe();
    if (found) return found;
    assert.ok(elapsed(start) < ms, reason);
    await pause(interval);
  }
}
export const read = path => {
  try { return readFileSync(path, "utf8").trim(); }
  catch (error) { if (error.code !== "ENOENT") throw error; return ""; }
};
export const hash = path => fingerprint(path).sha256;
const root = createPublicKey(readFileSync("frontend/branding/trust/creatoros-update-root-20260805.pub.pem"));
assert.equal(createHash("sha256").update(root.export({ type: "spki", format: "der" })).digest("hex"),
  releaseIdentity.releaseTrustRootSha256);
const temp = realpathSync(env.RUNNER_TEMP);
const source = join(temp, "accept-input");
export const reportDir = join(temp, "t1538-report");
const local = mac ? join(homedir(), "Library/Application Support") : env.LOCALAPPDATA;
export const data = join(local, officialIdentity.appIdentifier);
export const userData = mac ? data : join(env.APPDATA, officialIdentity.appIdentifier);
export const state = join(data, "desktop-update-v1");
for (const path of [data, userData, reportDir]) {
  assert.ok(!lstatSync(path, { throwIfNoEntry: false }), "只允许全新用户目录和验收目录");
}
export const work = mkdtempSync(join(temp, "creatoros-t1538-"));
export const install = join(work, "CreatorOS 验收");
export const app = join(install, "CreatorOS.app");
export const exe = mac ? join(app, "Contents/MacOS/CreatorOS") : join(install, "CreatorOS.exe");
export const base = mac ? join(app, "Contents/Resources/sidecar.tar.gz") : join(install, "sidecar.tar.gz");
export const ps = (code, additional = {}) => run("powershell.exe",
  ["-NoProfile", "-NonInteractive", "-Command", "$ErrorActionPreference='Stop'; " + code],
  { env: { ...childEnv, CHECK_EXE: exe, ...additional } });
mkdirSync(reportDir);

function release(name) {
  const folder = join(source, name);
  const latest = join(folder, "latest.json");
  const stat = lstatSync(latest);
  assert.ok(stat.isFile() && stat.size <= 65536);
  const doc = JSON.parse(readFileSync(latest));
  const offer = verifyUpdate(doc.desktop.platforms[target], root, officialIdentity);
  assert.equal(offer.version, doc.version);
  assert.equal(offer.target, target);
  const file = join(folder, offer.relative);
  assert.ok(lstatSync(file).isFile());
  assert.deepEqual(fingerprint(file), { size: offer.size, sha256: offer.sha256 });
  return { folder, latest, file, offer, version: offer.version };
}
export const prior = release("from"), next = release("to");
assert.notEqual(prior.offer.sha256, next.offer.sha256);
if (args.expect === "full") {
  assert.equal(prior.version, "1.3.0");
  assert.equal(next.version, "1.3.1");
} else {
  assert.equal(prior.version, "1.3.1");
  assert.ok(next.offer.delta, "必须有签名索引");
}
const seven = join(env.ProgramFiles || "C:\\Program Files", "7-Zip/7z.exe");
// 仅流式读取官方制品中指定文件，避免解压出第二份运行环境。
async function component(release, name) {
  const tool = mac ? "/usr/bin/tar" : existsSync(seven) ? seven : "7z";
  const path = name === "main" ? (mac ? "MacOS/CreatorOS" : "CreatorOS.exe")
    : (mac ? "Resources/sidecar.tar.gz" : "sidecar.tar.gz");
  const argv = mac ? ["-xOzf", release.file, "CreatorOS.app/Contents/" + path]
    : ["x", "-so", release.file, path];
  const proc = spawn(tool, argv, {
    stdio: ["ignore", "pipe", "ignore"], env: childEnv, timeout: 600000, windowsHide: true,
  });
  const digest = createHash("sha256");
  let size = 0;
  const [[code]] = await Promise.all([once(proc, "close"), (async () => {
    for await (const chunk of proc.stdout) {
      digest.update(chunk);
      size += chunk.length;
    }
  })()]);
  assert.ok(code === 0 && size > 0, "无法核对官方制品内的应用文件");
  return digest.digest("hex");
}
prior.main = await component(prior, "main");
next.main = await component(next, "main");
assert.notEqual(next.main, prior.main);
next.sidecar = await component(next, "sidecar");
