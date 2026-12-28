// 打包结束后运行。签名输入为最终的 .app 或 NSIS，交付目录只含该目标与签名回据。
// 合并无需任何私钥，不执行上传、覆盖现网站或发布。
import { createHash, createPublicKey } from "node:crypto";
import {
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import {
  buildUpdate,
  fingerprint,
  locateArtifact,
  mergeUpdates,
  officialIdentity,
  releaseIdentity,
  signIndex,
  verifyUpdate,
} from "./desktop-update.mjs";
import { buildIndex, verifyIndex } from "./desktop-update-blocks.mjs";

import { assertIdentityLock, compilePackagePlan } from "./package-flavor.mjs";

const frontend = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const config = JSON.parse(readFileSync(join(frontend, "src-tauri/tauri.conf.json"), "utf8"));
const pinnedRoot = releaseIdentity.releaseTrustRootSha256;
function assertRoot(root) {
  const digest = createHash("sha256")
    .update(root.export({ type: "spki", format: "der" }))
    .digest("hex");
  if (digest !== pinnedRoot) throw Error("更新根与发行身份不符");
}
function copyVerified(source, dest, expected) {
  const before = lstatSync(source);
  if (!before.isFile() || before.size !== expected.size) throw Error("更新制品尺寸不符");
  mkdirSync(dirname(dest), { recursive: true });
  copyFileSync(source, dest, constants.COPYFILE_EXCL);
  const actual = fingerprint(dest);
  if (expected.sha256 !== actual.sha256 || expected.size !== actual.size) throw Error("更新制品摘要不符");
}

function sidecarPath({ bundle, target, identity, displayName }) {
  if (identity.packageRef !== officialIdentity.packageRef) return;
  if (target === "windows-x86_64") return join(frontend, "src-tauri/sidecar.tar.gz");
  if (target === "darwin-aarch64") return join(bundle, "macos", displayName + ".app", "Contents/Resources/sidecar.tar.gz");
}

export function writePart({ folder, target, version, identity, root, key, out, sidecar }) {
  const signed = buildUpdate({ folder, target, version, identity, key });
  const data = verifyUpdate(signed, root, identity);
  const dest = join(out, data.relative);
  copyVerified(locateArtifact(folder, target), dest, data);
  if (sidecar) {
    let index;
    try {
      index = buildIndex(dest, sidecar, data);
    } catch {
      // 旧版压缩格式或 NSIS 未原样存放资源时仍可安全分发整个文件。
      console.warn(`[desktop-update] ${target} 未定位到可复用区段，保留完整包。`);
    }
    if (index) {
      signed.delta = signIndex(index, data.sha256, key);
      writeFileSync(dest + ".blocks", index, { flag: "wx" });
    }
  }
  writeFileSync(join(out, "entry-" + target + ".json"), JSON.stringify(signed) + "\n", { flag: "wx" });
}

export function assemble({ input, output, root, identity, targets, notes }) {
  const entries = readdirSync(input)
    .filter((n) => /^entry-[a-z0-9_-]+\.json$/.test(n))
    .sort()
    .map((name) => {
      const file = join(input, name);
      if (!lstatSync(file).isFile() || lstatSync(file).size > 32768) throw Error("发行回据无效");
      return JSON.parse(readFileSync(file, "utf8"));
    });
  const manifest = mergeUpdates(entries, { root, identity, notes });
  if (
    targets &&
    targets.toSorted().join(",") !== Object.keys(manifest.desktop.platforms).sort().join(",")
  ) {
    throw Error("平台集合不完整或含额外目标");
  }
  if (existsSync(output)) throw Error("请使用新的输出目录，已有更新物保持不变");
  mkdirSync(dirname(output), { recursive: true });
  const work = mkdtempSync(join(dirname(output), ".assemble-"));
  try {
    for (const entry of entries) {
      const data = verifyUpdate(entry, root, identity);
      const source = join(input, data.relative);
      const dest = join(work, data.relative);
      copyVerified(source, dest, data);
      if (data.delta) {
        copyVerified(source + ".blocks", dest + ".blocks", data.delta);
        verifyIndex(dest, dest + ".blocks", data);
      } else if (existsSync(source + ".blocks")) {
        throw Error("增量索引缺少签名回据");
      }
    }
    writeFileSync(join(work, "latest.json"), JSON.stringify(manifest, null, 2) + "\n");
    renameSync(work, output);
  } finally {
    if (existsSync(work)) rmSync(work, { recursive: true, force: true });
  }
}
function run(bin, args, options = {}) {
  const child = spawnSync(bin, args, {
    cwd: frontend,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    // 系统工具只校验和归档应用。仅下方独立的更新签名进程显式接收签名环境。
    env: { PATH: "/usr/bin:/bin" },
    ...options,
  });
  if (child.error || child.status !== 0) {
    const stage = bin === "/usr/bin/xcrun" ? args.slice(0, 2).join(" ") : bin;
    throw Error(`自动更新制品生成失败（${stage}），请核对当前平台的发行配置`);
  }
  return child.stdout?.trim();
}

export function packFinal({ bundle, folder, target, binaryName, displayName, identity, version }) {
  if (target.startsWith("darwin-")) {
    const dir = join(bundle, "macos");
    const app = displayName + ".app";
    const appDir = join(dir, app);
    if (!lstatSync(appDir).isDirectory()) throw Error("缺少最终应用目录");
    const plist = join(appDir, "Contents/Info.plist");
    const read = (name) => run("/usr/libexec/PlistBuddy", ["-c", "Print :" + name, plist]);
    if (
      read("CFBundleIdentifier") !== identity.appIdentifier ||
      read("CFBundleShortVersionString") !== version ||
      read("CFBundleExecutable") !== binaryName
    )
      throw Error("应用的真实标识或版本与清单不符");
    run("/usr/bin/codesign", ["--verify", "--deep", "--strict", appDir]);
    run("/usr/bin/lipo", [
      join(appDir, "Contents/MacOS", binaryName),
      "-verify_arch",
      target.endsWith("aarch64") ? "arm64" : "x86_64",
    ]);
    // 更新归档不包含 DMG，需将同一签名的公证票据附到应用内，确保解包后仍可校验。
    run("/usr/bin/xcrun", ["stapler", "staple", appDir]);
    run("/usr/bin/xcrun", ["stapler", "validate", appDir]);
    run("/usr/sbin/spctl", ["-a", "-t", "exec", appDir]);
    const file = join(folder, "final.app.tar.gz");
    const sidecar = sidecarPath({ bundle, target, identity, displayName });
    if (sidecar && lstatSync(sidecar, { throwIfNoEntry: false })?.isFile()) {
      try {
        run(process.execPath, [join(frontend, "scripts/desktop/desktop-update-mac.mjs"), dir, app, file]);
        return file;
      } catch {
        console.warn("[desktop-update] Mac 分块归档不可用，使用原始 tar 归档。");
      }
    }
    run("/usr/bin/tar", ["-czf", file, "-C", dir, "--", app], {
      env: { COPYFILE_DISABLE: "1", PATH: "/usr/bin:/bin" },
    });
    return file;
  }
  if (!target.startsWith("windows-")) throw Error("不支持的桌面目标");
  const dir = join(bundle, "nsis");
  const candidates = readdirSync(dir, { withFileTypes: true }).filter(
    (e) => e.isFile() && e.name.endsWith("-setup.exe"),
  );
  const arch = target.endsWith("aarch64") ? "arm64" : "x64";
  if (
    candidates.length !== 1 ||
    !candidates[0].name.endsWith("_" + version + "_" + arch + "-setup.exe")
  ) {
    throw Error("没有本次构建的唯一 NSIS 版本");
  }
  const file = join(folder, "final-setup.exe");
  copyFileSync(join(dir, candidates[0].name), file, constants.COPYFILE_EXCL);
  return file;
}

// 只供已经取到签名句柄的发行进程使用。没有钥匙仍可单独制作普通安装包。
export function emitDesktopPart({
  target,
  bundle,
  root,
  key,
  identity = officialIdentity,
  binaryName = config.mainBinaryName,
  displayName = config.productName,
  out: localOut = join(frontend, "src-tauri/target/auto-update"),
}) {
  assertRoot(root);
  if (!process.env.TAURI_SIGNING_PRIVATE_KEY || process.env.CREATOROS_LOCAL_PACKAGE === "1") {
    throw Error("自动更新仅接受具有正式签名材料的发行包");
  }
  if (/[\\/]/.test(displayName) || !/^[A-Za-z][A-Za-z0-9_-]{1,63}$/.test(binaryName))
    throw Error("程序名称不合法");
  const out = process.env.GITHUB_ACTIONS === "true" && process.env.CREATOROS_GENERATE_UPDATE_ONLY === "1"
    ? process.env.CREATOROS_CI_UPDATE_DIR
    : localOut;
  if (!out) throw Error("缺少本轮更新构建输出位置");
  if (existsSync(out)) throw Error("请使用空的更新构建输出位置，不能混用历史目标");
  mkdirSync(dirname(out), { recursive: true });
  const temp = mkdtempSync(join(dirname(out), ".update-"));
  try {
    const file = packFinal({
      bundle,
      folder: temp,
      target,
      identity,
      version: config.version,
      binaryName,
      displayName,
    });
    const env = { ...process.env };
    for (const name of Object.keys(env)) {
      if (name.startsWith("CREATOROS_")) delete env[name];
    }
    run(
      process.execPath,
      [join(frontend, "node_modules/@tauri-apps/cli/tauri.js"), "signer", "sign", file],
      { env, stdio: "ignore" },
    );
    const keyId = (encoded) =>
      Buffer.from(
        Buffer.from(encoded, "base64").toString("utf8").split(/\r?\n/)[1] || "",
        "base64",
      ).subarray(2, 10);
    const signingId = keyId(readFileSync(file + ".sig", "utf8").trim());
    if (signingId.length !== 8 || !signingId.equals(keyId(config.plugins.updater.pubkey))) {
      throw Error("更新签名与客户端内置的 Tauri 公钥不一致");
    }
    const part = join(temp, "part");
    const sidecar = sidecarPath({ bundle, target, identity, displayName });
    writePart({ folder: temp, target, identity, version: config.version, root, key, out: part, sidecar });
    renameSync(part, out);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [input, output, targets, channelManifest] = process.argv.slice(2);
  if (!input || !output || !targets) throw Error("需要输入目录、全新输出目录、目标列表和可选的渠道清单");
  const root = createPublicKey(
    readFileSync(join(frontend, "branding/trust/creatoros-update-root-20260805.pub.pem")),
  );
  assertRoot(root);
  let identity = officialIdentity;
  if (channelManifest) {
    // 独立地用已提交的清单与锁重建期望身份，不信任上传的制品自报的身份。
    const manifest = JSON.parse(readFileSync(channelManifest, "utf8"));
    assertIdentityLock(
      manifest,
      JSON.parse(readFileSync(join(dirname(channelManifest), "identity.lock.json"), "utf8")),
    );
    const plan = compilePackagePlan(manifest, { target: targets.split(",")[0] });
    identity = {
      packageRef: manifest.packageRef,
      appIdentifier: manifest.appIdentifier,
      channelRef: manifest.expectedChannelRef,
      manifestUrl: plan.latestUrl,
    };
  }
  assemble({
    input,
    output,
    root,
    identity,
    targets: targets.split(","),
    notes: process.env.CREATOROS_RELEASE_NOTES ?? "",
  });
}
