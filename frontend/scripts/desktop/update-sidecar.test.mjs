// @vitest-environment node
import { afterEach, expect, it } from "vitest";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync, inflateRawSync } from "node:zlib";
import { createStableSidecar, contentChunks } from "./update-sidecar.mjs";
import { assertNoAppleDoubleTarEntries, prunePortableMetadataFiles } from "./build-sidecar.mjs";
import { DOMAIN, MAGIC, digestTarball, verifySidecarEnvelope } from "./sign-sidecar.mjs";

const tarBin = process.platform === "win32" ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";
const roots = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
it("Rust 传输库共同向量跨不规则读块保持切点一致", () => {
  let seed = 123;
  const data = Buffer.alloc(6 * 1024 * 1024 + 17);
  for (let i = 0; i < data.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    data[i] = seed >>> 24;
  }
  const pieces = [data.subarray(0, 7001), data.subarray(7001, 1355987), data.subarray(1355987)];
  const chunks = [...contentChunks(pieces)];
  expect(chunks.map(c => c.length)).toEqual([1355986, 1232508, 1715903, 342952, 1568291, 75833]);
  expect(Buffer.concat(chunks).equals(data)).toBe(true);
});

it("内容切分服从逐字节协议，切点与读块大小无关", () => {
  const data = randomBytes(9 * 1024 * 1024);
  const gear = Array.from({ length: 256 }, (_, i) =>
    createHash("sha256").update(Buffer.from([i])).digest().readUInt32LE(0));
  const sizes = [];
  let h = 0, length = 0;
  for (const byte of data) {
    h = ((h << 1) + gear[byte]) >>> 0;
    length++;
    if (length === 4194304 || (length >= 262144 && !(h & (length < 1048576 ? 0x1fffff : 0x7ffff)))) {
      sizes.push(length);
      length = h = 0;
    }
  }
  if (length) sizes.push(length);
  const chunks = [...contentChunks(data)];
  expect(chunks.map(b => b.length)).toEqual(sizes);
  expect(Buffer.concat(chunks).equals(data)).toBe(true);
});

it("单 gzip 流兼容系统 tar 与单流解码，规范化时间并保留空目录、长文件名及软链", async () => {
  const root = mkdtempSync(join(tmpdir(), "sidecar-v1-"));
  roots.push(root);
  const src = join(root, "src");
  const dest = join(root, "dest");
  const deep = Array.from({length: 8}, (_, i) => "module with spaces-" + i + "-".repeat(17)).join("/");
  const file = deep + "/真实-" + "x".repeat(140);
  mkdirSync(join(src, deep), { recursive: true });
  mkdirSync(join(src, "empty"), { recursive: true });
  mkdirSync(dest);
  const content = randomBytes(5 * 1024 * 1024);
  writeFileSync(join(src, file), content, { mode: 0o755 });
  if (process.platform !== "win32") symlinkSync(file, join(src, "link"));
  const tarball = join(root, "sidecar.tar.gz");
  await createStableSidecar({sourceDir: src, tarball, tarBin});
  const first = readFileSync(tarball);
  expect(inflateRawSync(first.subarray(10)).equals(gunzipSync(first))).toBe(true);
  utimesSync(join(src, file), 123456, 123456);
  await createStableSidecar({sourceDir: src, tarball, tarBin});
  expect(readFileSync(tarball).equals(first)).toBe(true);
  execFileSync(tarBin, ["-xzf", tarball, "-C", dest], { env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot } });
  expect(readFileSync(join(dest, file)).equals(content)).toBe(true);
  expect(statSync(join(dest, "empty")).isDirectory()).toBe(true);
  if (process.platform !== "win32") {
    expect(statSync(join(dest, file)).mode & 0o111).toBe(0o111);
    expect(readlinkSync(join(dest, "link"))).toBe(file);
  }
});

it("沿用 AppleDouble 清理和最终归档校验，既有 104 字节签名绑定稳定归档", async () => {
  const root = mkdtempSync(join(tmpdir(), "sidecar-validation-"));
  roots.push(root);
  const sourceDir = join(root, "source");
  const tarball = join(root, "sidecar.tar.gz");
  mkdirSync(sourceDir);
  writeFileSync(join(sourceDir, "app.js"), "export default 1");
  writeFileSync(join(sourceDir, "._app.js"), "元数据夹具");
  writeFileSync(join(sourceDir, ".DS_Store"), "Finder 夹具");
  await createStableSidecar({sourceDir, tarball, tarBin});
  expect(() => assertNoAppleDoubleTarEntries(tarball, tarBin)).toThrow(/AppleDouble/);
  expect(prunePortableMetadataFiles(sourceDir).sort()).toEqual([".DS_Store", "._app.js"]);
  await createStableSidecar({sourceDir, tarball, tarBin});
  expect(() => assertNoAppleDoubleTarEntries(tarball, tarBin)).not.toThrow();
  const keys = generateKeyPairSync("ed25519");
  const hash = digestTarball(tarball);
  const signature = sign(null, Buffer.concat([DOMAIN, hash]), keys.privateKey);
  const envelope = Buffer.concat([MAGIC, hash, signature]);
  expect(envelope.length).toBe(104);
  expect(verifySidecarEnvelope(envelope, hash, keys.publicKey)).toBe(true);
  writeFileSync(join(sourceDir, "app.js"), "export default 2");
  await createStableSidecar({sourceDir, tarball, tarBin});
  expect(() => verifySidecarEnvelope(envelope, digestTarball(tarball), keys.publicKey)).toThrow(/签名/);
});

if (process.platform === "darwin") {
  it("保留 macOS 已签名 Mach-O 的原始内容和严格验签结果", async () => {
    const root = mkdtempSync(join(tmpdir(), "sidecar-signed-"));
    roots.push(root);
    const sourceDir = join(root, "source");
    const restored = join(root, "restored");
    const tarball = join(root, "sidecar.tar.gz");
    const env = { PATH: "/usr/bin:/bin", COPYFILE_DISABLE: "1" };
    mkdirSync(sourceDir);
    mkdirSync(restored);
    const source = join(sourceDir, "signed");
    const copy = join(restored, "signed");
    copyFileSync("/usr/bin/true", source);
    execFileSync("/usr/bin/codesign", ["--verify", "--strict", "--deep", source], {env});
    await createStableSidecar({sourceDir, tarball, tarBin: "/usr/bin/tar"});
    execFileSync("/usr/bin/tar", ["-xzf", tarball, "-C", restored], {env});
    execFileSync("/usr/bin/codesign", ["--verify", "--strict", "--deep", copy], {env});
    expect(readFileSync(copy).equals(readFileSync(source))).toBe(true);
  });
}

// 本地预览不保证整个 server.app 已签。默认对照命令只验证字节一致和 codesign 状态不变。
// 验收正式包时设置 CREATOROS_VERIFY_INSTALLED_SIGNATURE=1，强制要求两次验签成功。
const strictSigning = process.env.CREATOROS_VERIFY_INSTALLED_SIGNATURE === "1";
if ((strictSigning || process.env.CREATOROS_UPDATE_SAMPLE === "1") && process.platform === "darwin") {
  it("已安装资源中的 server.app 重打前后比对字节与 codesign 结果", async () => {
    const root = mkdtempSync(join(tmpdir(), "sidecar-codesign-"));
    roots.push(root);
    const sourceDir = join(root, "original");
    const restored = join(root, "restored");
    const tarball = join(root, "sidecar.tar.gz");
    const installed = "/Applications/CreatorOS.app/Contents/Resources/sidecar.tar.gz";
    const env = { PATH: "/usr/bin:/bin", COPYFILE_DISABLE: "1" };
    function extractAndVerify(path, dest) {
      mkdirSync(dest);
      execFileSync("/usr/bin/tar", ["-xzf", path, "-C", dest, "./server.app"], {env});
      const app = join(dest, "server.app");
      const result = spawnSync("/usr/bin/codesign", ["--verify", "--strict", "--deep", app], {env, encoding: "utf8"});
      if (result.error || result.status === null) throw Error("codesign 无法执行");
      return { status: result.status, reason: result.stderr.replaceAll(app, "server.app").trim(),
        bytes: readFileSync(join(app, "Contents/MacOS/creatoros-server")) };
    }
    const original = extractAndVerify(installed, sourceDir);
    await createStableSidecar({sourceDir, tarball, tarBin: "/usr/bin/tar"});
    assertNoAppleDoubleTarEntries(tarball, "/usr/bin/tar");
    const copy = extractAndVerify(tarball, restored);
    console.log(JSON.stringify({ originalStatus: original.status, restoredStatus: copy.status,
      originalReason: original.reason, bytes: original.bytes.length, identical: copy.bytes.equals(original.bytes) }));
    expect(copy.bytes.equals(original.bytes)).toBe(true);
    expect(copy.status).toBe(original.status);
    expect(copy.reason).toBe(original.reason);
    if (strictSigning) {
      expect(original.status).toBe(0);
      expect(copy.status).toBe(0);
    }
  }, 120000);
}
