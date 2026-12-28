import { closeSync, openSync, readSync } from "node:fs";
import { pipeline } from "node:stream/promises";
import { constants, crc32, deflateRawSync } from "node:zlib";

const RECORD = 512;
const MAX_RAW = 1024 * 1024;
const MAX_BLOCK = 2 * 1024 * 1024;
const EMPTY_STORED = Buffer.from("000000ffff", "hex");
const DELIMITER = Buffer.from("0000ffff000000ffff", "hex");

// 仅用 ustar 文件头提示分块，绝不重写时间戳、权限或文件内容。误命中只会多切一块。
function bodyLength(bytes, offset) {
  if (bytes[offset + 257] !== 0x75 || bytes.toString("latin1", offset + 257, offset + 262) !== "ustar") return 0;
  const type = bytes[offset + 156];
  if (type !== 0 && type !== 48) return 0;
  const size = Number.parseInt(bytes.toString("ascii", offset + 124, offset + 136), 8);
  return size >= 64 * 1024 ? Math.ceil(size / RECORD) * RECORD : 0;
}

// 每 512 字节取内容样本。跳过过短块，再用约 1/512 的概率切开，局部插入后可重新对齐。
function anchor(raw, length) {
  if (length < 192 * 1024) return false;
  const sample = raw.readUInt32LE(length - 4) ^ raw.readUInt32LE(length - 248);
  return (Math.imul(sample, 0x9e3779b1) >>> 23) === 1;
}

function encodeBlock(data) {
  // FULL_FLUSH 清空字典并结束于 00 00 ff ff，再附非末尾的空存储块。仍是一个 DEFLATE 流。
  const deflated = deflateRawSync(data, { finishFlush: constants.Z_FULL_FLUSH });
  return Buffer.concat([deflated, EMPTY_STORED]);
}

async function* gzip(source) {
  yield Buffer.from("1f8b08000000000000ff", "hex");
  const raw = Buffer.allocUnsafe(MAX_RAW);
  let length = 0, remaining = 0, checksum = 0, total = 0;
  for await (const chunk of source) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    checksum = crc32(bytes, checksum);
    total = (total + bytes.length) >>> 0;
    for (let pos = 0; pos < bytes.length;) {
      const count = Math.min(bytes.length - pos, RECORD - length % RECORD);
      bytes.copy(raw, length, pos, pos + count);
      pos += count;
      length += count;
      if (length % RECORD) continue;

      // 大文件正文与经常变化的头分开，正文末端也单独收束。
      const inBody = remaining > 0;
      remaining = inBody ? remaining - RECORD : bodyLength(raw, length - RECORD);
      if (inBody !== (remaining > 0) || length === MAX_RAW || anchor(raw, length)) {
        yield encodeBlock(raw.subarray(0, length));
        length = 0;
      }
    }
  }
  if (length) yield encodeBlock(raw.subarray(0, length));
  const trailer = Buffer.alloc(10);
  trailer[0] = 3; // 03 00 是 DEFLATE 终块。其后是 gzip 的 CRC32 和原始长度低 32 位。
  trailer.writeUInt32LE(checksum, 2);
  trailer.writeUInt32LE(total, 6);
  yield trailer;
}

export async function packStream(input, output) {
  await pipeline(input, gzip, output);
}

// 打包索引和客户端按同一字节标记切分，不必解析、解压或持有整个 tar。
export function* readBlocks(file) {
  const buf = Buffer.allocUnsafe(MAX_BLOCK + 1);
  const fd = openSync(file, "r");
  let length = 0;
  try {
    while (true) {
      const n = readSync(fd, buf, length, Math.min(128 * 1024, buf.length - length), null);
      if (!n) {
        if (length) yield Buffer.from(buf.subarray(0, length));
        return;
      }
      const data = buf.subarray(0, length + n);
      let start = 0;
      let scan = Math.max(0, length - DELIMITER.length + 1);
      for (;;) {
        const marker = data.indexOf(DELIMITER, scan);
        if (marker < 0) break;
        const end = marker + DELIMITER.length;
        if (end - start > MAX_BLOCK) throw new Error("sidecar 压缩块超过 2 MiB");
        yield Buffer.from(data.subarray(start, end));
        start = end;
        scan = end;
      }
      length = data.length - start;
      if (length > MAX_BLOCK) throw new Error("sidecar 压缩块超过 2 MiB");
      if (start) data.copy(buf, 0, start);
    }
  } finally {
    closeSync(fd);
  }
}
