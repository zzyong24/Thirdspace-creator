// 对双端原始发行程序做真实安装、运行时归属核对和主页面重开测试。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import {
  createRunner, checkNodePair, checkRepairPath, elapsed, waitFor, hash, read,
} from "./runner.mjs";

export const session = await createRunner();
const {
  mac, args, temp, work, app, install, exe, base, userData, prior, next, run, ps, childEnv,
} = session;
const hostPath = join(install, "creatoros-server.exe");
const diagnostic = join(install, "creatoros-runtime-install-error.log");

function inspectNode(path) {
  const meta = lstatSync(path, { bigint: true });
  const regular = meta.isFile() && !meta.isSymbolicLink();
  const standalone = meta.nlink === 1n;
  const canonical = realpathSync.native(path) === path;
  return {
    regular, standalone, canonical, id: meta.dev + ":" + meta.ino,
    sha256: regular && standalone && canonical ? hash(path) : null,
  };
}

const signature = (release, dmg) => {
  run("/usr/bin/codesign", ["--verify", "--deep", "--strict", app]);
  if (dmg) {
    assert.ok(mac && (release === prior || release === next));
    assert.match(dmg.sha256, /^[0-9a-f]{64}$/);
    const image = realpathSync.native(dmg.file);
    assert.ok(image.startsWith(temp + sep) && image.endsWith(".dmg") && hash(image) === dmg.sha256);
    run("/usr/bin/codesign", ["--verify", "--strict", image]);
    run("/usr/bin/xcrun", ["stapler", "validate", image]);
    run("/usr/sbin/spctl", ["-a", "-t", "open", "--context", "context:primary-signature", image]);
  } else {
    run("/usr/bin/xcrun", ["stapler", "validate", app]);
  }
  run("/usr/sbin/spctl", ["--assess", "--type", "execute", app]);
};
export function verifyInstalled(release, dmg) {
  const version = mac
    ? run("/usr/bin/plutil", ["-extract", "CFBundleShortVersionString", "raw", join(app, "Contents/Info.plist")])
    : ps("$qa.stage='version'; (Get-Item -LiteralPath $env:CHECK_EXE).VersionInfo.ProductVersion");
  assert.equal(version, release.version);
  assert.equal(hash(exe), release.main);
  assert.equal(hash(base), release.sidecar);
  if (mac) signature(release, dmg || (args.dmg && release === prior
    ? { file: args.dmg, sha256: args["dmg-sha256"] } : null));
  const root = mac ? join(app, "Contents/Resources") : install;
  const files = mac ? ["sidecar.tar.gz.sig"] :
    ["sidecar.tar.gz.sig", "creatoros-server.exe", "uninstall.exe", "WebView2Loader.dll", "THIRD_PARTY_NOTICES.md"];
  const hashes = {};
  for (const name of files) {
    const file = join(root, name);
    if (!existsSync(file) && ["THIRD_PARTY_NOTICES.md", "WebView2Loader.dll"].includes(name)) continue;
    hashes[name] = hash(file);
  }
  if (!mac) assert.equal(hashes["creatoros-server.exe"], release.host, "安装后的宿主与原始发行 Node 不一致");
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

export function runtime(release, root = userData, fromArchive = false) {
  const id = release.version + "-" + release.sidecar.slice(0, 12);
  const folder = join(root, "runtime-images");
  const pointer = mac ? null : read(join(folder, "runtime-current.txt"));
  const isImage = !mac && pointer === id;
  if (fromArchive) {
    assert.ok(!mac && release === next && root === userData && !pointer, "无缓存首启必须走归档解压路径");
  } else if (!mac && !isImage) {
    assert.ok(release === prior && root === userData, "新版运行环境指针和安装包不一致");
  }
  const sidecar = isImage ? join(folder, id, "sidecar") : join(root, "runtime", release.version, "sidecar");
  assert.equal(read(join(sidecar, ".tarball-stamp")), "sha256:" + release.sidecar);
  assert.ok(lstatSync(join(sidecar, "frontend/server.js")).isFile());
  const result = { id, layout: isImage ? "runtime-images" : "runtime" };
  if (!mac && release === next) {
    const host = inspectNode(hostPath);
    const cli = inspectNode(join(sidecar, "cli/node.exe"));
    checkNodePair(host, cli);
    result.windowsNode = {
      hostSha256: host.sha256, cliSha256: cli.sha256, independentFiles: true,
      cliRoot: root === userData ? "appData" : "install",
    };
  }
  return result;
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
const find = "$qa.stage='process_list'; $all=@(Get-Process -Name CreatorOS -ErrorAction SilentlyContinue); " +
  "$qa.processes=$all.Count; $p=@($all | Where-Object { $_.Path -eq $env:CHECK_EXE }); $qa.matching=$p.Count; ";
const one = "$qa.stage='match_path'; if ($p.Count -ne 1) {throw 'expected one matching process'}; " +
  "$p=$p[0]; $qa.pid=$p.Id; $qa.stage='match_pid'; ";
const select = find + one;

function runningHost(pid) {
  assert.ok(!mac && Number.isSafeInteger(pid) && pid > 0);
  const observed = Number(ps(select +
    "if ($p.Id -ne " + pid + ") {throw 'expected launched app pid'}; " +
    "$qa.stage='host_lookup'; $children=@(Get-CimInstance Win32_Process -Filter \"ParentProcessId=" + pid + " AND Name='creatoros-server.exe'\"); " +
    "$qa.hostCount=$children.Count; $qa.stage='host_count'; " +
    "if ($children.Count -ne 1) {throw 'expected one direct creatoros-server.exe child'}; " +
    "$qa.stage='host_path'; " +
    "if ($children[0].ExecutablePath -ne $env:CHECK_HOST) {throw 'server outside install directory'}; " +
    "$children[0].ProcessId", { CHECK_HOST: hostPath }));
  assert.ok(Number.isSafeInteger(observed) && observed > 0 && observed !== pid, "没有观测到独立宿主进程");
  return { parentPid: pid, pid: observed, image: "creatoros-server.exe", installPathMatched: true };
}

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
    const readMarkers = "$qa.stage='check_markers'; " +
      "$qa.progress=Test-Path -LiteralPath $env:CHECK_PROGRESS; " +
      "$qa.interactive=Test-Path -LiteralPath $env:CHECK_MARKER; " +
      "$qa.confirmed=Test-Path -LiteralPath $env:CHECK_CONFIRMED; ";
    ps("$qa.expectedParent=" + parent + "; " + readMarkers + select +
      "$qa.exited=$p.HasExited; $qa.stage='parent_lookup'; " +
      "$child=Get-CimInstance -ClassName Win32_Process -Filter ('ProcessId='+$p.Id); " +
      "$qa.actualParent=$child.ParentProcessId; $qa.exited=$p.HasExited; " +
      "if ($qa.exited) {$qa.stage='already_exited'; throw 'exited'}; " +
      "if ($qa.actualParent -ne $qa.expectedParent) {$qa.stage='parent_mismatch'; throw 'wrong parent'}; " +
      "$qa.stage='candidate_digest'; " +
      // 隔离的 Windows PowerShell 可能不加载 Get-FileHash。直接对已定位的文件做流式校验。
      "$sha=[System.Security.Cryptography.SHA256]::Create(); try { " +
      "$stream=[System.IO.File]::OpenRead($env:CHECK_EXE); try { " +
      "$qa.digestMatches=([BitConverter]::ToString($sha.ComputeHash($stream))).Replace('-','') -eq $env:CHECK_HASH; " +
      "} finally { $stream.Dispose() } } finally { $sha.Dispose() }; " +
      "if (-not $qa.digestMatches) {$qa.stage='digest_mismatch'; throw 'wrong image'}; " + readMarkers +
      "$qa.exited=$p.HasExited; " +
      "if ($qa.interactive -or $qa.confirmed) {$qa.stage='already_confirmed'; throw 'confirmed'}; " +
      "if ($qa.exited) {$qa.stage='already_exited'; throw 'exited'}; " +
      "$qa.stage='stop_candidate'; $p.Kill(); " +
      "if (-not $p.WaitForExit(30000)) {$qa.stage='stop_timeout'; throw 'still alive'}",
      { CHECK_HASH: next.main, CHECK_MARKER: marker, CHECK_PROGRESS: join(dir, "progress"),
        CHECK_CONFIRMED: join(dirname(dir), "confirmed") });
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
      "$qa.stage='close_window'; if (-not $p.CloseMainWindow()) {throw 'close'}; " +
      "$qa.stage='close_timeout'; if (-not $p.WaitForExit(120000)) {throw 'timeout'}");
  }
}

// 助手启动的进程没有标准错误输出。另开一次并取主窗口信号，不能仅凭进程存在推断已可操作。
export async function verifyRelaunch(release) {
  const pid = await waitFor(() => mac ? macPid() : Number(ps(find + "if ($p.Count -eq 0) {return}; " + one +
    "if ($p.MainWindowHandle -ne 0 -and $p.Responding) {$p.Id}")), 180000, "没有看到助手重启应用", 500);
  await pause(3000);
  assert.equal(hash(exe), release.main);
  const server = !mac && release === next ? runningHost(pid) : undefined;
  await closeOwn(pid);
  return { aliveAfterHelper: true, server };
}

export async function boot(release, fromArchive = false) {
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
  const active = runtime(release, userData, fromArchive);
  const server = mac ? undefined : runningHost(p.pid);
  await pause(2500);
  await closeOwn(p.pid);
  await waitFor(() => p.exitCode !== null || p.signalCode !== null, 15000, "关闭后进程未退出");
  assert.ok(p.exitCode === 0 || (mac && p.signalCode === "SIGTERM"));
  return { version: release.version, pageMs, runtime: active, server, closed: true };
}

const stopped = () => ps(
  "$qa.stage='check_stopped'; $matchesHere=@(Get-Process -Name CreatorOS,creatoros-server -ErrorAction SilentlyContinue | " +
  "Where-Object { $_.Path -eq $env:CHECK_EXE -or $_.Path -eq $env:CHECK_HOST }); $matchesHere.Count",
  { CHECK_HOST: hostPath }) === "0";

// 入口已确认一次性 runner、全新用户目录与独立安装。暂存本轮两个可再生缓存，不碰用户文件。
async function bootWithoutCache() {
  const held = [];
  assert.ok(!existsSync(join(userData, "runtime", next.version)), "兼容路径已有解压结果");
  try {
    for (const root of [userData, install]) {
      const dir = join(root, "runtime-images");
      const saved = join(root, ".t1538-held-images");
      const meta = lstatSync(dir, { throwIfNoEntry: false });
      if (!meta && root === install) continue;
      assert.ok(meta?.isDirectory() && !meta.isSymbolicLink() && realpathSync.native(dir) === dir);
      assert.ok(!lstatSync(saved, { throwIfNoEntry: false }));
      renameSync(dir, saved);
      held.push({ dir, saved });
    }
    return await boot(next, true);
  } finally {
    for (const { dir, saved } of held.reverse()) {
      assert.ok(!lstatSync(dir, { throwIfNoEntry: false }), "首启期间缓存目录被重建，不覆盖");
      renameSync(saved, dir);
    }
  }
}

export async function verifyRepair(scenario) {
  assert.ok(!mac && ["missing", "stale"].includes(scenario));
  await waitFor(stopped, 120000, "本轮程序未完全退出，不允许模拟故障", 500);
  assert.equal(hash(exe), next.main, "当前安装必须已经升级到正式版");
  // 先核对实际运行目录和文件归属，故障只注入本轮临时安装。
  runtime(next);
  checkRepairPath({ temp, work, install, path: hostPath, actual: realpathSync.native(hostPath), version: next.version });
  if (scenario === "missing") {
    // 独占只读打开本轮归档，实测安装期无法读取时的失败记录。释放句柄后归档字节不变。
    assert.equal(realpathSync.native(base), base);
    assert.ok(!existsSync(diagnostic));
    ps("$qa.stage='lock_archive'; $file=[IO.File]::Open($env:CHECK_ARCHIVE,'Open','Read','None'); " +
      "try { $qa.stage='blocked_install'; " +
      "$proc=[Diagnostics.Process]::Start($env:CHECK_EXE,'--creatoros-install-runtime'); " +
      "if (-not $proc.WaitForExit(30000) -or $proc.ExitCode -ne 41) {throw 'expected install failure'} " +
      "} finally { $file.Dispose() }", { CHECK_ARCHIVE: base });
    assert.equal(hash(base), next.sidecar);
    assert.ok(lstatSync(diagnostic).isFile());
    const message = read(diagnostic);
    assert.ok(message.includes("打开 sidecar.tar.gz 失败") && message.includes("raw_os_error=Some(32)"),
      "需验证实际的文件共享冲突");
  }
  unlinkSync(hostPath);
  if (scenario === "stale") {
    writeFileSync(hostPath, "T1538 stale host fixture", { flag: "wx" });
    assert.notEqual(hash(hostPath), next.host);
  } else {
    assert.ok(!lstatSync(hostPath, { throwIfNoEntry: false }));
  }
  const reopened = scenario === "missing" ? await bootWithoutCache() : await boot(next);
  assert.equal(hash(hostPath), next.host, "重新启动未能修复根目录宿主");
  assert.ok(lstatSync(diagnostic).isFile());
  return { scenario, reopened, recoveredSha256: next.host, installFailureLogPresent: true,
    sharingViolation: scenario === "missing" ? 32 : undefined };
}

export async function removeWindows() {
  assert.ok(!mac && hash(exe) === next.main);
  await waitFor(stopped, 120000, "卸载前本轮进程未结束", 500);
  runtime(next);
  checkRepairPath({ temp, work, install, path: hostPath, actual: realpathSync.native(hostPath), version: next.version });
  chmodSync(hostPath, 0o444);
  assert.equal(lstatSync(hostPath).mode & 0o222, 0);
  ps("$qa.stage='uninstall'; $u=Start-Process -FilePath $env:CHECK_REMOVE -ArgumentList '/S' -Wait -PassThru; " +
    "if ($u.ExitCode -ne 0) {throw 'uninstall'}", { CHECK_REMOVE: join(install, "uninstall.exe") });
  await waitFor(() => !lstatSync(install, { throwIfNoEntry: false }), 120000, "本轮安装目录仍有残留");
  assert.ok(!lstatSync(hostPath, { throwIfNoEntry: false }) && stopped(), "主动卸载后仍有宿主残留");
}
