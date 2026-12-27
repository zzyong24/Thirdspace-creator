import { createHash } from "node:crypto";
import { EventEmitter, getEventListeners } from "node:events";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { setImmediate as nextTurn } from "node:timers/promises";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { startDirectCheck } from "./codex-direct-check";

const io = vi.hoisted(() => ({ lstat: vi.fn(), realpath: vi.fn(), open: vi.fn(), spawn: vi.fn() }));
vi.mock("node:fs/promises", () => io);
vi.mock("node:child_process", () => ({ spawn: io.spawn }));

const file = join(__dirname, "codex-direct-check.exe");
const bytes = Buffer.from("fixture-only");
const digest = createHash("sha256").update(bytes).digest("hex");
const stat = {
  isFile: () => true, isSymbolicLink: () => false, nlink: 1n, dev: 1n, ino: 2n,
  ctimeNs: 3n, mtimeNs: 4n, size: BigInt(bytes.length),
};
function child() {
  return Object.assign(new EventEmitter(), {
    stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn(),
    exitCode: null as number | null, signalCode: null as string | null,
  });
}
let proc: ReturnType<typeof child>;
let controller: AbortController;
const close = vi.fn();
function platform(os = "win32", arch = "x64") {
  vi.stubGlobal("process", Object.create(process, {
    platform: { value: os }, arch: { value: arch },
    env: { value: { SYSTEMROOT: "C:\\Windows", PATH: "untrusted", HOME: "private", CODEX_HOME: "private" } },
  }));
}
beforeEach(() => {
  platform();
  controller = new AbortController();
  proc = child();
  vi.stubGlobal("__CREATOROS_DIRECT_PROBE_SHA256__", digest);
  io.lstat.mockResolvedValue(stat);
  io.realpath.mockResolvedValue(file);
  io.open.mockResolvedValue({
    stat: async () => stat, close,
    read: async (buffer: Buffer) => ({ bytesRead: bytes.copy(buffer) }),
  });
  io.spawn.mockReturnValue(proc);
});
afterEach(() => {
  controller.abort();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});
async function check() {
  const pending = startDirectCheck(controller.signal);
  await nextTurn();
  return pending;
}

it.each(["\n", "\r\n"])("只接受随包程序正常退出及分段完整输出 %j", async newline => {
  const pending = await check();
  expect(close).toHaveBeenCalledOnce();
  expect(io.spawn).toHaveBeenCalledExactlyOnceWith(file, [], {
    cwd: __dirname, shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
    env: { SYSTEMROOT: "C:\\Windows" },
  });
  proc.stdout.write("DIR");
  proc.stdout.write("ECT" + newline);
  proc.emit("close", 0, null);
  expect(pending.finish()).toBe(true);
  expect(pending.finish()).toBe(true);
  expect(proc.kill).not.toHaveBeenCalled();
  expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
});

it.each(["darwin", "arm64", "absent", "invalid", "cancelled"])("平台或构建条件不符时无文件和进程操作 %s", async fault => {
  if (fault === "darwin") platform("darwin");
  if (fault === "arm64") platform("win32", "arm64");
  if (fault === "absent") {
    vi.unstubAllGlobals();
    platform();
  }
  if (fault === "invalid") vi.stubGlobal("__CREATOROS_DIRECT_PROBE_SHA256__", "not-a-digest");
  if (fault === "cancelled") controller.abort();
  expect((await check()).finish()).toBe(false);
  expect(io.lstat).not.toHaveBeenCalled();
  expect(io.spawn).not.toHaveBeenCalled();
});

it("超过安全整数范围后仍能识别相邻的文件编号", async () => {
  const ino = BigInt("9007199254740992");
  io.lstat.mockResolvedValue({ ...stat, ino });
  io.open.mockResolvedValue({
    stat: async () => ({ ...stat, ino: ino + BigInt(1) }), close,
    read: async (buffer: Buffer) => ({ bytesRead: bytes.copy(buffer) }),
  });
  const pending = await check();
  expect(close).toHaveBeenCalledOnce();
  expect(pending.finish()).toBe(false);
  expect(io.spawn).not.toHaveBeenCalled();
});

it.each(["missing", "directory", "symlink", "hardlink", "redirect", "oversize", "empty", "corrupt", "changed"])(
  "文件不可信时不运行 %s", async fault => {
    if (fault === "missing") io.lstat.mockRejectedValue(new Error("missing"));
    if (fault === "directory") io.lstat.mockResolvedValue({ ...stat, isFile: () => false });
    if (fault === "symlink") io.lstat.mockResolvedValue({ ...stat, isSymbolicLink: () => true });
    if (fault === "hardlink") io.lstat.mockResolvedValue({ ...stat, nlink: 2n });
    if (fault === "redirect") io.realpath.mockResolvedValue(join(__dirname, "..", "codex-direct-check.exe"));
    if (fault === "oversize") io.lstat.mockResolvedValue({ ...stat, size: 10_000_000n });
    if (fault === "empty") io.lstat.mockResolvedValue({ ...stat, size: 0n });
    if (fault === "corrupt") vi.stubGlobal("__CREATOROS_DIRECT_PROBE_SHA256__", "0".repeat(64));
    if (fault === "changed") io.lstat.mockResolvedValueOnce(stat).mockResolvedValue({ ...stat, ino: 3n });
    expect((await check()).finish()).toBe(false);
    expect(io.spawn).not.toHaveBeenCalled();
    if (fault === "corrupt" || fault === "changed") expect(close).toHaveBeenCalledOnce();
  },
);

it.each(["finish", "abort"])("文件核验未完成就 %s，释放句柄，迟到不启动", async action => {
  let resume!: () => void;
  const blocked = new Promise<void>(resolve => { resume = resolve; });
  io.open.mockResolvedValue({
    stat: async () => stat, close,
    read: async (buffer: Buffer) => { await blocked; return { bytesRead: bytes.copy(buffer) }; },
  });
  const pending = await check();
  expect(io.open).toHaveBeenCalledOnce();
  if (action === "abort") controller.abort();
  else expect(pending.finish()).toBe(false);
  resume();
  await nextTurn();
  expect(close).toHaveBeenCalledOnce();
  expect(io.spawn).not.toHaveBeenCalled();
  expect(pending.finish()).toBe(false);
});

it.each(["finish", "abort", "error", "stdio"])("结果未确认就 %s，回收且忽略迟到退出", async action => {
  const pending = await check();
  proc.stdout.write("DIRECT\n");
  if (action === "abort") controller.abort();
  if (action === "finish") expect(pending.finish()).toBe(false);
  if (action === "error") proc.emit("error", new Error("blocked"));
  if (action === "stdio") proc.stdout.emit("error", new Error("read failed"));
  expect(proc.kill).toHaveBeenCalledOnce();
  expect(proc.stdout.destroyed && proc.stderr.destroyed).toBe(true);
  expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
  proc.emit("close", 0, null);
  expect(pending.finish()).toBe(false);
  expect(proc.kill).toHaveBeenCalledOnce();
});

it.each(["DIRECT", " DIRECT\n", "DIRECT\n\n", "DIRECT\nextra", "DIRECT\0\n", "", "x".repeat(128)])(
  "拒绝不完整或混入额外内容的输出 %j", async output => {
    const pending = await check();
    proc.stdout.write(output);
    proc.emit("close", 0, null);
    expect(pending.finish()).toBe(false);
  },
);

it.each(["spawn", "stderr", "signal", "nonzero", "abort-after-close"])("异常保留原策略 %s", async fault => {
  if (fault === "spawn") io.spawn.mockImplementation(() => { throw new Error("blocked"); });
  const pending = await check();
  proc.stdout.write("DIRECT\n");
  if (fault === "stderr") proc.stderr.write("warning");
  proc.emit("close", fault === "nonzero" ? 1 : 0, fault === "signal" ? "SIGTERM" : null);
  if (fault === "abort-after-close") controller.abort();
  expect(pending.finish()).toBe(false);
});
