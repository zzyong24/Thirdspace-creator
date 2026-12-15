// T-1505。构建侧与客户端共用的分块协议见 docs/features/t940-desktop-updates.md。
// tar 仍然由平台工具产生，压缩时按内容重置 DEFLATE 字典，保证小改动后能重新汇合。
// 末尾只有一个 gzip trailer，兼容桌面壳既有 flate2::read::GzDecoder。
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { closeSync, openSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { constants, crc32, deflateRawSync } from "node:zlib";

const MIN = 1 << 18;
const AVG = 1 << 20;
const MAX = 1 << 22;
const GEAR = Uint32Array.from({ length: 256 }, (_, b) =>
  createHash("sha256").update(Buffer.from([b])).digest().readUInt32LE(0));

class Cutter {
  buffer = Buffer.allocUnsafe(MAX);
  length = 0;
  hash = 0;

  *push(bytes) {
    let start = 0, n = this.length, h = this.hash;
    for (let i = 0; i < bytes.length; i++) {
      h = ((h << 1) + GEAR[bytes[i]]) >>> 0;
      n++;
      if (n < MIN || (n < MAX && (h & (n < AVG ? 0x1fffff : 0x7ffff)) !== 0)) continue;
      bytes.copy(this.buffer, this.length, start, i + 1);
      yield Buffer.from(this.buffer.subarray(0, n));
      start = i + 1;
      this.length = n = h = 0;
    }
    bytes.copy(this.buffer, this.length, start);
    this.length = n;
    this.hash = h;
  }

  *end() {
    if (this.length) yield this.buffer.subarray(0, this.length);
  }
}

export function* contentChunks(input) {
  const cutter = new Cutter();
  for (const bytes of Buffer.isBuffer(input) ? [input] : input) yield* cutter.push(bytes);
  yield* cutter.end();
}

function* sortedPaths(root, relative = ".") {
  yield relative + "\0";
  const dir = join(root, relative);
  const entries = readdirSync(dir, {withFileTypes: true});
  entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  for (const entry of entries) {
    const name = relative + "/" + entry.name;
    if (entry.isDirectory()) yield* sortedPaths(root, name);
    else yield name + "\0";
  }
}

// BSD tar 没有 GNU tar 的 --mtime，且同一文件的 uid/mtime 在不同 runner 上不同。
// 仅处理平台工具刚写出的 GNU tar 头，不解析文件体或自行展开路径。长名和链接由 tar 保留。
class StableHeaders {
  header = Buffer.alloc(512);
  filled = 0;
  remaining = 0;
  endBlocks = 0;

  *push(bytes) {
    for (let pos = 0; pos < bytes.length; ) {
      if (this.remaining) {
        const n = Math.min(this.remaining, bytes.length - pos);
        yield bytes.subarray(pos, pos + n);
        pos += n;
        this.remaining -= n;
        continue;
      }
      const hdr = this.header;
      const n = bytes.copy(hdr, this.filled, pos, pos + hdr.length - this.filled);
      this.filled += n;
      pos += n;
      if (this.filled < hdr.length) continue;
      this.filled = 0;
      if (hdr[0] === 0) {
        this.endBlocks++;
      } else {
        const size = hdr.toString("ascii", 124, 136).replace(/[\0 ]+$/g, "");
        if (this.endBlocks || !/^[0-7]+$/.test(size)) throw Error("不支持的 tar 记录长度");
        this.remaining = Math.ceil(Number.parseInt(size, 8) / 512) * 512;
        hdr.write("0000000\0".repeat(2), 108, "ascii"); // uid/gid
        hdr.write("00000000000\0", 136, "ascii"); // mtime
        hdr.fill(0, 265, 329); // uname/gname
        hdr.fill(0x20, 148, 156);
        const checksum = hdr.reduce((sum, byte) => sum + byte, 0);
        hdr.write(checksum.toString(8).padStart(6, "0") + "\0 ", 148, "ascii");
      }
      yield hdr;
    }
  }

  finish() {
    if (this.filled || this.remaining || this.endBlocks < 2) throw Error("生成的 tar 内容不完整");
  }
}

async function compress(source, output) {
  const headers = new StableHeaders();
  const cutter = new Cutter();
  let checksum = 0, size = 0;
  writeFileSync(output, Buffer.from("1f8b08000000000000ff", "hex"));
  function writeBlock(block) {
    checksum = crc32(block, checksum);
    size = (size + block.length) >>> 0;
    writeFileSync(output, deflateRawSync(block, { finishFlush: constants.Z_FULL_FLUSH }));
  }
  for await (const bytes of source) {
    for (const record of headers.push(bytes)) {
      for (const block of cutter.push(record)) writeBlock(block);
    }
  }
  headers.finish();
  for (const block of cutter.end()) writeBlock(block);
  const end = Buffer.alloc(10);
  end[0] = 3; // 最终空 DEFLATE 块，随后为 gzip CRC32 和 ISIZE。
  end.writeUInt32LE(checksum, 2);
  end.writeUInt32LE(size, 6);
  writeFileSync(output, end);
}

const SYSTEM_TAR = process.platform === "win32"
  ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";

export async function createStableSidecar({ sourceDir, tarball, tarBin = SYSTEM_TAR }) {
  const tmp = tarball + "." + randomUUID() + ".tmp";
  const fd = openSync(tmp, "wx");
  try {
    try {
      const format = process.platform === "linux" ? "gnu" : "gnutar";
      const tar = spawn(tarBin, [
        "--format=" + format, "--no-recursion", "--null", "-cf", "-", "-C", sourceDir, "-T", "-",
      ], {
        windowsHide: true, stdio: ["pipe", "pipe", "inherit"],
        env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
          LANG: process.env.LANG, LC_ALL: process.env.LC_ALL, COPYFILE_DISABLE: "1" },
      });
      const status = new Promise((resolve, reject) => {
        tar.once("error", reject);
        tar.once("close", code => code === 0 ? resolve() : reject(Error("tar 失败，退出码 " + code)));
      });
      // 等待归档进程和管道全部结束，避免异常回退时旧管道仍向已关闭的 fd 写入。
      const results = await Promise.allSettled([
        pipeline(Readable.from(sortedPaths(sourceDir)), tar.stdin),
        compress(tar.stdout, fd),
        status,
      ]);
      for (const result of results) if (result.status === "rejected") throw result.reason;
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, tarball);
  } finally {
    rmSync(tmp, { force: true });
  }
}
