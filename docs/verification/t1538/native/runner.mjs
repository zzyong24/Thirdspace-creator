// 只面向 GitHub 托管的一次性原生 runner。任何安装和启动前都要通过该入口。
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, createPublicKey } from "node:crypto";
import { once } from "node:events";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, win32 } from "node:path";
import { parseArgs } from "node:util";
import { setTimeout as pause } from "node:timers/promises";
import {
  fingerprint, officialIdentity, releaseIdentity, verifyUpdate,
} from "../../../../frontend/scripts/desktop/desktop-update.mjs";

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

// 失败只输出此白名单中的状态。不要转抛 execFileSync 的原始错误，其中可能包含命令、路径和子进程输出。
const stages = new Set([
  "invoke", "process_list", "match_path", "match_pid", "parent_lookup", "parent_mismatch",
  "candidate_digest", "digest_mismatch", "check_markers", "already_confirmed", "already_exited",
  "stop_candidate", "stop_timeout", "close_window", "close_timeout", "host_lookup",
  "host_count", "host_path", "check_stopped", "uninstall", "version", "lock_archive", "blocked_install",
]);
const errorKinds = [
  "RuntimeException", "CimException", "ItemNotFoundException", "CommandNotFoundException",
  "UnauthorizedAccessException", "MethodInvocationException", "IOException", "Win32Exception",
  "InvalidOperationException", "ActionPreferenceStopException", "ParameterBindingException",
  "ParserError", "UnexpectedToken", "ETIMEDOUT", "ENOENT",
];
export function cleanPowerShellError(error) {
  const line = String(error.stdout ?? "").split(/\r?\n/).find(v => v.startsWith("T1538_PS "));
  let row;
  try { row = JSON.parse(line?.slice(9)); } catch { /* 语法或进程级故障可能没有回据 */ }
  const result = {
    status: Number.isInteger(error.status) ? error.status : null,
    stage: stages.has(row?.stage) ? row.stage : "unclassified",
  };
  const kind = errorKinds.find(k => row?.kind === k || error.code === k || String(error.stderr ?? "").includes(k));
  if (kind) result.kind = kind;
  for (const k of ["processes", "matching", "pid", "expectedParent", "actualParent", "hostCount"]) {
    if (Number.isSafeInteger(row?.[k]) && row[k] >= 0 && row[k] <= 0xffffffff) result[k] = row[k];
  }
  for (const k of ["digestMatches", "interactive", "exited", "progress", "confirmed"]) {
    if (typeof row?.[k] === "boolean") result[k] = row[k];
  }
  return result;
}

function checkedPowerShell(run, childEnv, exe, code, additional) {
  const script = "$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; " +
    "$qa=@{stage='invoke'}; try { " + code + " } catch { " +
    "$qa.kind=$_.Exception.GetType().Name; " +
    "[Console]::Out.WriteLine('T1538_PS ' + ($qa | ConvertTo-Json -Compress)); exit 1 }";
  const start = performance.now();
  try {
    return run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script],
      { stdio: ["ignore", "pipe", "pipe"], env: { ...childEnv, CHECK_EXE: exe, ...additional } });
  } catch (error) {
    const receipt = { ...cleanPowerShellError(error), elapsedMs: elapsed(start) };
    throw Error("T1538_POWERSHELL " + JSON.stringify(receipt));
  }
}

// 旧版归属取自 T-1535 的原生记录。Node 摘要来自正式 Windows triple，不信任待测副本自报的摘要。
const original = {
  "windows-x86_64": {
    package: "920bd340895d2302009b2ba77853845654a63925a4e5038bdd0d9d2e02c2c900",
    main: "b0f4cb06aece3728f66c4ea6a5f348ec087d79c5d39d7f80e7f167c3fa541697",
  },
  "darwin-aarch64": {
    package: "dfd63b88ea344c8c40245cc3b1e3eaaa9aed6552c838a95318c1554975405a2b",
    main: "1f45dfdbf85bff61731f74349db7ba583754c10b37ac2721c9f9aaab54583b71",
  },
};
export const NODE_SHA = "98843732431bad6c2c165908bb7dde6fe2a221ddbc491a955d548a2e6ab9ebff";
export function checkPair(expect, from, to) {
  assert.ok(expect === "full" || expect === "delta", "未知的升级路径");
  assert.equal(from, expect === "full" ? "1.3.0" : "1.3.1", "升级路径与原始版本不符");
  assert.equal(to, "1.3.2", "两条路径必须使用相同的 1.3.2 正式版");
}

export function checkNsis(listing, previous) {
  const names = listing.split(/\r?\n/).filter(line => line.startsWith("Path = "))
    .map(line => win32.basename(line.slice(7).trim()).toLowerCase());
  for (const name of ["creatoros.exe", "sidecar.tar.gz", "sidecar.tar.gz.sig"]) {
    assert.equal(names.filter(n => n === name).length, 1, "NSIS 清单缺少或重复 " + name);
  }
  const hosts = names.filter(n => /^(?:creatoros-server(?:-.*)?|node)\.exe$/.test(n));
  assert.deepEqual(hosts, previous ? ["creatoros-server.exe"] : [],
    previous ? "旧版 NSIS 缺少原始宿主" : "新版 NSIS 仍含重复宿主或独立 Node");
  return { listedFiles: names.length, outerHosts: hosts.length };
}

export function checkNodePair(host, cli) {
  for (const [name, file] of [["creatoros-server.exe", host], ["cli/node.exe", cli]]) {
    assert.ok(file.regular && file.standalone && file.canonical, name + " 必须是无链接的独立普通文件");
    assert.equal(file.sha256, NODE_SHA, name + " 与正式 Node 摘要不一致");
  }
  assert.notEqual(host.id, cli.id, "禁止把宿主硬链接到运行库 CLI");
}

export function checkRepairPath({ temp, work, install, path, actual, version }) {
  assert.equal(version, "1.3.2", "禁止修改旧安装");
  assert.ok(win32.isAbsolute(temp) && win32.dirname(work) === temp);
  assert.match(win32.basename(work), /^creatoros-t1538-[a-zA-Z0-9]{6}$/);
  assert.equal(install, win32.join(work, "CreatorOS 验收"), "仅允许本轮临时安装目录");
  assert.equal(path, win32.join(install, "creatoros-server.exe"), "仅允许模拟根宿主缺失");
  assert.equal(actual, path, "禁止经由链接或重解析点操作宿主");
}

export async function createRunner() {
  const env = process.env;
  const mac = process.platform === "darwin";
  const target = mac ? "darwin-aarch64" : "windows-x86_64";
  assert.equal(env.GITHUB_ACTIONS, "true", "仅允许 GitHub Actions");
  assert.equal(env.GITHUB_EVENT_NAME, "workflow_dispatch");
  assert.equal(env.GITHUB_REPOSITORY, "zzyong24/Thirdspace-creator");
  assert.equal(env.CHECK_RUNNER, "github-hosted");
  if (env.RUNNER_ENVIRONMENT) assert.equal(env.RUNNER_ENVIRONMENT, "github-hosted");
  assert.match(env.GITHUB_REF, /^refs\/heads\//);
  assert.match(env.GITHUB_SHA, /^[0-9a-f]{40}$/);
  assert.match(env.GITHUB_RUN_ID, /^[0-9]+$/);
  assert.ok(mac ? process.arch === "arm64" : process.platform === "win32" && process.arch === "x64");
  assert.equal(env.RUNNER_OS, mac ? "macOS" : "Windows");
  assert.equal(env.RUNNER_ARCH, mac ? "ARM64" : "X64");
  assert.ok(env.RUNNER_TEMP && env.GITHUB_WORKSPACE);
  assert.ok(!env.CREATOROS_UPDATE_TRIAL);
  assert.equal(realpathSync(process.cwd()), realpathSync(env.GITHUB_WORKSPACE));

  const { values: args } = parseArgs({ options: {
    expect: { type: "string" }, dmg: { type: "string" }, "dmg-sha256": { type: "string" },
  } });
  assert.ok(["full", "delta"].includes(args.expect), "请显式选择 --expect full 或 --expect delta");
  if (args.dmg || args["dmg-sha256"]) {
    assert.ok(mac && args.dmg);
    assert.match(args["dmg-sha256"], /^[0-9a-f]{64}$/);
  }
  const childEnv = Object.fromEntries(Object.entries(env).filter(([key]) =>
    key === "RUNNER_TRACKING_ID" ||
    !/^(ACTIONS_|GITHUB_|RUNNER_|INPUT_|CREATOROS_)|TOKEN|PASSWORD|SECRET|PRIVATE_KEY|CREDENTIAL|AUTH/i.test(key)));
  function run(tool, argv, options = {}) {
    return execFileSync(tool, argv, {
      stdio: ["ignore", "pipe", "ignore"], windowsHide: true, encoding: "utf8",
      timeout: 1_800_000, env: childEnv, ...options,
    }).trim();
  }
  const commit = run("git", ["rev-parse", "HEAD"]);
  assert.equal(commit, env.GITHUB_SHA, "实际签出提交必须与本次手动运行一致");
  assert.equal(run("git", ["status", "--porcelain", "--untracked-files=all", "--",
    "docs/verification/t1538", "frontend/scripts/desktop", "frontend/src-tauri/src/desktop_update",
    "frontend/src-tauri/Cargo.lock", "frontend/src-tauri/tauri.conf.json", "frontend/branding/trust"]), "");

  const root = createPublicKey(readFileSync("frontend/branding/trust/creatoros-update-root-20260805.pub.pem"));
  assert.equal(createHash("sha256").update(root.export({ type: "spki", format: "der" })).digest("hex"),
    releaseIdentity.releaseTrustRootSha256);
  const temp = realpathSync(env.RUNNER_TEMP);
  const source = join(temp, "accept-input");
  assert.ok(lstatSync(source).isDirectory() && realpathSync(source) === source, "不接受链接输入目录");
  const reportDir = join(temp, "t1538-report");
  const local = mac ? join(homedir(), "Library/Application Support") : env.LOCALAPPDATA;
  const data = join(local, officialIdentity.appIdentifier);
  const userData = mac ? data : join(env.APPDATA, officialIdentity.appIdentifier);
  const state = join(data, "desktop-update-v1");
  for (const path of [data, userData, reportDir]) {
    assert.ok(!lstatSync(path, { throwIfNoEntry: false }), "只允许全新用户目录和验收目录");
  }
  const work = mkdtempSync(join(temp, "creatoros-t1538-"));
  const install = join(work, "CreatorOS 验收");
  const app = join(install, "CreatorOS.app");
  const exe = mac ? join(app, "Contents/MacOS/CreatorOS") : join(install, "CreatorOS.exe");
  const base = mac ? join(app, "Contents/Resources/sidecar.tar.gz") : join(install, "sidecar.tar.gz");
  const ps = (code, additional = {}) => checkedPowerShell(run, childEnv, exe, code, additional);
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
  const prior = release("from"), next = release("to");
  assert.notEqual(prior.offer.sha256, next.offer.sha256);
  checkPair(args.expect, prior.version, next.version);
  assert.ok(next.offer.delta, "正式版必须提供签名增量索引");
  if (args.expect === "full") {
    assert.equal(prior.offer.sha256, original[target].package, "必须使用真实 1.3.0 发布制品");
  }
  const seven = join(env.ProgramFiles || "C:\\Program Files", "7-Zip/7z.exe");
  // 仅流式读取官方制品中指定文件，避免解压出第二份运行环境。
  async function component(release, name) {
    const tool = mac ? "/usr/bin/tar" : existsSync(seven) ? seven : "7z";
    const path = name === "main" ? (mac ? "MacOS/CreatorOS" : "CreatorOS.exe")
      : name === "host" ? "creatoros-server.exe" : (mac ? "Resources/sidecar.tar.gz" : "sidecar.tar.gz");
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
  if (args.expect === "full") {
    assert.equal(prior.main, original[target].main, "旧版程序不是 1.3.0 原始入口");
  }
  if (!mac) {
    for (const release of [prior, next]) {
      const listing = run(existsSync(seven) ? seven : "7z", ["l", "-slt", "-ba", "-sccUTF-8", release.file]);
      release.nsis = checkNsis(listing, release === prior);
    }
    prior.host = await component(prior, "host");
    if (args.expect === "delta") assert.equal(prior.host, NODE_SHA, "1.3.1 官方 Node 摘要不符");
    next.host = NODE_SHA;
  }
  return { app, args, base, childEnv, commit, data, exe, install, mac, next, prior,
    ps, reportDir, run, state, target, temp, userData, work };
}
