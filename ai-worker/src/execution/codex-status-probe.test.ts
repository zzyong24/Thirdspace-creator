import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { CodexRpcSession, createCodexStatusProbe } from "./codex-app-server";

it("随包 Codex 空账号状态探针只读一次账号，不创建线程或模型回合", async () => {
  const root = await mkdtemp(join(tmpdir(), "creatoros-codex-status-empty-"));
  const home = join(root, "codex"), cwd = join(root, "workspace");
  const rpc = vi.spyOn(CodexRpcSession.prototype, "request");
  let probe: Awaited<ReturnType<typeof createCodexStatusProbe>> | undefined;
  try {
    await mkdir(home, { mode: 0o700 });
    await mkdir(cwd, { mode: 0o700 });
    probe = await createCodexStatusProbe(cwd, AbortSignal.timeout(20000), {
      HOME: root, USERPROFILE: root, CODEX_HOME: home, TEMP: root, TMP: root, TMPDIR: root,
      PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT, WINDIR: process.env.WINDIR,
    });
    const status = await probe.read();
    expect(status).toEqual({
      available: false, loginStatus: "unauthenticated", errorCode: "CODEX_LOGIN_REQUIRED",
      capabilities: { text: false, imageUnderstanding: false, imageGeneration: false,
        imageEditing: "unavailable", imageErrorCode: "CODEX_LOGIN_REQUIRED" },
    });
    expect(await probe.read()).toEqual(status);
    expect(rpc.mock.calls.map(([method]) => method)).toEqual(["initialize","config/read","account/read"]);
    expect(rpc.mock.calls.at(-1)?.[1]).toEqual({refreshToken:false});
  } finally {
    rpc.mockRestore();
    try { await probe?.close(); }
    finally { await rm(root, { recursive:true, force:true }); }
  }
}, 30000);
