// T-940 在独立 Tauri 签名验证之后只读检查暂存的原始更新制品。拒绝把不同版本或渠道的制品签为当前版本。
// SEMANTIC_BOUNDARY_ALLOW: 版本、包身份、架构、系统代码签名和原始字节相等检查。
import {spawnSync} from "node:child_process";
import {lstatSync, mkdtempSync, readdirSync, rmSync} from "node:fs";
import {basename, join, win32} from "node:path";
import {tmpdir} from "node:os";
import {digestTarball} from "./sign-sidecar.mjs";

// 只解出两个固定名称。重复文件不能互相覆盖，防止索引取到不同的归档。
export function verifyWindowsResources(checked, file, info, systemRoot) {
  const programFiles = process.env.ProgramW6432 || process.env.ProgramFiles || win32.join(systemRoot, "..", "Program Files");
  const tool = win32.join(programFiles, "7-Zip", "7z.exe");
  if (!win32.isAbsolute(tool)) throw Error("无法确定 7-Zip 的绝对位置");
  const root = mkdtempSync(join(tmpdir(),"creatoros-check-nsis-"));
  try {
    const names = ["sidecar.tar.gz", "sidecar.tar.gz.sig"];
    checked(tool, ["e","-tNSIS","-r","-y","-aou","-bd","-bso0","-bsp0","-o"+root,file,...names]);
    if (readdirSync(root).length !== names.length) throw Error("NSIS 中的离线资源缺失或重复");
    for (const name of names) {
      const packed = join(root, name);
      const original = info.sidecar + (name.endsWith(".sig") ? ".sig" : "");
      const entry = lstatSync(packed);
      if (!entry.isFile() || entry.size !== lstatSync(original).size || !digestTarball(packed).equals(digestTarball(original))) {
        throw Error("NSIS 内嵌资源与已签构建不匹配");
      }
    }
  } finally {
    rmSync(root,{recursive:true,force:true});
  }
}

export function verifyUpdateArtifact(snapshot, info, {platform = process.platform, run = spawnSync, teamId = process.env.APPLE_TEAM_ID} = {}) {
  const env = platform === "win32"
    ? {SystemRoot: process.env.SystemRoot || "C:\\Windows", CREATOROS_CHECK_FILE:snapshot}
    : {COPYFILE_DISABLE:"1", PATH:"/usr/bin:/bin"};
  function checked(command, args) {
    const result = run(command,args,{encoding:"utf8",env,windowsHide:true});
    if (result.error || result.status !== 0) throw Error("更新制品检查失败 " + basename(command));
    return result.stdout.trim();
  }
  if (info.target === "windows-x86_64" && platform === "win32") {
    // 读取 NSIS 的版本资源，绝不启动安装器。文件路径不进入脚本文本。
    const exe = win32.join(env.SystemRoot,"System32","WindowsPowerShell","v1.0","powershell.exe");
    const value = JSON.parse(checked(exe,["-NoProfile","-NonInteractive","-Command",
      "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); " +
      "[Diagnostics.FileVersionInfo]::GetVersionInfo($env:CREATOROS_CHECK_FILE) | Select-Object ProductName,ProductVersion | ConvertTo-Json -Compress"]));
    if (value.ProductName !== info.displayName || value.ProductVersion !== info.version) {
      throw Error("Windows 安装包名称或版本不匹配");
    }
    verifyWindowsResources(checked, snapshot, info, env.SystemRoot);
    return;
  }
  if (platform !== "darwin" || !["darwin-x86_64","darwin-aarch64"].includes(info.target)) {
    throw Error("请在目标操作系统上检查更新包");
  }
  if (!/^[A-Z0-9]{10}$/.test(teamId ?? "")) throw Error("缺少有效的 Apple 开发团队标识");
  const root = mkdtempSync(join(tmpdir(),"creatoros-check-update-"));
  const verifyApp = app => {
    if (!lstatSync(app).isDirectory()) throw Error("归档中的应用目录无效");
    checked("/usr/bin/codesign",["--verify","--deep","--strict",
      '-R=anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = "' + teamId + '"',app]);
  };
  try {
    checked("/usr/bin/tar",["-xzf",snapshot,"-C",root]);
    const names = readdirSync(root);
    if (names.length !== 1 || names[0].normalize("NFC") !== (info.displayName + ".app").normalize("NFC")) {
      throw Error("更新归档必须只含当前产品的应用");
    }
    const app = join(root,names[0]);
    verifyApp(app);
    checked("/usr/sbin/spctl",["--assess","--type","execute","--verbose=2",app]);
    const contents = join(app,"Contents");
    const read = key => checked("/usr/libexec/PlistBuddy",["-c","Print :" + key,join(contents,"Info.plist")]);
    if (read("CFBundleIdentifier") !== info.appIdentifier || read("CFBundleShortVersionString") !== info.version) {
      throw Error("macOS 更新包身份或版本不匹配");
    }
    const binary = read("CFBundleExecutable");
    if (!binary || binary !== basename(binary) || binary === "." || binary === "..") throw Error("无效的应用入口");
    checked("/usr/bin/lipo",[join(contents,"MacOS",binary),"-verify_arch",info.target === "darwin-aarch64" ? "arm64" : "x86_64"]);
    const bundled = join(contents,"Resources","sidecar.tar.gz");
    for (const ext of ["",".sig"]) {
      if (!lstatSync(bundled+ext).isFile()) throw Error("更新包缺少离线资源或签名");
      checked("/usr/bin/cmp",["-s",bundled+ext,info.sidecar+ext]);
    }
    // 必须在实际分发的压缩包上验证，不能用构建前已解压镜像的签名替代。
    checked("/usr/bin/tar",["-xzf",bundled,"-C",root,"./server.app"]);
    verifyApp(join(root,"server.app"));
  } finally {
    rmSync(root,{recursive:true,force:true});
  }
}
