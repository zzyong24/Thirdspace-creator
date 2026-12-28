// 对双端原始发行程序做真实安装、运行时归属核对和主页面重开测试。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, realpathSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import {
  mac, args, work, app, install, exe, base, userData, prior, next,
  elapsed, waitFor, hash, read, run, ps, childEnv,
} from "./runner.mjs";

const signature = () => {
  run("/usr/bin/codesign", ["--verify", "--deep", "--strict", app]);
  run("/usr/bin/xcrun", ["stapler", "validate", app]);
  run("/usr/sbin/spctl", ["--assess", "--type", "execute", app]);
};
export function verifyInstalled(release) {
  const version = mac
    ? run("/usr/bin/plutil", ["-extract", "CFBundleShortVersionString", "raw", join(app, "Contents/Info.plist")])
    : ps("(Get-Item -LiteralPath $env:CHECK_EXE).VersionInfo.ProductVersion");
  assert.equal(version, release.version);
  assert.equal(hash(exe), release.main);
  assert.equal(hash(base), release.sidecar);
  if (mac) signature();
  const root = mac ? join(app, "Contents/Resources") : install;
  const files = mac ? ["sidecar.tar.gz.sig"] :
    ["sidecar.tar.gz.sig", "creatoros-server.exe", "uninstall.exe", "WebView2Loader.dll", "THIRD_PARTY_NOTICES.md"];
  const hashes = {};
  for (const name of files) {
    const file = join(root, name);
    if (!existsSync(file) && ["THIRD_PARTY_NOTICES.md", "WebView2Loader.dll"].includes(name)) continue;
    hashes[name] = hash(file);
  }
  return { version, main: release.main, sidecar: release.sidecar, files: hashes, gatekeeper: mac ? true : null };
}

export function installPrior() {
  assert.ok(!existsSync(install));
  const start = performance.now();
  if (!mac) {
    run(prior.file, ["/S", "/D=" + install], { windowsVerbatimArguments: true });
  } else {
    mkdirSync(install);
    if (args.dmg) {
      const dmg = realpathSync(args.dmg);
      assert.ok(dmg.startsWith(realpathSync(process.env.RUNNER_TEMP) + sep));
      assert.equal(hash(dmg), args["dmg-sha256"]);
      const volume = join(work, "volume");
      mkdirSync(volume);
      run("/usr/bin/hdiutil", ["attach", "-quiet", "-nobrowse", "-readonly", "-noautoopen", "-mountpoint", volume, dmg]);
      try { run("/usr/bin/ditto", [join(volume, "CreatorOS.app"), app]); }
      finally { run("/usr/bin/hdiutil", ["detach", "-quiet", volume]); }
    } else {
      run("/usr/bin/tar", ["-xzf", prior.file, "-C", install]);
    }
  }
  const installMs = elapsed(start);
  assert.ok(lstatSync(base).isFile() && lstatSync(exe).isFile());
  prior.sidecar = hash(base); // 随后的 transport 会独立绑定到旧版官方包。
  return {
    installMs, method: mac ? (args.dmg ? "dmg" : "signed-app.tar.gz") : "signed-nsis",
    dmgSha256: args["dmg-sha256"] ?? null, files: verifyInstalled(prior),
  };
}

export function runtime(release, root = userData) {
  const id = release.version + "-" + release.sidecar.slice(0, 12);
  const folder = join(root, "runtime-images");
  const pointer = mac ? null : read(join(folder, "runtime-current.txt"));
  const isImage = !mac && pointer === id;
  if (!mac && !isImage) {
    assert.ok(release === prior && root === userData, "新版运行环境指针和安装包不一致");
  }
  const sidecar = isImage ? join(folder, id, "sidecar") : join(root, "runtime", release.version, "sidecar");
  assert.equal(read(join(sidecar, ".tarball-stamp")), "sha256:" + release.sidecar);
  assert.ok(lstatSync(join(sidecar, "frontend/server.js")).isFile());
  return { id, layout: isImage ? "runtime-images" : "runtime" };
}

function macPid(parent) {
  let found;
  try {
    found = run("/usr/bin/pgrep", [...(parent ? ["-P", String(parent)] : []), "-x", "CreatorOS"]);
  } catch (e) {
    if (e.status === 1) return null;
    throw e;
  }
  const ours = found.split(/\s+/).filter(n => /^\d+$/.test(n)
    && run("/bin/ps", ["-ww", "-p", n, "-o", "comm="]) === exe);
  assert.equal(ours.length, 1, "只允许操作本轮目录中唯一的 CreatorOS 进程");
  return Number(ours[0]);
}
const find = "$p=@(Get-Process -Name CreatorOS -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $env:CHECK_EXE }); ";
const one = "if ($p.Count -ne 1) {throw 'expected one matching process'}; $p=$p[0]; ";
const select = find + one;

// 必须同时满足本轮 helper 的直接子进程、已安装路径、目标程序摘要和未确认启动。
export function failCandidate(parent, dir) {
  assert.ok(Number.isSafeInteger(parent) && parent > 0);
  const marker = join(dir, "interactive");
  if (mac) {
    const pid = macPid(parent);
    assert.ok(pid && pid !== parent);
    assert.equal(hash(exe), next.main);
    assert.ok(!existsSync(marker));
    assert.equal(macPid(parent), pid);
    process.kill(pid, "SIGKILL");
  } else {
    ps(select +
      "$child=Get-CimInstance Win32_Process -Filter ('ProcessId='+$p.Id); " +
      "if ($child.ParentProcessId -ne " + parent + ") {throw 'wrong parent'}; " +
      "if ((Get-FileHash -LiteralPath $env:CHECK_EXE -Algorithm SHA256).Hash -ne $env:CHECK_HASH) {throw 'wrong image'}; " +
      "if ((Test-Path -LiteralPath $env:CHECK_MARKER) -or $p.HasExited) {throw 'too late'}; " +
      "$p.Kill(); if (-not $p.WaitForExit(30000)) {throw 'still alive'}",
      { CHECK_HASH: next.main, CHECK_MARKER: marker });
  }
  return { parentAndPathChecked: true, main: next.main, beforeConfirmation: true };
}

async function closeOwn(pid) {
  assert.ok(Number.isSafeInteger(pid) && pid > 0);
  if (mac) {
    assert.equal(macPid(), pid);
    process.kill(pid, "SIGTERM");
    await waitFor(() => {
      try { process.kill(pid, 0); } catch (e) { if (e.code === "ESRCH") return true; throw e; }
    }, 135000, "本轮应用没有退出");
    await pause(3600);
  } else {
    ps(select + "if ($p.Id -ne " + pid + ") {throw 'wrong pid'}; " +
      "if (-not $p.CloseMainWindow()) {throw 'close'}; if (-not $p.WaitForExit(120000)) {throw 'timeout'}");
  }
}

// 助手启动的进程没有标准错误输出。另开一次并取主窗口信号，不能仅凭进程存在推断已可操作。
export async function verifyRelaunch(release) {
  const pid = await waitFor(() => mac ? macPid() : Number(ps(find + "if ($p.Count -eq 0) {return}; " + one +
    "if ($p.MainWindowHandle -ne 0 -and $p.Responding) {$p.Id}")), 180000, "没有看到助手重启应用", 500);
  await pause(3000);
  assert.equal(hash(exe), release.main);
  await closeOwn(pid);
  return { aliveAfterHelper: true };
}

export async function boot(release) {
  assert.equal(hash(exe), release.main);
  const start = performance.now();
  const p = spawn(exe, [], { env: childEnv, cwd: dirname(exe), stdio: ["ignore", "ignore", "pipe"] });
  let pageMs, tail = "", error;
  p.once("error", e => { error = e; });
  p.stderr.setEncoding("utf8").on("data", s => {
    tail = (tail + s).slice(-8192);
    if (pageMs === undefined && /\[CreatorOS\] MAIN_PAGE_LOAD_FINISHED http:\/\/127\.0\.0\.1:\d+/.test(tail)) {
      pageMs = elapsed(start);
    }
  });
  await waitFor(() => {
    if (error) throw error;
    assert.ok(p.exitCode === null && p.signalCode === null, "主窗口就绪前程序已退出");
    return pageMs !== undefined;
  }, 600000, "没有收到实际主窗口加载回执");
  const active = runtime(release);
  await pause(2500);
  await closeOwn(p.pid);
  await waitFor(() => p.exitCode !== null || p.signalCode !== null, 15000, "关闭后进程未退出");
  assert.ok(p.exitCode === 0 || (mac && p.signalCode === "SIGTERM"));
  return { version: release.version, pageMs, runtime: active, closed: true };
}

export async function removeWindows() {
  assert.ok(!mac && hash(exe) === next.main);
  ps("$u=Start-Process -FilePath $env:CHECK_REMOVE -ArgumentList '/S' -Wait -PassThru; " +
    "if ($u.ExitCode -ne 0) {throw 'uninstall'}", { CHECK_REMOVE: join(install, "uninstall.exe") });
  await waitFor(() => !existsSync(install), 120000, "本轮安装目录仍有残留");
}
