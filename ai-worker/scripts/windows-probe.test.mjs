import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildWindowsProbe } from "./windows-probe.mjs";

const name = "codex-direct-check.exe";
const bytes = Buffer.from("MZ-test-only");
const windows = { platform: "win32", arch: "x64" };
function fixture(t) {
  const dist = mkdtempSync(join(tmpdir(), "直连检测 构建-"));
  t.after(() => rmSync(dist, { recursive: true, force: true }));
  writeFileSync(join(dist, name), "previous");
  return dist;
}

test("只用固定的系统编译器和隔离目录，摘要属于本次输出", t => {
  const dist = fixture(t);
  const systemRoot = join(dist, "Windows");
  let invocation;
  const digest = buildWindowsProbe(dist, {
    ...windows, systemRoot,
    run(executable, args, options) {
      invocation = { executable, args, options, stale: existsSync(join(dist, name)) };
      writeFileSync(args.find(arg => arg.startsWith("/out:")).slice(5), bytes);
      writeFileSync(join(options.cwd, "compiler.tmp"), "discard");
      return { status: 0 };
    },
  });
  assert.equal(invocation.executable, join(systemRoot, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe"));
  assert.equal(invocation.stale, false);
  assert(invocation.args.includes("/platform:x64"));
  assert(invocation.args.includes("/noconfig"));
  assert.equal(invocation.options.shell, false);
  assert.equal(invocation.options.stdio, "ignore");
  assert.deepEqual(Object.keys(invocation.options.env).sort(), ["SystemRoot", "TEMP", "TMP", "WINDIR"]);
  assert.equal(digest, createHash("sha256").update(bytes).digest("hex"));
  assert.deepEqual(readFileSync(join(dist, name)), bytes);
  assert.deepEqual(readdirSync(dist), [name]);
});

for (const mode of ["missing", "nonzero", "partial", "throw", "empty", "invalid", "no-output"]) {
  test(`编译异常 ${mode} 时无旧探针、半成品或摘要`, t => {
    const dist = fixture(t);
    const digest = buildWindowsProbe(dist, {
      ...windows, systemRoot: dist,
      run(_file, args) {
        if (mode === "missing") return { status: null, error: new Error("ENOENT") };
        if (mode === "throw") throw new Error("not available");
        if (mode === "nonzero") return { status: 1 };
        if (mode !== "no-output") {
          const data = mode === "empty" ? "" : mode === "invalid" ? "not a PE" : bytes;
          writeFileSync(args.find(arg => arg.startsWith("/out:")).slice(5), data);
        }
        return { status: mode === "partial" ? 1 : 0 };
      },
    });
    assert.equal(digest, "");
    assert.deepEqual(readdirSync(dist), []);
  });
}

test("非 Windows x64 或系统目录不明时不调用编译器", t => {
  for (const overrides of [{ platform: "darwin" }, { platform: "linux" }, { arch: "arm64" }, { systemRoot: "" }, { systemRoot: "relative" }]) {
    const dist = fixture(t);
    let called = false;
    const digest = buildWindowsProbe(dist, {
      ...windows, systemRoot: dist, ...overrides, run() { called = true; },
    });
    assert.equal(digest, "");
    assert.equal(called, false);
    assert.deepEqual(readdirSync(dist), []);
  }
});

test("普通构建仅清除旧探针，无法移除的同名目录不递归删除也不阻塞构建", t => {
  const dist = fixture(t);
  let called = false;
  const options = { ...windows, enabled: false, systemRoot: dist, run() { called = true; } };
  assert.equal(buildWindowsProbe(dist, options), "");
  assert.equal(called, false);
  assert.deepEqual(readdirSync(dist), []);
  mkdirSync(join(dist, name));
  assert.equal(buildWindowsProbe(dist, options), "");
  assert.equal(called, false);
  assert.deepEqual(readdirSync(dist), [name]);
});
