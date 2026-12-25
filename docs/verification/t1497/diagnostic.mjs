// 本地合成 CLI，验证客户只读诊断脚本的公开输出。不会访问已安装的 CreatorOS。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { CODEX_TURN_STOP_MESSAGES } from "../../../contract/src/provider-error-detail.ts";

const win = process.platform === "win32";
const pwsh = process.argv[2];
assert(pwsh && isAbsolute(pwsh), "请提供 pwsh 的绝对路径");
const script = resolve(
  import.meta.dirname,
  "../../../tools/logdec/chat-status.ps1",
);
const codes = [
  ...Object.keys(CODEX_TURN_STOP_MESSAGES),
  "STRUCTURED_OUTPUT_INVALID",
];
const fixture = () => {
  const { CASE, OBSERVED, CODES } = process.env;
  const cmd = process.argv.slice(2).join(" ");
  const reply = {
    "--version": {},
    help: { usage: "creatoros test" },
    status: { connected: true },
    "access status": { enabled: true },
    "operations list": { operations: [{ operation: "ai.tasks.list" }] },
    "operations describe ai.tasks.list": {
      effect: CASE === "write" ? "write" : "read",
      confirmation: "none",
      inputSchema: { properties: { query: { properties: { taskType: {} } } } },
      outputSchema: { properties: { errorCode: {} } },
    },
    "groups list": { data: [{ id: "current" }] },
  };
  if (cmd === "call ai.tasks.list --group current --input -") {
    const input = JSON.parse(readFileSync(0, "utf8").replace(/^\uFEFF/, ""));
    writeFileSync(OBSERVED, JSON.stringify(input));
    const known = JSON.parse(CODES);
    const data = [
      ...known,
      "auth_401",
      "http_403",
      "CODEX_WORKSPACE_UNSAFE",
      "CANARY_PRIVATE",
      null,
    ].map((errorCode, index) => ({
      groupId: CASE === "cross" && index === 1 ? "foreign" : "current",
      taskType: "copilot.assist",
      requestedAt: "2026-12-24T15:30:00Z",
      errorCode,
      status: errorCode === "CANARY_PRIVATE" ? "CANARY_PRIVATE" : "failed",
      runtimeStatus: index < known.length - 1 ? "unknown_result" : null,
      rawMessage: "CANARY_PRIVATE",
    }));
    console.log(JSON.stringify({ ok: true, data }));
  } else {
    console.log(
      JSON.stringify({ ok: Object.hasOwn(reply, cmd), ...reply[cmd] }),
    );
  }
};

const root = mkdtempSync(join(tmpdir(), "creatoros-t1497-status-"));
try {
  // PATH 只有测试目录，系统中真实的账号和 CLI 不可见。
  const js = join(root, "fixture.mjs");
  writeFileSync(
    js,
    'import {readFileSync,writeFileSync} from "node:fs";\n(' +
      fixture +
      ")();\n",
  );
  const executable = '"' + process.execPath + '" "' + js + '"';
  writeFileSync(
    join(root, win ? "creatoros.cmd" : "creatoros"),
    win
      ? "@echo off\r\n" + executable + " %*\r\n"
      : "#!/bin/sh\nexec " + executable + ' "$@"\n',
    { mode: 0o700 },
  );
  for (const mode of ["write", "cross", "valid"]) {
    const recorded = join(root, mode + ".json");
    const proc = spawnSync(
      pwsh,
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-File", script],
      {
        cwd: root,
        timeout: 20000,
        encoding: "utf8",
        env: {
          ...(win
            ? { SystemRoot: process.env.SystemRoot, PATHEXT: ".EXE;.CMD" }
            : {}),
          PATH: root,
          HOME: root,
          LOCALAPPDATA: root,
          USERPROFILE: root,
          TMPDIR: root,
          TEMP: root,
          TMP: root,
          POWERSHELL_TELEMETRY_OPTOUT: "1",
          POWERSHELL_UPDATECHECK: "Off",
          NO_COLOR: "1",
          CASE: mode,
          OBSERVED: recorded,
          CODES: JSON.stringify(codes),
        },
      },
    );
    if (proc.error) throw proc.error;
    const output = proc.stdout + proc.stderr;
    assert.equal(proc.status, 0, output);
    assert.doesNotMatch(output, /CANARY_PRIVATE/);
    if (mode === "write") {
      assert.match(output, /VERSION_UNSUPPORTED/);
      assert.throws(() => readFileSync(recorded), { code: "ENOENT" });
    } else {
      assert.deepEqual(JSON.parse(readFileSync(recorded)), {
        query: { taskType: "copilot.assist", page: 1, pageSize: 10 },
      });
      if (mode === "cross") {
        assert.match(output, /SCOPE_MISMATCH/);
        assert.doesNotMatch(output, /unknown_result|CODEX_/);
      } else {
        const rows = [
          ...output.matchAll(/\d\d-\d\d \d\d:\d\d:\d\d\s+(\w+)\s+([\w-]+)/g),
        ];
        assert.deepEqual(
          rows.map((r) => r[2]),
          [
            ...codes,
            "auth_401",
            "http_403",
            "CODEX_WORKSPACE_UNSAFE",
            "other",
            "-",
          ],
        );
        assert.deepEqual(
          rows.map((r) => r[1]),
          [
            ...codes.slice(1).map(() => "unknown_result"),
            "failed",
            "failed",
            "failed",
            "failed",
            "other",
            "failed",
          ],
        );
      }
    }
    console.log(mode, "OK");
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
