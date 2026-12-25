// 生成独立的最小程序和真实 NSIS 或签名 .app。只在传入目录下新建专用子目录。
import { generateKeyPairSync } from "node:crypto";
import { fileURLToPath } from "node:url";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve, join } from "node:path";
import { spawnSync } from "node:child_process";
import {
  buildUpdate,
  mergeUpdates,
  officialIdentity,
} from "../../../frontend/scripts/desktop/desktop-update.mjs";

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const win = process.platform === "win32";
if (!["darwin", "win32"].includes(process.platform) || !process.argv[2])
  throw Error("需要 Mac 或 Windows 以及测试目录");
const target = (win ? "windows-" : "darwin-") + (process.arch === "arm64" ? "aarch64" : "x86_64");
const job = mkdtempSync(join(resolve(process.argv[2]), "cos-1499-"));
const installer = join(job, "bundle");
const version = "1.3.1";
const keys = join(job, "keys");
mkdirSync(installer);
mkdirSync(keys, { mode: 0o700 });

function exec(program, args, opts = {}) {
  const { status, error, stderr } = spawnSync(program, args, {
    cwd: job,
    encoding: "utf8",
    timeout: 120_000,
    stdio: ["ignore", "pipe", "pipe"],
    ...opts,
  });
  if (status !== 0 || error) {
    if (program !== process.execPath) console.error(stderr?.slice(0, 450) ?? error?.code);
    throw Error("测试制品准备失败 " + program);
  }
}
function compile(binary, number) {
  exec(
    "rustc",
    [
      "--edition",
      "2021",
      resolve(repo, "docs/verification/t1499/installer-fixture.rs"),
      "-C",
      "debuginfo=0",
      "-o",
      binary,
    ],
    {
      env: { ...process.env, COS_TRIAL_VERSION: number },
    },
  );
}
function signer(args) {
  const env = { ...process.env, TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "" };
  delete env.TAURI_SIGNING_PRIVATE_KEY;
  delete env.TAURI_SIGNING_PRIVATE_KEY_PATH;
  exec(
    process.execPath,
    [resolve(repo, "frontend/node_modules/@tauri-apps/cli/tauri.js"), "signer", ...args],
    { env, stdio: "ignore" },
  );
}
try {
  compile(join(job, "old" + (win ? ".exe" : "")), "1.2.0");
  let packageFile;
  if (win) {
    compile(join(job, "next.exe"), version);
    packageFile = join(installer, "CreatorOS_1.3.1_x64-setup.exe");
    // 测试包完全不写注册表，不创建快捷方式。必须是受控的 /D 与 /UPDATE。
    writeFileSync(
      join(job, "install.nsi"),
      [
        "Unicode true",
        "RequestExecutionLevel user",
        "SilentInstall silent",
        "AutoCloseWindow true",
        '!include "FileFunc.nsh"',
        'Name "CreatorOS isolated test"',
        'OutFile "bundle\\CreatorOS_1.3.1_x64-setup.exe"',
        "Section",
        "  ${GetParameters} $R0",
        "  ClearErrors",
        '  ${GetOptions} $R0 "/UPDATE" $R1',
        "  IfErrors invalid",
        '  IfFileExists "$INSTDIR\\test-only-install" 0 invalid',
        '  SetOutPath "$INSTDIR"',
        '  File /oname=CreatorOS.exe "next.exe"',
        "  SetErrorLevel 0",
        "  Quit",
        "invalid:",
        "  SetErrorLevel 44",
        "  Quit",
        "SectionEnd",
      ].join("\r\n"),
    );
    exec(process.env.MAKENSIS || "makensis.exe", ["/V2", "install.nsi"]);
  } else {
    const app = join(job, "CreatorOS.app");
    mkdirSync(join(app, "Contents/MacOS"), { recursive: true });
    compile(join(app, "Contents/MacOS/CreatorOS"), version);
    writeFileSync(
      join(app, "Contents/Info.plist"),
      '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>local.creatoros.smoke</string><key>CFBundleExecutable</key><string>CreatorOS</string><key>CFBundlePackageType</key><string>APPL</string><key>CFBundleShortVersionString</key><string>1.3.1</string></dict></plist>',
    );
    exec("/usr/bin/codesign", ["--force", "--sign", "-", "--timestamp=none", app]);
    packageFile = join(installer, "CreatorOS.app.tar.gz");
    exec("/usr/bin/tar", ["-czf", packageFile, "CreatorOS.app"], {
      env: { ...process.env, COPYFILE_DISABLE: "1" },
    });
  }
  const keyFile = join(keys, "test-only.key");
  signer(["generate", "--ci", "-w", keyFile]);
  signer(["sign", "-f", keyFile, packageFile]);
  const { publicKey: root, privateKey: key } = generateKeyPairSync("ed25519");
  const entry = buildUpdate({ target, version, folder: installer, identity: officialIdentity, key });
  const latest = mergeUpdates([entry], { root, identity: officialIdentity });
  writeFileSync(
    join(job, "fixture.json"),
    JSON.stringify({
      target,
      root: root.export({ format: "der", type: "spki" }).subarray(-32).toString("base64"),
      updaterKey: readFileSync(keyFile + ".pub", "utf8").trim(),
      latest,
    }) + "\n",
  );
  console.log(job);
} finally {
  rmSync(keys, { recursive: true, force: true });
}
