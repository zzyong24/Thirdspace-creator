// 只索引最终制品中可由本机安装目录逐字节复现的区段。索引不包含任何路径。
import { createHash } from "node:crypto";
import { closeSync, lstatSync, openSync, readFileSync, readSync } from "node:fs";
import { maxIndexBytes } from "./desktop-update.mjs";
import { readBlocks } from "./sidecar-blocks.mjs";

const maxBlocks = 16_384;
const maxBlockBytes = 2 * 1024 ** 2;
const maxInlineBytes = 1024;
const storedLimit = 65_535;

// 每个压缩块独立重置存储段边界。非末尾 DEFLATE 存储段头为 00、LEN 与 NLEN。
export function storedBlock(bytes) {
  const wire = Buffer.allocUnsafe(bytes.length + 5 * Math.ceil(bytes.length / storedLimit));
  let pos = 0;
  for (let start = 0; start < bytes.length; start += storedLimit) {
    const slice = bytes.subarray(start, start + storedLimit);
    wire[pos] = 0;
    wire.writeUInt16LE(slice.length, pos + 1);
    wire.writeUInt16LE(0xffff ^ slice.length, pos + 3);
    slice.copy(wire, pos + 5);
    pos += 5 + slice.length;
  }
  return wire;
}

function readAt(fd, buffer, size, position) {
  let total = 0;
  while (total < size) {
    const n = readSync(fd, buffer, total, size - total, position + total);
    if (!n) throw Error("索引指向制品末尾之外");
    total += n;
  }
  return buffer.subarray(0, size);
}

// 使用整个首块定位，窗口重叠首块长度减一，不假定 NSIS 头长度或资源顺序。
function locate(fd, length, first) {
  const window = Buffer.allocUnsafe(Math.max(1024 ** 2, first.length * 2));
  const step = window.length - first.length + 1;
  for (let pos = 0; pos + first.length <= length; pos += step) {
    const bytes = readAt(fd, window, Math.min(window.length, length - pos), pos);
    const at = bytes.indexOf(first);
    if (at !== -1) return pos + at;
  }
  throw Error("制品中未找到可复用的压缩块");
}

// 先保证完整索引能放下，余量用于省掉最多的小范围请求。只给入选的块分配 Base64。
function encodeIndex(fd, index, candidates) {
  const plain = Buffer.from(JSON.stringify(index));
  if (plain.length > maxIndexBytes) throw Error("索引长度超限");
  if (!candidates.length) return plain;
  let left = maxIndexBytes - plain.length;
  const scratch = Buffer.allocUnsafe(maxInlineBytes);
  candidates.sort((a, b) => a.row.size - b.row.size);
  for (const { row, start } of candidates) {
    const cost = ',"inline":""'.length + 4 * Math.ceil(row.size / 3);
    if (cost > left) break;
    row.inline = readAt(fd, scratch, row.size, start).toString("base64");
    left -= cost;
  }
  const encoded = Buffer.from(JSON.stringify(index));
  return encoded.length <= maxIndexBytes ? encoded : plain;
}

export function buildIndex(artifact, sidecar, release) {
  if (!lstatSync(sidecar).isFile()) throw Error("索引原料不是常规文件");
  const fd = openSync(artifact, "r");
  try {
    let offset;
    let position;
    const blocks = [];
    const candidates = [];
    const mac = release.target.startsWith("darwin-");
    const scratch = Buffer.allocUnsafe(maxBlockBytes + 5 * Math.ceil(maxBlockBytes / storedLimit));
    for (const block of readBlocks(sidecar)) {
      if (!block.length || block.length > maxBlockBytes || blocks.length >= maxBlocks) {
        throw Error("可复用区段超限");
      }
      const wire = mac ? storedBlock(block) : block;
      if (offset === undefined) {
        offset = locate(fd, release.size, wire);
        position = offset;
      } else if (!wire.equals(readAt(fd, scratch, wire.length, position))) {
        throw Error("压缩块未在制品中连续存放");
      }
      const row = { size: block.length, sha256: createHash("sha256").update(block).digest("hex") };
      blocks.push(row);
      // 小块在 Mac 上只占一个存储段，跳过该段的五字节头。
      if (block.length <= maxInlineBytes) candidates.push({ row, start: position + (mac ? 5 : 0) });
      position += wire.length;
    }
    if (blocks.length < 2) throw Error("缺少可复用的分块分隔符");
    return encodeIndex(fd, { offset, blocks }, candidates);
  } finally {
    closeSync(fd);
  }
}

// 合并端没有发行私钥或原始 sidecar，只按最终制品反向核验每段。
export function verifyIndex(artifact, index, release) {
  const meta = lstatSync(index);
  if (!meta.isFile() || meta.size > maxIndexBytes) throw Error("增量索引文件无效");
  const data = JSON.parse(readFileSync(index, "utf8"));
  if (!data || Object.keys(data).length !== 2 ||
      !Number.isSafeInteger(data.offset) || data.offset < 0 || data.offset >= release.size ||
      !Array.isArray(data.blocks) || !data.blocks.length || data.blocks.length > maxBlocks) {
    throw Error("增量索引范围无效");
  }
  const mac = release.target.startsWith("darwin-");
  const scratch = Buffer.allocUnsafe(storedLimit + 5);
  const fd = openSync(artifact, "r");
  try {
    let pos = data.offset;
    for (const block of data.blocks) {
      const inline = block && Object.hasOwn(block, "inline");
      if (!block || Object.keys(block).length !== (inline ? 3 : 2) ||
          (inline && block.size > maxInlineBytes) ||
          !Number.isSafeInteger(block.size) || block.size <= 0 || block.size > maxBlockBytes) {
        throw Error("增量块范围无效");
      }
      const hash = createHash("sha256");
      for (let remaining = block.size; remaining > 0; remaining -= storedLimit) {
        const size = Math.min(storedLimit, remaining);
        const bytes = readAt(fd, scratch, mac ? size + 5 : size, pos);
        if (mac && (bytes[0] !== 0 || bytes.readUInt16LE(1) !== size || bytes.readUInt16LE(3) !== (size ^ 0xffff))) {
          throw Error("Mac 增量块存储头不匹配");
        }
        const raw = mac ? bytes.subarray(5) : bytes;
        if (inline && block.inline !== raw.toString("base64")) throw Error("内嵌内容与制品字节不符");
        hash.update(raw);
        pos += bytes.length;
      }
      if (hash.digest("hex") !== block.sha256) throw Error("增量块与最终制品不一致");
    }
  } finally {
    closeSync(fd);
  }
}
