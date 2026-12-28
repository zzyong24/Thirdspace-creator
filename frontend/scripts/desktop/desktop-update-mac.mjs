// 以系统 tar 的原始字节为准。外层 gzip 只有一个成员，不需要临时展开完整归档。
import { spawn } from "node:child_process";
import { closeSync, openSync, rmSync, writeSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { constants, crc32, deflateRawSync } from "node:zlib";
import { storedBlock } from "./desktop-update-blocks.mjs";
import { readBlocks } from "./sidecar-blocks.mjs";

async function* chunks(source) {
  let queue = [];
  let size = 0;
  for await (const bytes of source) {
    queue.push(bytes);
    size += bytes.length;
    if (size >= 1024 ** 2) {
      yield Buffer.concat(queue, size);
      queue = [];
      size = 0;
    }
  }
  if (size) yield Buffer.concat(queue, size);
}

async function encode(source, blocks, fd) {
  let checksum = 0;
  let size = 0;
  function write(bytes) {
    let offset = 0;
    while (offset < bytes.length) {
      const n = writeSync(fd, bytes, offset, bytes.length - offset);
      if (!n) throw Error("Mac 归档未能写入");
      offset += n;
    }
  }
  function compress(bytes) {
    if (bytes.length) write(deflateRawSync(bytes, { finishFlush: constants.Z_FULL_FLUSH }));
  }
  write(Buffer.from("1f8b0800000000000003", "hex"));
  let block = blocks.next().value;
  if (!block) throw Error("缺少可索引的 Mac 运行库");
  let matched = 0;
  let count = 0;
  let tail = Buffer.alloc(0);
  for await (const raw of chunks(source)) {
    checksum = crc32(raw, checksum);
    size += raw.length;
    let bytes = raw;
    // 跨读取窗口保留首块可能的起点，避免依赖 tar 扩展头和长路径的表示。
    if (tail !== null) {
      bytes = Buffer.concat([tail, bytes]);
      const start = bytes.indexOf(block);
      if (start < 0) {
        const split = Math.max(0, bytes.length - block.length + 1);
        compress(bytes.subarray(0, split));
        tail = bytes.subarray(split);
        continue;
      }
      compress(bytes.subarray(0, start));
      bytes = bytes.subarray(start);
      tail = null;
    }
    while (block && bytes.length) {
      const n = Math.min(bytes.length, block.length - matched);
      if (!bytes.subarray(0, n).equals(block.subarray(matched, matched + n))) {
        throw Error("Mac 运行库与应用归档不一致");
      }
      bytes = bytes.subarray(n);
      matched += n;
      if (matched === block.length) {
        write(storedBlock(block));
        count++;
        matched = 0;
        block = blocks.next().value;
      }
    }
    compress(bytes);
  }
  if (block || count < 2) throw Error("Mac 归档没有完整的分块运行库");
  // 之前各段均在字节边界以非末尾块结束。仅此处追加一次最终块和 gzip 尾。
  write(deflateRawSync(Buffer.alloc(0)));
  const footer = Buffer.alloc(8);
  footer.writeUInt32LE(checksum);
  footer.writeUInt32LE(size >>> 0, 4);
  write(footer);
}

export async function packMacArchive(dir, app, file) {
  const blocks = readBlocks(join(dir, app, "Contents/Resources/sidecar.tar.gz"));
  const fd = openSync(file, "wx");
  let complete = false;
  try {
    const tar = spawn("/usr/bin/tar", ["-cf", "-", "-C", dir, "--", app], {
      env: { COPYFILE_DISABLE: "1", PATH: "/usr/bin:/bin" },
      stdio: ["ignore", "pipe", "ignore"],
    });
    const exit = new Promise((done) => tar.once("close", done));
    tar.once("error", (err) => tar.stdout.destroy(err));
    try {
      await encode(tar.stdout, blocks, fd);
      if (await exit !== 0) throw Error("系统 tar 归档失败");
      complete = true;
    } finally {
      if (!complete) {
        tar.stdout.destroy();
        tar.kill();
      }
      await exit;
    }
  } finally {
    closeSync(fd);
    blocks.return();
    if (!complete) rmSync(file, { force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [dir, app, file] = process.argv.slice(2);
  await packMacArchive(dir, app, file);
}
