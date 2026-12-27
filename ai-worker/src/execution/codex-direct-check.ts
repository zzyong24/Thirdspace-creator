import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import type { BigIntStats } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";

declare const __CREATOROS_DIRECT_PROBE_SHA256__: string;

// 只读同包小程序。限制读取量，核对路径、已打开句柄和启动前文件是否指向同一份内容。
async function verified(file: string, digest: string) {
  // 前端的 ES2017 类型检查也会加载此模块。保留完整的 bigint 文件标识。
  const one = BigInt(1);
  const initial = await lstat(file, { bigint: true });
  const same = (s: BigIntStats) => s.isFile() && !s.isSymbolicLink() && s.nlink === one &&
    s.ino !== BigInt(0) && s.ino === initial.ino && s.dev === initial.dev && s.size === initial.size &&
    s.ctimeNs === initial.ctimeNs && s.mtimeNs === initial.mtimeNs;
  if (!same(initial) || initial.size < one || initial.size > BigInt(128 * 1024) ||
      relative(file, await realpath(file)) !== "") return false;
  const handle = await open(file, "r");
  try {
    if (!same(await handle.stat({ bigint: true }))) return false;
    const size = Number(initial.size);
    const buffer = Buffer.alloc(size + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead !== size ||
        createHash("sha256").update(buffer.subarray(0, size)).digest("hex") !== digest) return false;
  } finally {
    await handle.close();
  }
  return same(await lstat(file, { bigint: true }));
}

export function supportsDirectCheck() {
  return process.platform === "win32" && process.arch === "x64" &&
    typeof __CREATOROS_DIRECT_PROBE_SHA256__ === "string" &&
    /^[a-f0-9]{64}$/.test(__CREATOROS_DIRECT_PROBE_SHA256__) &&
    typeof __dirname === "string" && isAbsolute(__dirname);
}

/** 调用方的配置读取结束即收窗，检测不增加等待时间。任何不确定都沿用 Codex 原策略。 */
export function startDirectCheck(signal: AbortSignal): { finish(): boolean } {
  if (signal.aborted || !supportsDirectCheck()) return { finish: () => false };
  const root = process.env.SYSTEMROOT;
  if (!root || !/^[a-z]:\\/i.test(root)) return { finish: () => false };

  let finished = false, direct = false;
  let stop: (() => void) | undefined;
  function finish() {
    if (finished) return direct;
    finished = true;
    signal.removeEventListener("abort", finish);
    direct = direct && !signal.aborted;
    stop?.();
    stop = undefined;
    return direct;
  }
  signal.addEventListener("abort", finish, { once: true });
  const file = join(__dirname, "codex-direct-check.exe");
  void verified(file, __CREATOROS_DIRECT_PROBE_SHA256__).then(valid => {
    if (!valid || finished || signal.aborted) return finish();
    // Next 在宿主类型中要求 NODE_ENV。原生检测程序只接收 SYSTEMROOT。
    const env: NodeJS.ProcessEnv = Object.create(null);
    env.SYSTEMROOT = root;
    const child = spawn(file, [], {
      cwd: __dirname, shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env,
    });
    stop = () => {
      child.stdout?.destroy();
      child.stderr?.destroy();
      if (child.exitCode === null && child.signalCode === null) {
        try { child.kill("SIGKILL"); } catch { /* 已退出或系统拒绝，结果仍不可用。 */ }
      }
    };
    child.on("error", finish);
    child.stderr.on("error", finish).once("data", finish);
    child.stdout.on("error", finish);
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => {
      if (chunk.length > 8 - output.length) return finish();
      output += chunk.toString("latin1");
    });
    // 等 close 确认管道已排空。只接受单行 ASCII，兼容 Windows CRLF。
    child.once("close", (code, reason) => {
      stop = undefined;
      if (!finished) direct = code === 0 && reason === null && (output === "DIRECT\r\n" || output === "DIRECT\n");
    });
  }).catch(finish);
  return { finish };
}
