// 只为临时下载器编译生产源文件。独立小工程无需链接 Tauri 窗口或编译应用资源。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { officialIdentity, releaseIdentity } from "../../../../frontend/scripts/desktop/desktop-update.mjs";

const repo = fileURLToPath(new URL("../../../../", import.meta.url));
const source = join(repo, "frontend/src-tauri");
export const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const write = (name, bytes) => writeFileSync(name, bytes, { flag: "wx", mode: 0o600 });
const cargo = `[workspace]
[package]
name="creatoros-transport"
version="VERSION"
edition="2021"
publish=false

[dependencies]
base64="0.22"
ed25519-dalek="2"
fs2="0.4"
memchr="2"
minisign-verify="0.2.5"
ring="0.17"
reqwest={version="0.12",default-features=false,features=["blocking","json","rustls-tls"]}
semver="1"
serde={version="1",features=["derive"]}
serde_json="1"
sha2="0.10"
tempfile="3"
# 仅使用 tauri::Url。Tauri 直接再导出 url::Url。
tauri={package="url",version="2"}

[target.'cfg(windows)'.dependencies]
windows-sys={version="0.61",features=["Win32_Storage_FileSystem"]}
`;

export function build(work, key, fromVersion) {
  const path = join(work, "native");
  const dir = "src/desktop_update";
  const files = ["tauri.conf.json", "Cargo.lock", ...["manifest", "delta", "storage"].map(n => dir + "/" + n + ".rs")];
  const delta = join(source, dir, "delta");
  if (existsSync(delta)) {
    for (const f of readdirSync(delta, { recursive: true }).sort()) {
      if (f.endsWith(".rs")) files.push(dir + "/delta/" + f.replaceAll("\\", "/"));
    }
  }
  const git = (...args) => execFileSync("git", ["--no-optional-locks", ...args], { cwd: repo, encoding: "utf8" }).trim();
  const commit = git("rev-parse", "HEAD");
  const clean = !git("status", "--porcelain=v1", "--untracked-files=all", "--", ...files.map(p => "frontend/src-tauri/" + p));
  const hashes = {};
  for (const name of files) {
    const value = readFileSync(join(source, name));
    hashes[name] = sha(value);
    const dest = join(path, name);
    mkdirSync(dirname(dest), { recursive: true });
    write(dest, value);
  }
  const cfg = JSON.parse(readFileSync(join(path, "tauri.conf.json"), "utf8"));
  const driver = readFileSync(new URL("fetch.rs", import.meta.url));
  const harness = Object.fromEntries(["run.mjs", "build.mjs", "server.mjs", "fetch.rs"]
    .map(name => [name, sha(readFileSync(new URL(name, import.meta.url)))]));
  write(join(path, dir, "fetch.rs"), driver);
  const der = key.export({ type: "spki", format: "der" });
  assert.equal(sha(der), releaseIdentity.releaseTrustRootSha256);
  assert.match(fromVersion, /^\d+\.\d+\.\d+$/);
  write(join(path, "Cargo.toml"), cargo.replace("VERSION", fromVersion));
  write(join(path, "src/main.rs"), `#![allow(dead_code)]
const RELEASE_SIDECAR_ROOT:[u8;32]=[${[...der.subarray(-32)]}];
mod desktop_update { mod manifest; mod storage; mod delta; include!("desktop_update/fetch.rs"); }
fn main(){ desktop_update::run() }
`);
  const options = {
    cwd: path, stdio: ["ignore", "ignore", "inherit"], timeout: 900_000, windowsHide: true,
    env: {
      ...process.env, CARGO_TARGET_DIR: join(path, "target"), CARGO_INCREMENTAL: "0",
      CREATOROS_BUILTIN_PACKAGE_REF: officialIdentity.packageRef,
      CREATOROS_BUILTIN_EXPECTED_CHANNEL_REF: officialIdentity.channelRef,
      CREATOROS_BUILTIN_APP_IDENTIFIER: officialIdentity.appIdentifier,
      CREATOROS_BUILTIN_UPDATE_ENDPOINT: officialIdentity.manifestUrl,
    },
  };
  // 从原 lock 裁剪子图，拒绝新增或更换任何第三方依赖。
  const checksums = file => readFileSync(file, "utf8").match(/^checksum = "[0-9a-f]{64}"/gm) || [];
  const lock = join(path, "Cargo.lock");
  const original = new Set(checksums(lock));
  execFileSync("cargo", ["tree", "--depth", "0", "--quiet"], options);
  const selected = checksums(lock);
  assert.ok(selected.length && selected.every(sum => original.has(sum)), "下载模块依赖超出原锁文件");
  execFileSync("cargo", ["build", "--release", "--locked", "--quiet"], options);
  return {
    binary: join(path, "target/release/creatoros-transport" + (process.platform === "win32" ? ".exe" : "")),
    receipt: {
      commit, clean, files: hashes, harness, lockSubsetSha256: sha(readFileSync(lock)),
      compiledVersion: fromVersion, checkoutVersion: cfg.version, rootSha256: sha(der),
      rustc: execFileSync("rustc", ["--version"], { encoding: "utf8" }).trim(),
      node: process.version, os: process.platform, arch: process.arch,
    },
  };
}
