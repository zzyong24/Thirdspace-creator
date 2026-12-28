// @vitest-environment node
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import { test } from "vitest";
import { gunzipSync, inflateRawSync } from "node:zlib";
import { packStream, readBlocks } from "./sidecar-blocks.mjs";

const marker = Buffer.from("0000ffff000000ffff", "hex");
const digest = (b) => createHash("sha256").update(b).digest("hex");

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), "creatoros-sidecar-blocks-"));
  t.onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  return (bytes) => {
    const path = join(directory, "sidecar.tar.gz");
    writeFileSync(path, bytes);
    return [...readBlocks(path)];
  };
}

async function pack(...pieces) {
  const data = [];
  await packStream(Readable.from(pieces), new Writable({
    highWaterMark: 1,
    write(chunk, _, done) {
      data.push(chunk);
      setImmediate(done);
    },
  }));
  return Buffer.concat(data);
}

// 固定不可压缩样本，确保内容切分测试不依赖机器或随机数。
function sample(bytes) {
  const out = Buffer.alloc(bytes);
  let value = 2329;
  for (let i = 0; i < bytes; i += 4) {
    value ^= value << 13;
    value ^= value >>> 17;
    value ^= value << 5;
    out.writeUInt32LE(value >>> 0, i);
  }
  return out;
}

function entry(name, bytes, mtime) {
  const header = Buffer.alloc(512);
  header.write(name);
  header.write("0000755\0" + "0000000\0" + "0000000\0", 100);
  header.write(bytes.length.toString(8).padStart(11, "0"), 124);
  header.write(mtime.toString(8).padStart(11, "0"), 136);
  header.fill(32, 148, 156);
  header[156] = 48;
  header.write("ustar\0" + "00", 257);
  header.write(header.reduce((a, b) => a + b, 0).toString(8).padStart(6, "0") + "\0 ", 148);
  return Buffer.concat([header, bytes, Buffer.alloc((512 - bytes.length % 512) % 512)]);
}

test("单成员 gzip 完整还原 tar，管道分片和背压不影响归档", async (t) => {
  const split = fixture(t);
  for (const raw of [Buffer.alloc(0), Buffer.from("test"), sample(1536 * 1024)]) {
    const archive = await pack(raw);
    const pieces = [];
    for (let i = 0; i < raw.length; i += 1003) pieces.push(raw.subarray(i, i + 1003));
    assert.deepEqual(await pack(...pieces), archive);
    assert.deepEqual(gunzipSync(archive), raw);
    const compressed = archive.subarray(10, -8);
    const { buffer, engine } = inflateRawSync(compressed, { info: true });
    assert.equal(engine.bytesWritten, compressed.length);
    assert.deepEqual(buffer, raw);
    const blocks = split(archive);
    assert.deepEqual(Buffer.concat(blocks), archive);
    assert.ok(blocks.every((block) => block.length > 0 && block.length <= 2 * 1024 * 1024));
    if (raw.length > 1024 * 1024) {
      assert.ok(blocks.length >= 3);
      for (const block of blocks.slice(0, -1)) assert.deepEqual(block.subarray(-9), marker);
    }
  }
});

test("小文件插入、各文件时间戳变化后，大文件的稳定数据仍可复用", async (t) => {
  const split = fixture(t);
  const binary = sample(1536 * 1024);
  const archive = (mtime, extra) => pack(
    entry("a.js", Buffer.from("a"), mtime), extra,
    entry("binary", binary, mtime),
    entry("b.js", Buffer.from("b"), mtime), Buffer.alloc(1024),
  );
  const before = split(await archive(700, Buffer.alloc(0)));
  const hashes = new Set(before.map(digest));
  const after = split(await archive(720, entry("new", Buffer.from("new"), 720)));
  const copied = after.filter((block) => hashes.has(digest(block))).reduce((n, block) => n + block.length, 0);
  assert.ok(copied >= binary.length * 0.95, `仅复用了 ${copied} 字节`);
});

test("没有 ustar 提示的连续数据在插入 512 字节后也能重新对齐", async (t) => {
  const split = fixture(t);
  const raw = sample(3 * 1024 * 1024);
  const hashes = new Set(split(await pack(raw)).map(digest));
  const after = split(await pack(Buffer.alloc(512), raw));
  const copied = after.filter((block) => hashes.has(digest(block))).reduce((n, block) => n + block.length, 0);
  assert.ok(copied > raw.length / 3, `仅复用了 ${copied} 字节`);
});

test("分隔符可跨读缓冲，前块含分隔符，尾块独立且不会被后续读取改写", (t) => {
  const split = fixture(t);
  const first = Buffer.concat([Buffer.alloc(128 * 1024 - 4, 1), marker]);
  const second = Buffer.concat([Buffer.alloc(600 * 1024, 2), marker]);
  const tail = Buffer.from("tail");
  for (const blocks of [[first, second, tail], [marker, marker], [first], [tail], []]) {
    assert.deepEqual(split(Buffer.concat(blocks)), blocks);
  }
});

test("单块上限包括分隔符，不能用过长尾部绕过", (t) => {
  const split = fixture(t);
  const max = 2 * 1024 * 1024;
  assert.equal(split(Buffer.alloc(max))[0].length, max);
  assert.equal(split(Buffer.concat([Buffer.alloc(max - marker.length), marker]))[0].length, max);
  assert.throws(() => split(Buffer.concat([Buffer.alloc(max - marker.length + 1), marker])));
  assert.throws(() => split(Buffer.alloc(max + 1)));
});

test("输入中断、写入失败均向打包流程报告", async () => {
  async function* broken() {
    yield Buffer.alloc(20);
    throw new Error("tar interrupted");
  }
  const sink = (error) => new Writable({ write(_, __, done) { done(error); } });
  await assert.rejects(packStream(Readable.from(broken()), sink()), /tar interrupted/);
  await assert.rejects(packStream(Readable.from([sample(512)]), sink(new Error("io failed"))), /io failed/);
});

test("打包脚本流式接收系统 tar，非零退出后不覆盖上次产物，不残留半成品", async (t) => {
  const { writeSidecarTar } = await import("./build-sidecar.mjs");
  const root = mkdtempSync(join(tmpdir(), "creatoros-archive-"));
  t.onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const src = join(root, "test runtime");
  mkdirSync(src);
  const original = sample(192 * 1024);
  writeFileSync(join(src, "asset.bin"), original);
  const tar = process.platform === "win32" ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";
  const file = join(root, "sidecar.tar.gz");
  await writeSidecarTar(tar, src, file);
  assert.deepEqual(execFileSync(tar, ["-xOzf", file, "./asset.bin"]), original);
  const before = readFileSync(file);
  assert.ok(before.includes(marker));
  for (const [tool, dir] of [[tar, join(root, "missing")], [join(root, "missing"), src]]) {
    await assert.rejects(writeSidecarTar(tool, dir, file));
    assert.deepEqual(readFileSync(file), before);
    assert.deepEqual(readdirSync(root).sort(), ["sidecar.tar.gz", "test runtime"]);
  }
});
