import { mkdir, mkdtemp, rename, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { beginCodexMcpHint } from "./codex-mcp-hint";
import {
  CodexRpcSession, createControlledCodexSession, codexThreadParameters, verifyCodexThreadMcp,
} from "./codex-app-server";

it("新进程只沿用用户级禁用名，每次重读账号、配置和线程权限，替换配置或切换目录立即失效", async () => {
  const dir = await mkdtemp(join(tmpdir(), "codex-config-scope-"));
  const request = vi.spyOn(CodexRpcSession.prototype, "request");
  const close = vi.spyOn(CodexRpcSession.prototype, "close");
  const config = (name: string) =>
    `[mcp_servers."${name}"]\nurl="http://127.0.0.1:9/mcp"\n`;
  const a = join(dir, "a"), b = join(dir, "b");
  const file = join(a, "config.toml");
  const run = async (home: string, expected: string[], starts: number) => {
    const cwd = await mkdtemp(join(dir, "task-"));
    request.mockClear();
    close.mockClear();
    const session = await createControlledCodexSession(cwd, AbortSignal.timeout(120_000), {
      HOME: dir, USERPROFILE: dir, CODEX_HOME: home, PATH: process.env.PATH,
      SYSTEMROOT: process.env.SYSTEMROOT, WINDIR: process.env.WINDIR, TMP: dir, TEMP: dir, TMPDIR: dir,
      HTTP_PROXY: "http://127.0.0.1:9", HTTPS_PROXY: "http://127.0.0.1:9", NO_PROXY: "",
    }, false, true);
    try {
      expect(session.loginStatus).toBe("unauthenticated");
      expect(session.mcpNames.sort()).toEqual(expected);
      const methods = request.mock.calls.map(([method]) => method);
      expect(methods.filter(m => m === "initialize")).toHaveLength(starts);
      expect(methods.filter(m => m === "config/read")).toHaveLength(starts);
      expect(methods.filter(m => m === "account/read")).toHaveLength(1);
      expect(close).toHaveBeenCalledTimes(starts - 1);
      const result = await session.rpc.request("thread/start", codexThreadParameters(cwd, [])) as
        { thread: { id: string } };
      expect(result.thread.id).toBeTruthy();
      await verifyCodexThreadMcp(session.rpc, result.thread.id, session.mcpNames);
      expect(request.mock.calls.some(([method]) => method === "turn/start")).toBe(false);
    } finally {
      await session.rpc.close();
    }
  };
  try {
    await mkdir(a);
    await mkdir(b);
    await writeFile(file, config("first") + config("my.test"));
    await writeFile(join(b, "config.toml"), config("other"));
    await run(a, ["first", "my.test"], 2);
    await run(a, ["first", "my.test"], 1);
    await writeFile(join(a, "replacement"), config("other") + config("my.test"));
    await rename(join(a, "replacement"), file);
    await run(a, ["my.test", "other"], 2);
    await run(a, ["my.test", "other"], 1);
    await run(b, ["other"], 2);
    await run(a, ["my.test", "other"], 2);
    await unlink(file);
    await run(a, [], 1);
  } finally {
    request.mockRestore();
    close.mockRestore();
    await rm(dir, { recursive: true, force: true });
  }
}, 120_000);

it("并发换目录时，旧请求迟到不能覆盖新目录的结果", async () => {
  const dir = await mkdtemp(join(tmpdir(), "codex-config-race-"));
  const open = async (id: string) => {
    const home = join(dir, id);
    await mkdir(home);
    const file = join(home, "config.toml");
    await writeFile(file, "# fixture");
    const raw = { origins: { [`mcp_servers.${id}.command`]: { name: { type: "user", file } } } };
    const hint = await beginCodexMcpHint({ CODEX_HOME: home });
    expect(hint?.names).toEqual([]);
    return () => hint!.remember(raw, raw, [id]);
  };
  try {
    const earlier = await open("a"), latest = await open("b");
    await latest();
    await earlier();
    const current = await beginCodexMcpHint({ CODEX_HOME: join(dir, "b") });
    expect(current?.names).toEqual(["b"]);
    current?.retain();
    await unlink(join(dir, "b", "config.toml"));
    expect(await beginCodexMcpHint({ CODEX_HOME: join(dir, "b") })).toBeUndefined();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
