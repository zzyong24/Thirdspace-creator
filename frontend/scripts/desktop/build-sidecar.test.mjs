import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import { tmpdir } from "node:os";
import { gzipSync, gunzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import {
  copyPnpmClosureVerbatim,
  dedupeIdenticalOnnxAliases,
  linkPackageAnchor,
  materializeHoistedEntryClosure,
  materializeNestedEntryTree,
  pruneOnnxRuntimeWebWasm,
  pruneStandaloneLeaks,
  resolveEntryPackage,
  assertNoPackagedBuildArtifacts,
  assertCreatorOsCliRuntime,
  assertNoPortableMetadataFiles,
  assertNoAppleDoubleTarEntries,
  assertPreparedProductionRuntime,
  writeCleanSidecarPolicy,
  portableTarEnv,
  prunePortableMetadataFiles,
  copyPortableBundleTree,
  canvasNativePackageFor,
  findPnpmEntryForPackage,
  materializeRuntimePackageClosure,
  bundlePiEngine,
  workbenchArchiveExtractCommand,
} from "./build-sidecar.mjs";

// Windows 的 pnpm 实际使用目录联接，普通账户无需开发者模式。
// 只有测试字面相对路径或文件符号链接时才依赖 symlink 权限。
function directoryLink(target, dest) {
  if (process.platform === "win32") symlinkSync(target, dest, "junction");
  else symlinkSync(relative(dirname(dest), target), dest, "dir");
  expect(lstatSync(dest).isSymbolicLink()).toBe(true);
}
function canCreateSymlinks() {
  if (process.platform !== "win32") return true;
  const root = mkdtempSync(join(tmpdir(), "creatoros-link-permission-"));
  try {
    writeFileSync(join(root, "target"), "fixture");
    symlinkSync("target", join(root, "alias"));
    return true;
  } catch (error) {
    if (error.code === "EPERM") return false;
    throw error;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
const hasSymlinks = canCreateSymlinks();
const relativeLinkTest = it.skipIf(!hasSymlinks);

describe("Windows prepared production closure 接续", () => {
  const env = { CREATOROS_PRODUCTION_CLOSURE: "1", CREATOROS_SKIP_SIDECAR_REBUILD: "1", CREATOROS_SIDECAR_SIGNING_REQUIRED: "1" };
  function fixture() {
    const base = mkdtempSync(join(tmpdir(), "creatoros-production-reuse-"));
    const root = join(base, "sidecar"), externalBin = join(base, "creatoros-server.exe");
    for (const dir of ["frontend/.next", "layers/browser/browsers", "layers/media/bin", "layers/local-ai/vendor"]) mkdirSync(join(root, dir), { recursive: true });
    const workers = ["codex-acp", "codex-status-worker", "execution-worker", "agentic-worker", "intelligence-generation-worker", "intelligence-transcript-worker", "embedding-worker", "flywheel-generation-worker", "model-probe-worker", "video-visual-review-worker"];
    for (const file of ["frontend/server.js", "frontend/creatoros-module-resolver.cjs", "frontend/cli/creatoros.cjs", "cli/node.exe", ...workers.map(x => `frontend/runtime/${x}.cjs`)]) {
      mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), "fixture runtime");
    }
    writeFileSync(externalBin, "fixture node");
    writeCleanSidecarPolicy(root, env, { runtimeKind: "windows-production" });
    return { base, root, externalBin, targetPlatform: "win32", env };
  }
  it("正确来源和完整资源可复用且不改运行时字节，Mac/普通模式不被选择", () => {
    const f = fixture();
    try {
      const before = readFileSync(join(f.root, "frontend/server.js"));
      expect(assertPreparedProductionRuntime(f)).toBe(true);
      expect(readFileSync(join(f.root, "frontend/server.js"))).toEqual(before);
      expect(assertPreparedProductionRuntime({ ...f, targetPlatform: "darwin" })).toBe(false);
      expect(assertPreparedProductionRuntime({ ...f, env: {} })).toBe(false);
      expect(assertPreparedProductionRuntime({ ...f, env: { ...env, CREATOROS_SIGNED_SIDECAR_CAPSULE_PATH: "verified-by-package" } })).toBe(false);
    } finally { rmSync(f.base, { recursive: true, force: true }); }
  });
  for (const mode of ["missing", "old", "dev", "full", "tampered"]) it(`拒绝${mode} clean来源，不能退回full builder`, () => {
    const f = fixture();
    try {
      const marker = join(f.root, ".creatoros-clean-policy");
      if (mode === "missing") rmSync(marker);
      if (mode === "old") { const m=JSON.parse(readFileSync(marker));m.policy="old-obfuscated";writeFileSync(marker,JSON.stringify(m)); }
      if (mode === "dev") writeCleanSidecarPolicy(f.root, {}, { runtimeKind: "windows-production" });
      if (mode === "full") writeCleanSidecarPolicy(f.root, env);
      if (mode === "tampered") writeFileSync(join(f.root,"frontend/server.js"),"changed");
      expect(() => assertPreparedProductionRuntime(f)).toThrow(/不能回退 full builder/);
    } finally { rmSync(f.base, { recursive: true, force: true }); }
  });
  for (const file of ["frontend/server.js", "frontend/creatoros-module-resolver.cjs", "frontend/cli/creatoros.cjs", "cli/node.exe", "frontend/runtime/agentic-worker.cjs", "layers/browser/browsers"]) it(`拒绝缺失资源${file}`, () => {
    const f=fixture();
    try {
      rmSync(join(f.root,file), { recursive:true, force:true });
      // 重新记录其余JS，证明完整性清单检查独立于digest检查。
      writeCleanSidecarPolicy(f.root,env,{runtimeKind:"windows-production"});
      expect(() => assertPreparedProductionRuntime(f)).toThrow();
    } finally { rmSync(f.base, { recursive:true,force:true }); }
  });
  it("拒绝外置Node丢失、重新出现node_modules或链接", () => {
    const f=fixture();
    try {
      rmSync(f.externalBin);expect(() => assertPreparedProductionRuntime(f)).toThrow();writeFileSync(f.externalBin,"node");
      mkdirSync(join(f.root,"node_modules"));expect(() => assertPreparedProductionRuntime(f)).toThrow(/node_modules/);rmSync(join(f.root,"node_modules"),{recursive:true});
      directoryLink(dirname(f.externalBin),join(f.root,"outside-link"));expect(() => assertPreparedProductionRuntime(f)).toThrow(/outside-link/);
    } finally { rmSync(f.base, { recursive:true,force:true }); }
  });
});

describe("T-843 CreatorOS CLI 随包运行时", () => {
  it("双平台都要求 CLI bundle 与随包 Node 同时存在", () => {
    const root = mkdtempSync(join(tmpdir(), "creatoros-cli-runtime-"));
    try {
      mkdirSync(join(root, "frontend", "cli"), { recursive: true });
      writeFileSync(join(root, "frontend", "cli", "creatoros.cjs"), "bundle");
      expect(() => assertCreatorOsCliRuntime(root, "win32")).toThrow(/cli.node\.exe/);
      mkdirSync(join(root, "cli"), { recursive: true });
      writeFileSync(join(root, "cli", "node.exe"), "node");
      expect(() => assertCreatorOsCliRuntime(root, "win32")).not.toThrow();

      expect(() => assertCreatorOsCliRuntime(root, "darwin")).toThrow(/server\.app/);
      const macNode = join(root, "server.app", "Contents", "MacOS", "creatoros-server");
      mkdirSync(dirname(macNode), { recursive: true });
      writeFileSync(macNode, "node");
      expect(() => assertCreatorOsCliRuntime(root, "darwin")).not.toThrow();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("macOS bundle 可搬运复制", () => {
  relativeLinkTest("保留 Framework 的相对 symlink，不改写成构建机绝对路径", () => {
    const root = mkdtempSync(join(tmpdir(), "creatoros-portable-bundle-"));
    try {
      const src = join(root, "cache", "Browser.app");
      const framework = join(src, "Contents", "Frameworks", "Browser.framework");
      const version = join(framework, "Versions", "1.0");
      mkdirSync(join(version, "Resources"), { recursive: true });
      symlinkSync("1.0", join(framework, "Versions", "Current"));
      symlinkSync("Versions/Current/Resources", join(framework, "Resources"));

      const dest = join(root, "bundle", "Browser.app");
      mkdirSync(dirname(dest), { recursive: true });
      copyPortableBundleTree(src, dest);

      const copiedFramework = join(dest, "Contents", "Frameworks", "Browser.framework");
      expect(readlinkSync(join(copiedFramework, "Versions", "Current"))).toBe("1.0");
      expect(readlinkSync(join(copiedFramework, "Resources"))).toBe("Versions/Current/Resources");
      expect(realpathSync(join(copiedFramework, "Resources"))).toBe(
        realpathSync(join(copiedFramework, "Versions", "1.0", "Resources")),
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("Pi 打包协议自检", () => {
  it("覆盖 CreatorOS 会使用的 Chat / Responses / Anthropic 三种 wire API", () => {
    const source = readFileSync(
      join(process.cwd(), "scripts", "desktop", "build-sidecar.mjs"),
      "utf8",
    );
    expect(source).toContain("openai-responses.lazy.js");
    expect(source).toContain("openai-completions.lazy.js");
    expect(source).toContain("anthropic-messages.lazy.js");
  });
});

describe("T-768 本地 Whisper 双平台兜底运行时", () => {
  it("构建脚本强制物化 Transformers/ONNX、随包 ffmpeg，并在缺依赖时硬失败", () => {
    const source = readFileSync(
      join(process.cwd(), "scripts", "desktop", "build-sidecar.mjs"),
      "utf8",
    );
    expect(source).toContain('const PKG = "@xenova/transformers"');
    expect(source).toContain("打包版 whisper-local 必崩,不出包");
    expect(source).toContain("onnxruntime_binding.node");
    expect(source).toContain('platform === "win32"');
    expect(source).toContain("ensureFfmpegStatic");
    expect(source).toContain("ensureFfprobeStatic");
  });
});

describe("sidecar 构建产物递归污染哨兵", () => {
  it("主动剥离 Next trace 混入的 src-tauri 构建树", () => {
    const root = mkdtempSync(join(tmpdir(), "creatoros-sidecar-prune-"));
    try {
      const frontend = join(root, "frontend");
      mkdirSync(join(frontend, "src-tauri", "target", "release"), { recursive: true });
      writeFileSync(join(frontend, "src-tauri", "target", "release", "CreatorOS"), "binary");
      mkdirSync(join(frontend, ".next"), { recursive: true });
      mkdirSync(join(frontend, "node_modules"), { recursive: true });
      mkdirSync(join(frontend, "public"), { recursive: true });
      writeFileSync(join(frontend, "server.js"), "server");
      writeFileSync(join(frontend, "package.json"), "{}");

      expect(pruneStandaloneLeaks(root)).toBeGreaterThan(0);
      expect(existsSync(join(frontend, "src-tauri"))).toBe(false);
      expect(() => assertNoPackagedBuildArtifacts(root)).not.toThrow();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("打 tar 前拒绝任何嵌套安装包或 sidecar tarball", () => {
    const root = mkdtempSync(join(tmpdir(), "creatoros-sidecar-sentinel-"));
    try {
      mkdirSync(join(root, "frontend", "cache"), { recursive: true });
      writeFileSync(join(root, "frontend", "cache", "CreatorOS.app.tar.gz"), "nested-package");

      expect(() => assertNoPackagedBuildArtifacts(root)).toThrow(/CreatorOS\.app\.tar\.gz/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("macOS AppleDouble 打包防线", () => {
  const tarBin = process.platform === "win32" ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";
  function archiveWithEntries(path, names, repeats = 1) {
    const headers = names.map((name) => {
      const header = Buffer.alloc(512);
      const slash = name.lastIndexOf("/");
      const prefix = slash > 0 ? name.slice(0, slash) : "";
      const leaf = slash > 0 ? name.slice(slash + 1) : name;
      header.write(leaf, 0, 100);
      header.write("0000755\0", 100);
      header.write("0000000\0", 108);
      header.write("0000000\0", 116);
      header.write("00000000000\0", 124);
      header.write("00000000000\0", 136);
      header.fill(32, 148, 156);
      header.write("5", 156);
      header.write("ustar\0", 257);
      header.write("00", 263);
      header.write(prefix, 345, 155);
      const sum = header.reduce((a, b) => a + b, 0);
      header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
      return header;
    });
    const bytes = Buffer.alloc(headers.length * repeats * 512 + 1024);
    for (let i = 0; i < repeats; i++) headers.forEach((h, n) => h.copy(bytes, (i * headers.length + n) * 512));
    writeFileSync(path, gzipSync(bytes, { level: 1 }));
  }

  it("真实 tar 目录超过 64MiB 仍完整检查，末尾污染仍拒绝", () => {
    const root = mkdtempSync(join(tmpdir(), "creatoros-tar-large-"));
    try {
      const tarball = join(root, "large.tar.gz");
      const name = `${"p".repeat(150)}/${"f".repeat(99)}`;
      const repeats = 275000; // 目录文本 > 64MiB，复现 spawnSync stdout maxBuffer。
      archiveWithEntries(tarball, [name], repeats);
      expect(() => assertNoAppleDoubleTarEntries(tarball, tarBin)).not.toThrow();
      // 所有安全条目后再放污染条目，验证并非只检查目录前缀。
      const clean = Buffer.from(gunzipSync(readFileSync(tarball)).subarray(0, repeats * 512));
      const tail = join(root, "tail.tar.gz");
      archiveWithEntries(tail, ["server.app/._Info.plist"]);
      writeFileSync(tarball, gzipSync(Buffer.concat([clean, gunzipSync(readFileSync(tail))]), { level: 1 }));
      expect(() => assertNoAppleDoubleTarEntries(tarball, tarBin)).toThrow(/AppleDouble\/Finder/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60000);

  it("归档含 Finder 元数据或损坏时仍失败", () => {
    const root = mkdtempSync(join(tmpdir(), "creatoros-tar-invalid-"));
    try {
      const tarball = join(root, "test.tar.gz");
      archiveWithEntries(tarball, ["nested/.DS_Store"]);
      expect(() => assertNoAppleDoubleTarEntries(tarball, tarBin)).toThrow(/AppleDouble\/Finder/);
      writeFileSync(tarball, "broken archive");
      expect(() => assertNoAppleDoubleTarEntries(tarball, tarBin)).toThrow(/无法校验/);
      expect(() => assertNoAppleDoubleTarEntries(tarball, join(root, "missing-tar"))).toThrow(/ENOENT/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it("macOS tar 强制关闭 copyfile 元数据编码", () => {
    expect(portableTarEnv({ MARKER: "kept" }, "darwin")).toEqual({
      MARKER: "kept",
      COPYFILE_DISABLE: "1",
    });
    expect(portableTarEnv({ MARKER: "kept" }, "linux")).toEqual({ MARKER: "kept" });
  });

  it("签名前清理并拒绝残留的 ._* 与 .DS_Store", () => {
    const root = mkdtempSync(join(tmpdir(), "creatoros-appledouble-"));
    try {
      mkdirSync(join(root, "server.app", "Contents", "MacOS"), { recursive: true });
      writeFileSync(join(root, "server.app", "Contents", "._Info.plist"), "appledouble");
      writeFileSync(join(root, ".DS_Store"), "finder");
      expect(() => assertNoPortableMetadataFiles(root)).toThrow(/AppleDouble/);
      expect(prunePortableMetadataFiles(root).sort()).toEqual([
        ".DS_Store",
        "server.app/Contents/._Info.plist",
      ]);
      expect(() => assertNoPortableMetadataFiles(root)).not.toThrow();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

function makeStore() {
  const root = mkdtempSync(join(tmpdir(), "creatoros-pnpm-entry-"));
  return { root, pnpm: join(root, "node_modules", ".pnpm") };
}

function makeEntry(pnpm, entryName, packageName, marker = packageName) {
  const dir = join(pnpm, entryName, "node_modules", ...packageName.split("/"));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: packageName, version: "1.0.0" }));
  writeFileSync(join(dir, "marker.txt"), marker);
  return dir;
}

describe("Windows pnpm 截断 entry", () => {
it("从 scoped entry 真身还原完整包名", () => {
  const { root, pnpm } = makeStore();
  try {
    const entry = "@csstools+css-parser-algori_0123456789abcdef0123456789abcdef";
    const dir = makeEntry(pnpm, entry, "@csstools/css-parser-algorithms");
    expect(resolveEntryPackage(pnpm, entry)).toEqual({
      name: "@csstools/css-parser-algorithms",
      dir,
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  });

it("从 unscoped entry 真身还原完整包名", () => {
  const { root, pnpm } = makeStore();
  try {
    const entry = "a-very-long-package-name_abcdef0123456789abcdef0123456789";
    const dir = makeEntry(pnpm, entry, "a-very-long-package-name-that-was-truncated");
    expect(resolveEntryPackage(pnpm, entry)).toEqual({
      name: "a-very-long-package-name-that-was-truncated",
      dir,
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  });

it("嵌套物化把截断依赖放到完整包名目录", () => {
  const { root, pnpm } = makeStore();
  try {
    const rootEntry = "root-package@1.0.0";
    const depEntry = "@csstools+css-parser-algori_fedcba9876543210fedcba9876543210";
    makeEntry(pnpm, rootEntry, "root-package", "root");
    const depDir = makeEntry(pnpm, depEntry, "@csstools/css-parser-algorithms", "full-name");

    const depLink = join(pnpm, rootEntry, "node_modules", "@csstools", "css-parser-algorithms");
    mkdirSync(dirname(depLink), { recursive: true });
    directoryLink(depDir, depLink);

    const dest = join(root, "materialized", "root-package");
    materializeNestedEntryTree(pnpm, rootEntry, dest, new Set([rootEntry]));
    expect(
      readFileSync(join(dest, "node_modules", "@csstools", "css-parser-algorithms", "marker.txt"), "utf8"),
    ).toBe("full-name");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  });
});

describe("生产依赖闭包去重", () => {
  relativeLinkTest("macOS/Linux 按 pnpm entry 线性复制并保留内部相对链", () => {
    const { root, pnpm } = makeStore();
    try {
      const rootEntry = "renderer@1.0.0";
      const depEntry = "shared@1.0.0";
      const rootDir = makeEntry(pnpm, rootEntry, "renderer");
      const depDir = makeEntry(pnpm, depEntry, "shared");
      const depLink = join(dirname(rootDir), "shared");
      symlinkSync(relative(dirname(depLink), depDir), depLink, "dir");

      const destPnpm = join(root, "dest", ".pnpm");
      const copied = copyPnpmClosureVerbatim(pnpm, destPnpm, [rootEntry]);

      expect(copied).toEqual(new Set([rootEntry, depEntry]));
      const copiedLink = join(destPnpm, rootEntry, "node_modules", "shared");
      expect(lstatSync(copiedLink).isSymbolicLink()).toBe(true);
      expect(realpathSync(copiedLink)).toBe(
        realpathSync(join(destPnpm, depEntry, "node_modules", "shared")),
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("Windows hoist 让共享依赖只保留一份真目录", () => {
    const { root, pnpm } = makeStore();
    try {
      const rootEntry = "renderer@1.0.0";
      const leftEntry = "left@1.0.0";
      const rightEntry = "right@1.0.0";
      const sharedEntry = "shared@1.0.0";
      const rootDir = makeEntry(pnpm, rootEntry, "renderer");
      const leftDir = makeEntry(pnpm, leftEntry, "left");
      const rightDir = makeEntry(pnpm, rightEntry, "right");
      const sharedDir = makeEntry(pnpm, sharedEntry, "shared");

      const link = (fromPkgDir, packageName, targetDir) => {
        const dest = join(dirname(fromPkgDir), packageName);
        directoryLink(targetDir, dest);
      };
      link(rootDir, "left", leftDir);
      link(rootDir, "right", rightDir);
      link(leftDir, "shared", sharedDir);
      link(rightDir, "shared", sharedDir);

      const destNodeModules = join(root, "hoisted", "node_modules");
      const result = materializeHoistedEntryClosure(
        pnpm,
        [rootEntry],
        destNodeModules,
      );

      expect(result.hoisted).toBe(4);
      expect(existsSync(join(destNodeModules, "shared", "marker.txt"))).toBe(true);
      expect(existsSync(join(destNodeModules, "left", "node_modules", "shared"))).toBe(false);
      expect(existsSync(join(destNodeModules, "right", "node_modules", "shared"))).toBe(false);
      expect(lstatSync(join(destNodeModules, "shared")).isSymbolicLink()).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("Node sidecar 删除永远不会加载的 onnxruntime-web WASM 副本", () => {
    const root = mkdtempSync(join(tmpdir(), "creatoros-onnx-web-"));
    try {
      const dist = join(
        root,
        "onnxruntime-web@1.14.0",
        "node_modules",
        "onnxruntime-web",
        "dist",
      );
      mkdirSync(dist, { recursive: true });
      writeFileSync(join(dist, "ort-wasm.wasm"), "duplicate-wasm");
      writeFileSync(join(dist, "ort-wasm-threaded.wasm"), "duplicate-wasm-threaded");
      writeFileSync(join(dist, "ort-web.node.js"), "module.exports = {}");

      expect(pruneOnnxRuntimeWebWasm(root)).toBe(2);
      expect(existsSync(join(dist, "ort-wasm.wasm"))).toBe(false);
      expect(existsSync(join(dist, "ort-wasm-threaded.wasm"))).toBe(false);
      expect(existsSync(join(dist, "ort-web.node.js"))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  relativeLinkTest("macOS ONNX ABI 别名改成相对 symlink，避免同一 dylib 存两份", () => {
    const root = mkdtempSync(join(tmpdir(), "creatoros-onnx-alias-"));
    try {
      const bin = join(
        root,
        "onnxruntime-node@1.27.0",
        "node_modules",
        "onnxruntime-node",
        "bin",
        "napi-v6",
        "darwin",
        "arm64",
      );
      mkdirSync(bin, { recursive: true });
      writeFileSync(join(bin, "libonnxruntime.1.27.0.dylib"), "same-binary");
      writeFileSync(join(bin, "libonnxruntime.1.dylib"), "same-binary");

      expect(dedupeIdenticalOnnxAliases(root, "darwin", "arm64")).toBe(1);
      const alias = join(bin, "libonnxruntime.1.dylib");
      expect(lstatSync(alias).isSymbolicLink()).toBe(true);
      expect(readlinkSync(alias)).toBe("libonnxruntime.1.27.0.dylib");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  relativeLinkTest("Playwright 顶层解析锚复用 .pnpm 真身", () => {
    const root = mkdtempSync(join(tmpdir(), "creatoros-package-anchor-"));
    try {
      const target = join(root, "node_modules", ".pnpm", "playwright@1", "node_modules", "playwright");
      const anchor = join(root, "frontend", "node_modules", "playwright");
      mkdirSync(target, { recursive: true });
      writeFileSync(join(target, "package.json"), "{}");

      linkPackageAnchor(target, anchor);

      expect(lstatSync(anchor).isSymbolicLink()).toBe(true);
      expect(realpathSync(anchor)).toBe(realpathSync(target));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("PDF 附件解析桌面运行时闭包", () => {
  it("按目标平台选择 canvas 原生包，不把开发机架构写死", () => {
    expect(canvasNativePackageFor("darwin", "arm64")).toBe(
      "@napi-rs/canvas-darwin-arm64",
    );
    expect(canvasNativePackageFor("win32", "x64")).toBe(
      "@napi-rs/canvas-win32-x64-msvc",
    );
    expect(canvasNativePackageFor("plan9", "x64")).toBeNull();
  });

  relativeLinkTest("macOS/Linux 从 pdf-parse 根 entry 带齐 canvas 与原生依赖并建立解析锚", () => {
    const { root, pnpm } = makeStore();
    try {
      const pdfEntry = "pdf-parse@2.4.5";
      const canvasEntry = "@napi-rs+canvas@0.1.80";
      const nativeEntry = "@napi-rs+canvas-darwin-arm64@0.1.80";
      const pdfDir = makeEntry(pnpm, pdfEntry, "pdf-parse", "pdf");
      const canvasDir = makeEntry(pnpm, canvasEntry, "@napi-rs/canvas", "canvas");
      const nativeDir = makeEntry(
        pnpm,
        nativeEntry,
        "@napi-rs/canvas-darwin-arm64",
        "native",
      );

      const linkDep = (entry, name, target) => {
        const link = join(pnpm, entry, "node_modules", ...name.split("/"));
        mkdirSync(dirname(link), { recursive: true });
        symlinkSync(relative(dirname(link), target), link, "dir");
      };
      linkDep(pdfEntry, "@napi-rs/canvas", canvasDir);
      linkDep(canvasEntry, "@napi-rs/canvas-darwin-arm64", nativeDir);

      expect(findPnpmEntryForPackage(pnpm, "pdf-parse")).toBe(pdfEntry);
      const runtimeRoot = join(root, "runtime");
      const result = materializeRuntimePackageClosure({
        srcPnpm: pnpm,
        runtimeRoot,
        packageName: "pdf-parse",
        targetPlatform: "darwin",
      });

      expect(result.closure).toEqual(new Set([pdfEntry, canvasEntry, nativeEntry]));
      const anchor = join(runtimeRoot, "frontend", "node_modules", "pdf-parse");
      expect(lstatSync(anchor).isSymbolicLink()).toBe(true);
      expect(readFileSync(join(anchor, "marker.txt"), "utf8")).toBe("pdf");
      const canvasAnchor = join(
        runtimeRoot,
        "frontend",
        "node_modules",
        "@napi-rs",
        "canvas",
      );
      const nativeAnchor = join(
        runtimeRoot,
        "frontend",
        "node_modules",
        "@napi-rs",
        "canvas-darwin-arm64",
      );
      expect(lstatSync(canvasAnchor).isSymbolicLink()).toBe(true);
      expect(lstatSync(nativeAnchor).isSymbolicLink()).toBe(true);
      expect(readFileSync(join(canvasAnchor, "marker.txt"), "utf8")).toBe("canvas");
      expect(readFileSync(join(nativeAnchor, "marker.txt"), "utf8")).toBe("native");
      expect(
        readFileSync(
          join(
            runtimeRoot,
            "node_modules",
            ".pnpm",
            nativeEntry,
            "node_modules",
            "@napi-rs",
            "canvas-darwin-arm64",
            "marker.txt",
          ),
          "utf8",
        ),
      ).toBe("native");
      expect(readFileSync(join(pdfDir, "marker.txt"), "utf8")).toBe("pdf");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("Windows 将 external 闭包物化为无 junction 的顶层真目录", () => {
    const { root, pnpm } = makeStore();
    try {
      const pdfEntry = "pdf-parse@2.4.5";
      const canvasEntry = "@napi-rs+canvas@0.1.80";
      const pdfDir = makeEntry(pnpm, pdfEntry, "pdf-parse", "pdf-win");
      const canvasDir = makeEntry(pnpm, canvasEntry, "@napi-rs/canvas", "canvas-win");
      const link = join(pnpm, pdfEntry, "node_modules", "@napi-rs", "canvas");
      mkdirSync(dirname(link), { recursive: true });
      directoryLink(canvasDir, link);

      const runtimeRoot = join(root, "runtime-win");
      materializeRuntimePackageClosure({
        srcPnpm: pnpm,
        runtimeRoot,
        packageName: "pdf-parse",
        targetPlatform: "win32",
      });

      const pdf = join(runtimeRoot, "frontend", "node_modules", "pdf-parse");
      const canvas = join(
        runtimeRoot,
        "frontend",
        "node_modules",
        "@napi-rs",
        "canvas",
      );
      expect(lstatSync(pdf).isSymbolicLink()).toBe(false);
      expect(lstatSync(canvas).isSymbolicLink()).toBe(false);
      expect(readFileSync(join(pdf, "marker.txt"), "utf8")).toBe("pdf-win");
      expect(readFileSync(join(canvas, "marker.txt"), "utf8")).toBe("canvas-win");
      expect(readFileSync(join(pdfDir, "marker.txt"), "utf8")).toBe("pdf-win");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});


describe("T-1435 Pi运行时完整复制与Windows归档", () => {
  for (const entry of ["@earendil-works+pi-coding_0123456789abcdef", "@earendil-works+pi-coding-agent@1.0.0_peers"]) {
    it(`Windows缩短或原目录${entry}均能在搬运后深导入`, async () => {
      const { root, pnpm } = makeStore();
      try {
        const pi = makeEntry(pnpm, entry, "@earendil-works/pi-coding-agent");
        const depEntry = "dep@1.0.0";
        const dep = makeEntry(pnpm, depEntry, "pi-fixture-dep");
        writeFileSync(join(dep, "index.js"), "module.exports = 'portable-pi';");
        mkdirSync(join(pi, "dist/core"), { recursive: true });
        writeFileSync(join(pi, "dist/core/sdk.js"), "module.exports = require('pi-fixture-dep');");
        directoryLink(dep, join(pnpm, entry, "node_modules/pi-fixture-dep"));
        const destPnpm = join(root, "runtime/node_modules/.pnpm");
        mkdirSync(destPnpm, { recursive: true });
        bundlePiEngine({ srcPnpm: pnpm, destPnpm, targetPlatform: "win32", buildOnly: true });
        const actual = join(destPnpm, "@earendil-works+pi-coding-agent@1.0.0/node_modules/@earendil-works/pi-coding-agent/dist/core/sdk.js");
        expect(existsSync(actual)).toBe(true);
        rmSync(join(root, "node_modules"), { recursive: true, force: true });
        const { createRequire } = await import("node:module");
        expect(createRequire(import.meta.url)(actual)).toBe("portable-pi");
      } finally { rmSync(root, { recursive: true, force: true }); }
    });
  }
  it("真正缺包仍拒绝残缺安装包", () => {
    const { root, pnpm } = makeStore();
    try {
      mkdirSync(pnpm, { recursive: true });
      const destPnpm = join(root, "dest");mkdirSync(destPnpm);
      expect(() => bundlePiEngine({ srcPnpm: pnpm, destPnpm, targetPlatform: "win32", buildOnly: true })).toThrow(/缺少必备 Pi/);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  it("Windows必须使用系统tar而非Git GNU tar处理盘符zip", () => {
    expect(workbenchArchiveExtractCommand("C:\\cache\\browser.zip", "C:\\runtime", "win32", "C:\\Windows").command).toBe("C:\\Windows\\System32\\tar.exe");
    expect(workbenchArchiveExtractCommand("/tmp/a.zip", "/tmp/b", "darwin").command).toBe("tar");
  });
});


describe("T-1435 Codex沙箱运行资源不误判递归安装包", () => {
  const pinned = JSON.parse(readFileSync(join(process.cwd(), "../ai-worker/package.json"), "utf8")).dependencies["@openai/codex"];
  const identity = { name: "@openai/codex", version: `${pinned}-win32-x64`, os: ["win32"], cpu: ["x64"] };
  const roots = ["frontend/node_modules/@openai/codex-win32-x64", "frontend/node_modules/@openai/codex/node_modules/@openai/codex", "frontend/.next/worker-packages/p0072"];
  const resource = "vendor/x86_64-pc-windows-msvc/codex-resources/codex-windows-sandbox-setup.exe";
  function fixture(root, pkg = roots[0], manifest = identity, asset = resource) {
    const base = join(root, pkg), path = join(base, asset);
    mkdirSync(dirname(path), { recursive: true });
    if (manifest !== null) writeFileSync(join(base, "package.json"), typeof manifest === "string" ? manifest : JSON.stringify(manifest));
    writeFileSync(path, "native-codex-runtime-fixture");
    if (/^frontend\/\.next\/worker-packages\/p[0-9]{4,}$/.test(pkg)) {
      const id=pkg.split("/").at(-1), alias="@openai/codex-win32-x64";
      const bytes=existsSync(join(base,"package.json")) ? readFileSync(join(base,"package.json")) : Buffer.alloc(0);
      writeFileSync(join(root,"frontend/worker-dependency-map.json"),JSON.stringify({schemaVersion:1,nodes:{[id]:{name:identity.name,version:identity.version,root:pkg,aliases:[alias],manifestSHA256:createHash("sha256").update(bytes).digest("hex")}},entries:{"frontend/runtime/execution-worker.cjs":{dependencies:{[alias]:id}}}}));
    }
    return path;
  }
  for (const pkg of roots) it(`保留真实身份的原生沙箱资源${pkg}`, () => {
    const root = mkdtempSync(join(tmpdir(), "codex-resource-"));
    try { fixture(root, pkg); expect(() => assertNoPackagedBuildArtifacts(root)).not.toThrow(); }
    finally { rmSync(root, { recursive: true, force: true }); }
  });
  for (const pkg of roots) for (const change of [{ name: "other" }, { version: "wrong-win32-x64" }, { os: ["linux"] }, { cpu: ["arm64"] }, { os: ["win32", "linux"] }, { cpu: ["x64", "arm64"] }, { os: { length: 1, 0: "win32" } }, { cpu: { length: 1, 0: "x64" } }, null, "broken-json"]) {
    it(`拒绝错误或缺失身份${pkg}/${JSON.stringify(change)}`, () => {
      const root = mkdtempSync(join(tmpdir(), "codex-resource-"));
      try { fixture(root, pkg, change === null || typeof change === "string" ? change : { ...identity, ...change }); expect(() => assertNoPackagedBuildArtifacts(root)).toThrow(/codex-windows-sandbox-setup/); }
      finally { rmSync(root, { recursive: true, force: true }); }
    });
  }
  for (const mode of ["missing", "broken", "schema", "root", "name", "version", "hash", "alias", "alias-object", "entry", "node", "raw-bytes", "symlink-map", "symlink-manifest"]) it.skipIf(!hasSymlinks && mode.startsWith("symlink-"))(`分层Codex拒绝无效图${mode}`, () => {
    const root=mkdtempSync(join(tmpdir(),"codex-scoped-graph-"));
    try {
      const pkg=roots[2];fixture(root,pkg);
      const mapPath=join(root,"frontend/worker-dependency-map.json"), graph=JSON.parse(readFileSync(mapPath,"utf8")), node=graph.nodes.p0072;
      if(mode==="schema")graph.schemaVersion="1";
      if(mode==="root")node.root="frontend/.next/worker-packages/p0073";
      if(mode==="name")node.name="other";
      if(mode==="version")node.version="old";
      if(mode==="hash")node.manifestSHA256="0".repeat(64);
      if(mode==="alias")node.aliases=["@openai/codex-linux-x64"];
      if(mode==="alias-object")node.aliases={0:"@openai/codex-win32-x64",length:1};
      if(mode==="entry")graph.entries["frontend/runtime/execution-worker.cjs"].dependencies["@openai/codex-win32-x64"]="p0073";
      if(mode==="node")delete graph.nodes.p0072;
      writeFileSync(mapPath,JSON.stringify(graph));
      if(mode==="missing")rmSync(mapPath);
      if(mode==="broken")writeFileSync(mapPath,"[");
      if(mode==="raw-bytes")writeFileSync(join(root,pkg,"package.json"),JSON.stringify(identity)+" ");
      if(mode==="symlink-map") { const saved=join(root,"map.saved.json");writeFileSync(saved,readFileSync(mapPath));rmSync(mapPath);symlinkSync(saved,mapPath); }
      if(mode==="symlink-manifest") {const file=join(root,pkg,"package.json"),saved=join(root,pkg,"saved.json");writeFileSync(saved,readFileSync(file));rmSync(file);symlinkSync(saved,file);}
      expect(()=>assertNoPackagedBuildArtifacts(root)).toThrow(/codex-windows-sandbox-setup/);
    } finally {rmSync(root,{recursive:true,force:true});}
  });
  for (const [pkg, asset] of [["frontend/cache", resource], ["frontend/.next/worker-packages/other/p0072", resource], ["frontend/.next/worker-packages/p072", resource], ["frontend/node_modules/@openai/codex-other", resource], [roots[0], "vendor/wrong/codex-resources/codex-windows-sandbox-setup.exe"]]) {
    it(`同名异处仍拦截${pkg}/${asset}`, () => {
      const root = mkdtempSync(join(tmpdir(), "codex-resource-"));
      try { fixture(root, pkg, identity, asset); expect(() => assertNoPackagedBuildArtifacts(root)).toThrow(/codex-windows-sandbox-setup/); }
      finally { rmSync(root, { recursive: true, force: true }); }
    });
  }
  for (const pkg of roots) for (const artifact of ["CreatorOS_1.2.0_x64-setup.exe", "CreatorOS.msi", "CreatorOS.dmg", "CreatorOS.app.tar.gz", "sidecar.tar.gz"]) it(`合法资源不能掩盖真正外层安装包${pkg}/${artifact}`, () => {
    const root = mkdtempSync(join(tmpdir(), "codex-resource-"));
    try { fixture(root, pkg); writeFileSync(join(root, artifact), "outer-installer"); expect(() => assertNoPackagedBuildArtifacts(root)).toThrow(artifact); }
    finally { rmSync(root, { recursive: true, force: true }); }
  });
});
