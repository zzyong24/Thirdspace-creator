// @vitest-environment node
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, randomBytes, sign, verify } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { test } from "vitest";
import { fileURLToPath } from "node:url";
import { constants, crc32, deflateRawSync, gunzipSync, inflateRawSync } from "node:zlib";
import { verifyIndex } from "./desktop-update-blocks.mjs";
import { assemble, writePart } from "./desktop-update-release.mjs";
import { buildUpdate, mergeUpdates, officialIdentity as identity } from "./desktop-update.mjs";
import { packStream, readBlocks } from "./sidecar-blocks.mjs";

const target = "windows-x86_64";
const version = "1.3.2";
const purpose = Buffer.from("CreatorOS/desktop-update-blocks/v1\0");
const schema = "creatoros-desktop-blocks/v1";
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const summary = (bytes) => ({ size: bytes.length, sha256: digest(bytes) });
const indexed = (bytes) => bytes.length > 1024 ? summary(bytes) : { ...summary(bytes), inline: bytes.toString("base64") };
const json = (file) => JSON.parse(readFileSync(file));

// 以独立的 zlib 流构建可解压样例，故意跨过 65535 字节和常见扫描窗口边缘。
function segments() {
  const header = Buffer.from("1f8b0800000000000003", "hex");
  const plain = randomBytes(164000);
  const sync = deflateRawSync(plain, { finishFlush: constants.Z_FULL_FLUSH });
  const footer = Buffer.alloc(8);
  footer.writeUInt32LE(crc32(plain));
  footer.writeUInt32LE(plain.length, 4);
  const blocks = [
    Buffer.concat([header, sync, Buffer.from("000000ffff", "hex")]),
    Buffer.concat([deflateRawSync(Buffer.alloc(0)), footer]),
  ];
  assert.deepEqual(gunzipSync(Buffer.concat(blocks)), plain);
  return blocks;
}

function fixture(t, os = target) {
  const work = mkdtempSync(join(tmpdir(), "creatoros-delta-"));
  t.onTestFinished(() => rmSync(work, { recursive: true, force: true }));
  const { privateKey: key, publicKey: root } = generateKeyPairSync("ed25519");
  const folder = join(work, "bundle");
  mkdirSync(folder);
  const input = join(work, "input");
  const output = join(work, "output");
  const name = os + (os.startsWith("darwin-") ? ".app.tar.gz" : "-setup.exe");
  const file = join(folder, name);
  writeFileSync(file + ".sig", Buffer.from("test updater signature").toString("base64"));
  const sidecar = join(folder, "sidecar.tar.gz");
  const blocks = segments();
  const bytes = Buffer.concat(blocks);
  writeFileSync(sidecar, bytes);
  const prefix = Buffer.alloc(1024 * 1024 - 4, 12);
  bytes.copy(prefix, 0, 0, 32);
  const artifact = Buffer.concat([prefix, bytes, Buffer.from("footer")]);
  writeFileSync(file, artifact);
  const part = { key, root, identity, folder, target: os, version, out: input, sidecar };
  const merge = { root, identity, input, output, targets: [os] };
  const entry = join(input, "entry-" + os + ".json");
  const relative = join("desktop", version, name);
  const index = join(input, relative + ".blocks");
  return { part, merge, blocks, file, artifact, entry, index, relative, prefix };
}

function envelope(data, key, scope = purpose) {
  const payload = Buffer.from(JSON.stringify(data));
  return {
    payload: payload.toString("base64"),
    signature: sign(null, Buffer.concat([scope, payload]), key).toString("base64"),
  };
}

test("Windows 按最终安装器实际字节定位索引，保留旧版平台签名并在无私钥合并端读回", (t) => {
  const { part, merge, blocks, artifact, entry, index, relative, prefix } = fixture(t);
  const legacy = buildUpdate(part);
  writePart(part);
  const signed = json(entry);
  assert.ok(signed.delta, "缺少独立签名的增量索引");
  const { delta, ...unchanged } = signed;
  assert.deepEqual(unchanged, legacy);
  const payload = Buffer.from(delta.payload, "base64");
  assert.ok(verify(null, Buffer.concat([purpose, payload]), part.root, Buffer.from(delta.signature, "base64")));
  assert.deepEqual(JSON.parse(payload), { schema, artifactSha256: digest(artifact), ...summary(readFileSync(index)) });
  assert.deepEqual(json(index), { offset: prefix.length, blocks: blocks.map(indexed) });
  assemble(merge);
  const latest = json(join(merge.output, "latest.json"));
  assert.deepEqual(latest.desktop.platforms[target], signed);
  assert.deepEqual(readFileSync(join(merge.output, relative)), artifact);
  assert.deepEqual(readFileSync(join(merge.output, relative + ".blocks")), readFileSync(index));
});

test("2 MiB 索引预算按小块优先，保留原有顺序和所有未内嵌的大块", (t) => {
  const { part, merge, file, index } = fixture(t);
  const end = Buffer.from("0000ffff000000ffff", "hex");
  const block = (size) => Buffer.concat([Buffer.alloc(size - end.length, 7), end]);
  const boundary = block(1024);
  const tail = [block(1025), block(101), block(23), Buffer.from("tail")];
  const blocks = [...Array(1800).fill(boundary), ...tail];
  const bytes = Buffer.concat(blocks);
  writeFileSync(part.sidecar, bytes);
  writeFileSync(file, Buffer.concat([Buffer.from("head"), bytes]));
  writePart(part);
  const rows = json(index).blocks;
  const length = readFileSync(index).length;
  assert.equal(rows.length, blocks.length);
  assert.deepEqual(rows.slice(-tail.length), tail.map(indexed));
  const firstPlain = rows.findIndex((row) => row.inline === undefined);
  assert.ok(firstPlain > 0 && firstPlain < 1800);
  assert.deepEqual(rows[firstPlain - 1], indexed(boundary));
  assert.deepEqual(rows[firstPlain], summary(boundary));
  assert.ok(length <= 2 * 1024 ** 2);
  const cost = JSON.stringify(indexed(boundary)).length - JSON.stringify(summary(boundary)).length;
  assert.ok(length + cost > 2 * 1024 ** 2);
  assemble(merge);
});

test("兼容无 inline 的旧索引，拒绝错误字节、非标准编码、超长与未知字段", (t) => {
  const { part, merge, index, entry, artifact, blocks, prefix } = fixture(t);
  writePart(part);
  const original = json(entry);
  const [large, tiny] = blocks.map(indexed);
  const signRows = (rows) => {
    const bytes = Buffer.from(JSON.stringify({ offset: prefix.length, blocks: rows }));
    const delta = envelope({ schema, artifactSha256: digest(artifact), ...summary(bytes) }, part.key);
    writeFileSync(index, bytes);
    writeFileSync(entry, JSON.stringify({ ...original, delta }));
  };
  signRows(blocks.map(summary));
  assemble({ ...merge, output: merge.output + "-legacy" });
  signRows([large, tiny]);
  assemble({ ...merge, output: merge.output + "-inline" });
  for (const inline of [null, 0, "", tiny.inline.trimEnd() + " ", tiny.inline.replace(/=+$/, ""),
    Buffer.alloc(tiny.size, 42).toString("base64")]) {
    signRows([large, { ...tiny, inline }]);
    assert.throws(() => assemble(merge));
    assert.equal(existsSync(merge.output), false);
  }
  signRows([large, { ...tiny, url: "https://example.com" }]);
  assert.throws(() => assemble(merge));
  const over = blocks[0].subarray(0, 1025);
  signRows([{ ...summary(over), inline: over.toString("base64") }]);
  assert.throws(() => assemble(merge));
});

test("旧包、索引原料不匹配或缺失时只生成原有完整包", (t) => {
  for (const change of ["omitted", "missing", "too-large", "mismatch", "legacy"]) {
    const { part, merge, entry, file, index, blocks, artifact, prefix } = fixture(t);
    if (change === "omitted") delete part.sidecar;
    if (change === "missing") rmSync(part.sidecar);
    if (change === "too-large") writeFileSync(part.sidecar, Buffer.alloc(2 * 1024 ** 2 + 1));
    if (change === "mismatch") {
      artifact[prefix.length + blocks[0].length] ^= 1;
      writeFileSync(file, artifact);
    }
    if (change === "legacy") {
      writeFileSync(part.sidecar, "legacy");
      writeFileSync(file, "before legacy after");
    }
    writePart(part);
    assert.deepEqual(json(entry), buildUpdate(part));
    assert.equal(existsSync(index), false);
    assemble(merge);
    assert.equal(json(join(merge.output, "latest.json")).desktop.platforms[target].delta, undefined);
  }
});

test("合并拒绝伪造、跨制品、跨用途签名、非规范字段或越界描述", (t) => {
  const { part, merge } = fixture(t);
  const entry = buildUpdate(part);
  const data = { schema, artifactSha256: JSON.parse(Buffer.from(entry.payload, "base64")).sha256,
    sha256: "a".repeat(64), size: 100 };
  const good = envelope(data, part.key);
  const invalid = [
    null, { ...good, url: "https://example.com" }, { ...good, payload: good.payload + " " },
    { ...good, signature: good.signature + "\n" },
    envelope(data, part.key, Buffer.from("creatoros-desktop-update/v1\0")),
    envelope(data, generateKeyPairSync("ed25519").privateKey),
    ...[{ schema: "unknown" }, { artifactSha256: "a".repeat(64) }, { sha256: "A".repeat(64) },
      { size: 0 }, { size: 1.5 }, { size: 2 * 1024 ** 2 + 1 }, { other: true }]
      .map((patch) => envelope({ ...data, ...patch }, part.key)),
  ];
  for (const delta of invalid) assert.throws(() => mergeUpdates([{ ...entry, delta }], merge));
  assert.throws(() => mergeUpdates([{ ...entry, padding: "超".repeat(22000) }], merge), /清单超限/);
});

test("合并不丢附件，独立检查签名索引的边界、长度及具体区间", (t) => {
  const { part, merge, index, entry, artifact, blocks, prefix } = fixture(t);
  writePart(part);
  const original = json(entry);
  const valid = { offset: prefix.length, blocks: blocks.map(summary) };
  const refused = () => {
    assert.throws(() => assemble(merge));
    assert.equal(existsSync(merge.output), false);
  };
  rmSync(index, { force: true });
  refused();
  writeFileSync(index, "damaged");
  refused();
  writeFileSync(entry, JSON.stringify(buildUpdate(part)));
  refused();
  for (const patch of [
    { offset: -1 }, { offset: 12.1 }, { offset: prefix.length + 1 }, { offset: Number.MAX_SAFE_INTEGER },
    { blocks: [] }, { blocks: Array(16385).fill(valid.blocks[0]) }, { url: "extra" },
    { blocks: [{ ...valid.blocks[0], size: 0 }] }, { blocks: [{ ...valid.blocks[0], size: 2 * 1024 ** 2 + 1 }] },
    { blocks: [{ ...valid.blocks[0], sha256: "b".repeat(64) }] }, { blocks: [{ ...valid.blocks[0], path: "../.." }] },
  ]) {
    const bytes = Buffer.from(JSON.stringify({ ...valid, ...patch }));
    const delta = envelope({ schema, artifactSha256: digest(artifact), ...summary(bytes) }, part.key);
    writeFileSync(index, bytes);
    writeFileSync(entry, JSON.stringify({ ...original, delta }));
    refused();
  }
});

test("Mac 的真实 tar 仅包在一个 gzip 成员中，按每个 sidecar 块重置存储头", { skip: process.platform === "win32" }, async (t) => {
  const { part, merge, file, index, blocks } = fixture(t, "darwin-aarch64");
  const dir = join(part.folder, "macos");
  const name = "测试 CreatorOS.app";
  const app = join(dir, name);
  const resources = join(app, "Contents/Resources");
  mkdirSync(resources, { recursive: true });
  writeFileSync(join(app, "Contents/Info.plist"), Buffer.alloc(130000, 12));
  part.sidecar = join(resources, "sidecar.tar.gz");
  writeFileSync(part.sidecar, Buffer.concat(blocks));
  writeFileSync(part.sidecar + ".sig", "test signature");
  rmSync(file);
  const env = { PATH: "/usr/bin:/bin", COPYFILE_DISABLE: "1" };
  const actual = spawnSync("/usr/bin/tar", ["-cf", "-", "-C", dir, "--", name], { env });
  assert.equal(actual.status, 0);
  const { packMacArchive } = await import("./desktop-update-mac.mjs");
  await packMacArchive(dir, name, file);
  const payload = readFileSync(file);
  assert.deepEqual(gunzipSync(payload), actual.stdout);
  const { engine, buffer } = inflateRawSync(payload.subarray(10), { info: true });
  assert.deepEqual(buffer, actual.stdout);
  assert.equal(engine.bytesWritten + 18, payload.length);
  writePart(part);
  const desc = json(index);
  assert.deepEqual(desc.blocks, blocks.map(indexed));
  let pos = desc.offset;
  for (const block of blocks) {
    for (let start = 0; start < block.length; start += 65535) {
      const part = block.subarray(start, start + 65535);
      assert.equal(payload[pos], 0);
      assert.equal(payload.readUInt16LE(pos + 1), part.length);
      assert.equal(payload.readUInt16LE(pos + 3), 0xffff ^ part.length);
      assert.deepEqual(payload.subarray(pos + 5, pos + 5 + part.length), part);
      pos += 5 + part.length;
    }
  }
  assemble(merge);
  const damaged = Buffer.from(payload);
  damaged[desc.offset + 3] ^= 1;
  writeFileSync(file, damaged);
  assert.throws(() => verifyIndex(file, index, { target: part.target, size: payload.length }), /存储头/);
});

test("双平台混合合并保留一个全量项和一个增量项", (t) => {
  const win = fixture(t);
  const mac = fixture(t, "darwin-aarch64");
  writePart(win.part);
  writePart({ ...mac.part, key: win.part.key, root: win.part.root, out: win.part.out, sidecar: undefined });
  assemble({ ...win.merge, targets: [target, mac.part.target] });
  const { platforms } = json(join(win.merge.output, "latest.json")).desktop;
  assert.ok(platforms[target].delta);
  assert.equal(platforms[mac.part.target].delta, undefined);
  assert.ok(existsSync(join(win.merge.output, win.relative + ".blocks")));
  assert.equal(existsSync(join(win.merge.output, mac.relative + ".blocks")), false);
});

test("Mac 子进程识别跨窗口的真实压缩流，旧格式失败不留半包",
  { skip: process.platform === "win32" }, async (t) => {
    const { part, merge, file, index } = fixture(t, "darwin-aarch64");
    const dir = join(part.folder, "macos");
    const name = "CreatorOS.app";
    const resources = join(dir, name, "Contents/Resources");
    mkdirSync(resources, { recursive: true });
    part.sidecar = join(resources, "sidecar.tar.gz");
    const bytes = randomBytes(2 * 1024 ** 2 + 513);
    const invoke = () => spawnSync(process.execPath, [
      fileURLToPath(new URL("./desktop-update-mac.mjs", import.meta.url)), dir, name, file,
    ], { env: { PATH: "/usr/bin:/bin" }, timeout: 12000 });
    rmSync(file);
    writeFileSync(part.sidecar, bytes);
    const before = invoke();
    assert.notEqual(before.status, 0);
    assert.equal(before.error, undefined);
    assert.equal(existsSync(file), false);
    await packStream(Readable.from([bytes]), createWriteStream(part.sidecar));
    const run = invoke();
    assert.equal(run.status, 0, run.stderr?.toString());
    const expanded = gunzipSync(readFileSync(file));
    assert.ok(expanded.includes(readFileSync(part.sidecar)));
    writePart(part);
    assert.deepEqual(json(index).blocks, [...readBlocks(part.sidecar)].map(indexed));
    assemble(merge);
  });
