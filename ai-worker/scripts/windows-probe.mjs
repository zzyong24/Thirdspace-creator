import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

const probeName = "codex-direct-check.exe";
const source = fileURLToPath(new URL("./windows-probe.cs", import.meta.url));

// 只发布本轮编译器正常退出并生成的文件。空摘要让 Worker 保留官方连接策略。
export function buildWindowsProbe(distDir, {
  enabled = true, platform = process.platform, arch = process.arch, systemRoot = process.env.SystemRoot, run = spawnSync,
} = {}) {
  const target = join(distDir, probeName);
  let scratch;
  try {
    rmSync(target, { force: true });
    if (!enabled || platform !== "win32" || arch !== "x64" || !systemRoot || !isAbsolute(systemRoot)) return "";
    const compiler = join(systemRoot, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
    mkdirSync(distDir, { recursive: true });
    scratch = mkdtempSync(join(distDir, ".direct-check-"));
    const output = join(scratch, probeName);
    const result = run(compiler, [
      "/nologo", "/noconfig", "/target:exe", "/platform:x64", "/optimize+", "/debug-",
      "/out:" + output, source,
    ], {
      cwd: scratch, shell: false, windowsHide: true, stdio: "ignore", timeout: 120_000,
      env: { SystemRoot: systemRoot, WINDIR: systemRoot, TEMP: scratch, TMP: scratch },
    });
    if (result.error || result.status !== 0) return "";
    const stat = lstatSync(output);
    if (!stat.isFile() || stat.size > 1024 * 1024) return "";
    const bytes = readFileSync(output);
    if (bytes[0] !== 0x4d || bytes[1] !== 0x5a) return "";
    const digest = createHash("sha256").update(bytes).digest("hex");
    renameSync(output, target);
    return digest;
  } catch {
    return "";
  } finally {
    if (scratch) {
      try { rmSync(scratch, { recursive: true, force: true }); }
      catch { /* 临时目录被占用时仍只按本轮摘要装配指定文件。 */ }
    }
  }
}
