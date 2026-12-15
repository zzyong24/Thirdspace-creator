// @vitest-environment node
import { afterEach, describe, expect, it } from "vitest";
import { createHash, generateKeyPairSync, randomBytes, sign, verify } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { execFileSync } from "node:child_process";
import { createGunzip, gzipSync } from "node:zlib";
import { generateUpdateBundle } from "./update-bundle.mjs";
import { createStableSidecar, contentChunks } from "./update-sidecar.mjs";
import { readBundleOptions } from "./update-bundle-cli.mjs";

const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const base64 = bytes => Buffer.from(bytes).toString("base64");
const roots = [];
function temp() {
  const root = mkdtempSync(join(tmpdir(), "t1505-"));
  roots.push(root);
  return root;
}
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

// 与 Tauri 2 / minisign-verify 的 ED 预哈希及可信注释签名格式互通。私钥仅在测试进程内。
function fixture({source = randomBytes(800000), binary, target = "windows-x86_64"} = {}) {
  const root = temp();
  const keys = generateKeyPairSync("ed25519");
  const release = generateKeyPairSync("ed25519");
  const keyId = randomBytes(8);
  const pub = keys.publicKey.export({ type: "spki", format: "der" }).subarray(-32);
  const pubLine = base64(Buffer.concat([Buffer.from("Ed"), keyId, pub]));
  const updaterPublicKey = base64("untrusted comment: test\n" + pubLine + "\n");
  const payload = binary ?? Buffer.concat([Buffer.from("MZfixture"), source, randomBytes(16)]);
  const artifact = join(root, target.startsWith("windows") ? "Test-setup.exe" : "Test.app.tar.gz");
  const sidecar = join(root, "sidecar.tar.gz");
  const dataSig = sign(null, createHash("blake2b512").update(payload).digest(), keys.privateKey);
  const comment = "timestamp:1000";
  const globalSig = sign(null, Buffer.concat([dataSig, Buffer.from(comment)]), keys.privateKey);
  const packet = base64(Buffer.concat([Buffer.from("ED"), keyId, dataSig]));
  const sig = base64(["untrusted comment: test", packet, "trusted comment: " + comment, base64(globalSig), ""].join("\n"));
  writeFileSync(sidecar, source);
  writeFileSync(artifact, payload);
  writeFileSync(artifact + ".sig", sig + "\n");
  const args = {
    target, artifact, sidecar, updaterPublicKey, outDir: join(root, "out"), version: "1.2.3",
    packageRef: "test-brand", appIdentifier: "cloud.example.desktop", expectedChannelRef: "test.brand",
    packageUpdateOrigin: "https://updates.example.com", channel: "stable", notes: "创作更稳定",
    signPayload: data => sign(null, data, release.privateKey),
  };
  return { args, sig, payload, release };
}

function object(bundle, spec) {
  const bytes = readFileSync(join(dirname(bundle.latestPath), "objects", spec.sha256));
  expect(sha(bytes)).toBe(spec.sha256);
  expect(bytes.byteLength).toBe(spec.size);
  return bytes;
}

// 独立消费发布端的二进制指令并实际计量跨版下载量。
function reconstruct(bundle, previous) {
  const { recipe, chunks } = bundle.payload.delta;
  const data = object(bundle, recipe);
  const cache = new Map([...contentChunks(previous)].map(b => [sha(b), b]));
  let downloaded = data.length;
  const source = Buffer.concat(chunks.map(c => {
    if (!cache.has(c.sha256)) {
      cache.set(c.sha256, object(bundle, c));
      downloaded += c.size;
    }
    return cache.get(c.sha256);
  }));
  expect(data.subarray(0, 8).toString("ascii")).toBe("COSDLT1\0");
  const result = [];
  for (let i = 8; i < data.length; ) {
    const type = data[i++];
    if (type === 0) {
      const bytes = data.readUInt32LE(i);
      i += 4;
      if (!bytes || i + bytes > data.length) throw Error("原文长度非法");
      result.push(data.subarray(i, i + bytes));
      i += bytes;
    } else if (type === 1) {
      const offset = data.readUInt32LE(i);
      const bytes = data.readUInt32LE(i + 4);
      i += 8;
      if (!bytes || offset + bytes > source.length) throw Error("复制范围非法");
      result.push(source.subarray(offset, offset + bytes));
    } else throw Error("未知指令");
  }
  return { downloaded, bytes: Buffer.concat(result) };
}

describe("签名更新制品", () => {
  it("生成双签名完整包和增量内容块，绑定身份，原始字节可复现", () => {
    const { args, sig, payload, release } = fixture();
    const result = generateUpdateBundle(args);
    const { latestPath, manifest } = result;
    const dir = "updates/v2/packages/test-brand/stable/windows-x86_64";
    expect(latestPath).toBe(join(args.outDir, dir, "latest.json"));
    const firstFile = readFileSync(latestPath, "utf8");
    expect(JSON.parse(firstFile)).toEqual(manifest);
    const raw = Buffer.from(manifest.creatoros.payload, "base64");
    expect(verify(null, Buffer.concat([Buffer.from("CreatorOS/desktop-update/v1\0"), raw]),
      release.publicKey, Buffer.from(manifest.creatoros.signature, "base64"))).toBe(true);
    expect(JSON.parse(raw)).toEqual({
      schema: 1, packageRef: args.packageRef, appIdentifier: args.appIdentifier,
      expectedChannelRef: args.expectedChannelRef, channel: args.channel, version: args.version,
      target: args.target, notes: args.notes, signature: sig,
      full: { sha256: sha(payload), size: payload.length }, delta: result.payload.delta,
    });
    expect(manifest.url).toBe(args.packageUpdateOrigin + "/" + dir + "/objects/" + sha(payload));
    expect(manifest.signature).toBe(sig);
    expect(object(result, result.payload.full).equals(payload)).toBe(true);
    const replay = reconstruct(result, readFileSync(args.sidecar));
    expect(replay.bytes.equals(payload)).toBe(true);
    expect(replay.downloaded).toBeLessThan(512);
    generateUpdateBundle(args);
    expect(readFileSync(latestPath, "utf8")).toBe(firstFile);
    const other = generateUpdateBundle({...args, channel: "preview"});
    expect(other.latestPath).not.toBe(latestPath);
    expect(readFileSync(latestPath, "utf8")).toBe(firstFile);
  });

  it.each(["windows-x86_64", "darwin-aarch64"])("两代资源有插入与局部变更，%s 复用原安装资源重建完整签名制品", async target => {
    const sourceDir = temp();
    const runtime = join(sourceDir, "runtime");
    mkdirSync(runtime);
    const stable = createHash("shake256", {outputLength: 10 * 1024 * 1024}).update("t1505-cross-version").digest();
    writeFileSync(join(runtime, "main"), stable);
    const path = join(sourceDir, "sidecar.tar.gz");
    await createStableSidecar({ sourceDir: runtime, tarball: path });
    const previous = readFileSync(path);
    writeFileSync(join(runtime, "extra"), Buffer.from("版本插入的新文件"));
    writeFileSync(join(runtime, "main"), Buffer.concat([Buffer.from("new"), stable]));
    await createStableSidecar({ sourceDir: runtime, tarball: path });
    const source = readFileSync(path);
    expect(sha(source)).not.toEqual(sha(previous));
    const wrapped = Buffer.concat([Buffer.alloc(1107), source, Buffer.alloc(900)]);
    const binary = target === "windows-x86_64" ? Buffer.concat([Buffer.from("MZ"), wrapped]) : gzipSync(wrapped);
    const { args } = fixture({ source, binary, target });
    const bundle = generateUpdateBundle(args);
    const {downloaded, bytes} = reconstruct(bundle, previous);
    expect(bytes.equals(binary)).toBe(true);
    expect(downloaded).toBeLessThan(binary.length * 0.8);
  });

  it("没有可复用字节时仅保留完整包", () => {
    const { args } = fixture({binary: Buffer.from("MZonly")});
    const result = generateUpdateBundle(args);
    expect(result.payload.delta).toBeNull();
    expect(readdirSync(join(dirname(result.latestPath), "objects"))).toEqual([result.payload.full.sha256]);
  });

  it.each([
    ["packageRef", "../outside"], ["channel", "test/foo"], ["appIdentifier", "a/long.id"],
    ["expectedChannelRef", "x\nnew"], ["target", "linux-x64"], ["version", "1.0"],
    ["version", "1.02.3"], ["packageUpdateOrigin", "http://wrong.example"],
    ["packageUpdateOrigin", "https://localhost"], ["packageUpdateOrigin", "https://[::1]"],
    ["packageUpdateOrigin", "https://u@valid.example"], ["packageUpdateOrigin", "https://a.example:9000"],
    ["packageUpdateOrigin", "https://ok.example/dir"], ["artifact", "test.dmg"],
  ])("拒绝不可信的 %s = %s", (key, value) => {
    const { args } = fixture({source: Buffer.from("data")});
    expect(() => generateUpdateBundle({...args, [key]: value})).toThrow();
    expect(existsSync(args.outDir)).toBe(false);
  });

  it("坏签名、损坏内容及签名进程失败都不改变既有最新版本", () => {
    const { args, sig, payload } = fixture();
    const initial = generateUpdateBundle(args);
    const current = readFileSync(initial.latestPath);
    const update = { ...args, version: "1.2.4" };
    writeFileSync(args.artifact + ".sig", "bad");
    expect(() => generateUpdateBundle(update)).toThrow(/签名/);
    writeFileSync(args.artifact + ".sig", sig);
    writeFileSync(args.artifact, Buffer.concat([payload, Buffer.from("extra")]));
    expect(() => generateUpdateBundle(update)).toThrow(/签名/);
    writeFileSync(args.artifact, payload);
    expect(() => generateUpdateBundle({...update, signPayload: () => Buffer.alloc(8)})).toThrow(/签名/);
    expect(readFileSync(initial.latestPath).equals(current)).toBe(true);
    truncateSync(args.artifact, 2147483648);
    expect(() => generateUpdateBundle(update)).toThrow(/大小|字节/);
    expect(readFileSync(initial.latestPath).equals(current)).toBe(true);
  });

  it("命令行读取官方与渠道编译身份，禁止 URL 或密钥从参数注入", () => {
    const args = ["--target", "macos-aarch64", "--out", "build", "--artifact", "CreatorOS.app.tar.gz"];
    const official = readBundleOptions(args);
    expect(official).toMatchObject({
      packageRef: "creatoros-official", expectedChannelRef: "official", target: "darwin-aarch64",
      appIdentifier: "cloud.aitongban.creatoros", channel: "stable",
      packageUpdateOrigin: "https://creatoros.aitongban.cloud",
    });
    const manifestPath = "branding/packages/zhisu-ai/package.json";
    const expected = JSON.parse(readFileSync(manifestPath, "utf8"));
    const channel = readBundleOptions([...args.slice(0, -1), expected.displayName + ".app.tar.gz", "--manifest", manifestPath]);
    expect(channel.packageRef).toBe(expected.packageRef);
    expect(channel.expectedChannelRef).toBe(expected.expectedChannelRef);
    expect(channel.packageUpdateOrigin).toBe(expected.updates.packageUpdateOrigin);
    expect(() => readBundleOptions([...args, "--key", "no"])).toThrow();
    expect(() => readBundleOptions([...args, "--origin", "https://bad.example"])).toThrow();
  });

  it("CLI 防止将旧版本安装器、其他品牌或非当前平台制品签为更新", () => {
    // 保留 sidecar 原字节供首轮增量复用，避免 NSIS 二次压缩。
    const config = JSON.parse(readFileSync("src-tauri/tauri.windows.conf.json", "utf8"));
    expect(config.bundle.windows.nsis.compression).toBe("none");
    const windows = ["--target", "windows-x86_64", "--out", "out", "--artifact"];
    expect(() => readBundleOptions([...windows, "CreatorOS_0.0.0_x64-setup.exe"])).toThrow();
    expect(() => readBundleOptions([...windows, "CreatorOS.app.tar.gz"])).toThrow();
    const mac = ["--target", "darwin-aarch64", "--out", "out", "--artifact", "CreatorOS.app.tar.gz"];
    expect(() => readBundleOptions([...mac, "--manifest", "branding/packages/zhisu-ai/package.json"])).toThrow();
    const {version} = readBundleOptions(mac);
    expect(readBundleOptions([...windows, "CreatorOS_" + version + "_x64-setup.exe"]).target).toBe("windows-x86_64");
    const root = temp();
    const brand = "测试 渠道";
    const brandFile = join(root, "package.json");
    const existing = "branding/packages/zhisu-ai/";
    const example = JSON.parse(readFileSync(existing + "package.json", "utf8"));
    writeFileSync(brandFile, JSON.stringify({...example, displayName: brand}));
    writeFileSync(join(root, "identity.lock.json"), readFileSync(existing + "identity.lock.json"));
    const channel = ["--manifest", brandFile];
    expect(readBundleOptions([...mac.slice(0, -1), brand + ".app.tar.gz", ...channel]).packageRef).toBe(example.packageRef);
    expect(readBundleOptions([...windows, brand + "_" + version + "_x64-setup.exe", ...channel]).packageRef).toBe(example.packageRef);
  });

  it("可信注释签名、密钥指纹及内容对象被换掉均不发布", () => {
    const {args, sig} = fixture();
    const first = generateUpdateBundle(args);
    const prior = readFileSync(first.latestPath);
    const next = {...args, notes: "新说明"};
    writeFileSync(args.artifact + ".sig", base64(Buffer.from(sig, "base64").toString().replace("1000", "2000")));
    expect(() => generateUpdateBundle(next)).toThrow(/签名/);
    writeFileSync(args.artifact + ".sig", sig);
    expect(() => generateUpdateBundle({...next, updaterPublicKey: fixture().args.updaterPublicKey})).toThrow(/签名/);
    const chunk = first.payload.delta.chunks[0];
    writeFileSync(join(dirname(first.latestPath), "objects", chunk.sha256), Buffer.from("damaged"));
    expect(() => generateUpdateBundle(next)).toThrow(/校验失败/);
    expect(readFileSync(first.latestPath).equals(prior)).toBe(true);
  });
});

// 手动复验：CREATOROS_UPDATE_SAMPLE=1 pnpm --dir frontend exec vitest run
// scripts/desktop/update-bundle.test.mjs -t 已安装资源 --maxWorkers=1 --retry=0 --silent=false
// 仅取离线程序归档前 96 MiB 解压字节，按固定大小写入临时样本，不解析路径或执行样本。
// 两种外壳均为夹具（macOS 用系统 tar 真实压缩），不表示真机安装或更新验收通过。
if (process.env.CREATOROS_UPDATE_SAMPLE === "1") {
  it("已安装资源生成两版并实测增量传输量", async () => {
    const root = temp();
    const runtime = join(root, "sample");
    mkdirSync(runtime);
    const limit = 96 * 1024 * 1024;
    const input = createReadStream("/Applications/CreatorOS.app/Contents/Resources/sidecar.tar.gz");
    const stream = input.pipe(createGunzip());
    input.once("error", (error) => stream.destroy(error));
    let sampled = 0;
    const sampleHash = createHash("sha256");
    try {
      for await (const data of stream) {
        const bytes = data.subarray(0, limit - sampled);
        sampleHash.update(bytes);
        writeFileSync(join(runtime, "runtime.bin"), bytes, { flag: "a" });
        sampled += bytes.length;
        if (sampled === limit) break;
      }
    } finally {
      input.destroy();
    }
    expect(sampled).toBe(limit);
    const app = join(root, "Test.app", "Contents");
    mkdirSync(join(app, "Resources"), {recursive: true});
    writeFileSync(join(app, "sample.bin"),
      createHash("shake256", { outputLength: 2 * 1024 * 1024 }).update("fixture").digest());
    const tarball = join(app, "Resources", "sidecar.tar.gz");
    writeFileSync(join(runtime, "app.js"), "export const version = 1;");
    await createStableSidecar({ sourceDir: runtime, tarball });
    const previous = readFileSync(tarball);
    writeFileSync(join(runtime, "app.js"), "export const version = 2;");
    writeFileSync(join(runtime, "feature.js"), "export const autoUpdate = true;");
    await createStableSidecar({ sourceDir: runtime, tarball });
    const source = readFileSync(tarball);
    const metadata = { sampleBytes: sampled, sampleSha256: sampleHash.digest("hex"),
      previousBytes: previous.length, currentBytes: source.length };
    for (const target of ["darwin-aarch64", "windows-x86_64"]) {
      const binary = target.startsWith("darwin") ? execFileSync("tar", ["-czf", "-", "-C", root, "Test.app"], {
        maxBuffer: 128 * 1024 * 1024, env: { PATH: process.env.PATH, COPYFILE_DISABLE: "1" },
      }) : Buffer.concat([Buffer.from("MZ"), readFileSync(join(app, "sample.bin")), source]);
      const { args } = fixture({ target, binary, source });
      const started = performance.now();
      const result = generateUpdateBundle(args);
      const buildMs = Math.round(performance.now() - started);
      const { downloaded, bytes } = reconstruct(result, previous);
      expect(bytes.equals(binary)).toBe(true);
      expect(downloaded).toBeLessThan(binary.length);
      console.log(JSON.stringify({ ...metadata, target, fullBytes: binary.length,
        chunks: result.payload.delta.chunks.length, recipeBytes: result.payload.delta.recipe.size,
        manifestBytes: readFileSync(result.latestPath).length,
        downloadedBytes: downloaded, savedPercent: Number((100 - 100 * downloaded / binary.length).toFixed(2)),
        buildMs, replayMatches: true }));
    }
  }, 120000);
}

it("在独立 Tauri 签名通过后才检查实际归档，归档不完整时不生成清单", () => {
  const {args,payload} = fixture();
  let visited = 0;
  const options = {...args, verifyArtifact(snapshot) {
    visited++;
    expect(snapshot).not.toBe(args.artifact);
    expect(readFileSync(snapshot).equals(payload)).toBe(true);
    throw Error("归档不完整");
  }};
  expect(() => generateUpdateBundle(options)).toThrow("归档不完整");
  expect(visited).toBe(1);
  expect(readdirSync(args.outDir,{recursive:true})).not.toContainEqual(expect.stringMatching(/latest\.json$/));
  writeFileSync(args.artifact, Buffer.concat([payload,Buffer.from("corrupted")]));
  expect(() => generateUpdateBundle(options)).toThrow(/签名/);
  expect(visited).toBe(1);
});
