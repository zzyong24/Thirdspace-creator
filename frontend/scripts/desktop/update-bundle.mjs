// T-1505。原始 Tauri 签名包是唯一安装目标，增量对象仅用来逐字节重建同一文件。
// 签名能力由 CLI 注入，本模块不读任何私钥、环境密钥或任意网络地址。
import { createHash, createPublicKey, verify } from "node:crypto";
import {
  closeSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync,
  readSync, renameSync, rmSync, writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { contentChunks } from "./update-sidecar.mjs";

const MAX_BYTES = 2147483647;
const MAX_MANIFEST = 2 * 1024 * 1024;
const DOMAIN = Buffer.from("CreatorOS/desktop-update/v1\0");
const MAGIC = Buffer.from("COSDLT1\0");
const REF = /^[a-z0-9][a-z0-9-]{1,62}$/;
const TARGETS = new Set(["darwin-aarch64", "darwin-x86_64", "windows-x86_64"]);
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([\w-]+(?:\.[\w-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

function checkedSize(path, limit = MAX_BYTES) {
  const st = lstatSync(path);
  if (!st.isFile() || !st.size || st.size > limit) throw Error("更新输入文件类型或大小非法");
  return st.size;
}

function validate(opts) {
  const {target, artifact, version, appIdentifier, expectedChannelRef, packageRef, channel, packageUpdateOrigin} = opts;
  if (!TARGETS.has(target)) throw Error("不支持的更新平台");
  const pattern = target.startsWith("windows") ? /-setup\.exe$/i : /\.app\.tar\.gz$/;
  if (!pattern.test(artifact)) throw Error("更新制品与平台类型不匹配");
  const parsed = typeof version === "string" && version.length <= 128 && version.match(VERSION);
  if (!parsed || version.includes("_") || parsed.slice(1, 4).some(n => !Number.isSafeInteger(Number(n))) ||
    parsed[4]?.split(".").some(n => /^0\d+$/.test(n))) throw Error("版本不是有效的 SemVer");
  if (![packageRef, appIdentifier, expectedChannelRef, channel].every(x => typeof x === "string") ||
    !REF.test(packageRef) || !REF.test(channel) ||
    !/^[A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z0-9-]+){2,}$/.test(appIdentifier) ||
    !/^[A-Za-z0-9][A-Za-z0-9._:-]{2,127}$/.test(expectedChannelRef)) throw Error("更新包或渠道身份无效");
  const origin = new URL(packageUpdateOrigin);
  if (origin.protocol !== "https:" || origin.origin !== packageUpdateOrigin || origin.port ||
    !/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z][a-z0-9-]*$/.test(origin.hostname)) throw Error("更新源须为受信 HTTPS 域名");
  if (typeof opts.notes !== "string" || Buffer.byteLength(opts.notes) > 65536) throw Error("更新说明无效或过长");
  if (typeof opts.signPayload !== "function") throw Error("更新清单缺少签名器");
}

function decode(value) {
  const bytes = Buffer.from(value ?? "", "base64");
  if (!bytes.length || bytes.toString("base64") !== value) throw Error("更新签名编码错误");
  return bytes;
}

// 与 Tauri v2 的 minisign-verify 相同，验证 BLAKE2b-512 预哈希、密钥编号与可信注释。
// 仅生成现行 ED 预哈希的清单，避免以兼容旧签名为由把整个安装包读入内存。
function verifyTauriSignature(updaterPublicKey, signature, digest) {
  const lines = value => new TextDecoder("utf-8", { fatal: true }).decode(decode(value)).trimEnd().split(/\r?\n/);
  const pk = lines(updaterPublicKey), sig = lines(signature);
  const pub = decode(pk[1]), packet = decode(sig[1]), global = decode(sig[3]);
  if (pk.length !== 2 || sig.length !== 4 || !sig[2].startsWith("trusted comment: ") ||
    pub.length !== 42 || packet.length !== 74 || global.length !== 64 ||
    !["Ed", "ED"].includes(pub.toString("latin1", 0, 2)) || packet.toString("latin1", 0, 2) !== "ED" ||
    !pub.subarray(2, 10).equals(packet.subarray(2, 10))) throw Error("Tauri 签名格式或密钥不匹配");
  const key = createPublicKey({
    key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), pub.subarray(10)]),
    type: "spki", format: "der",
  });
  const raw = packet.subarray(10);
  const trusted = Buffer.concat([raw, Buffer.from(sig[2].slice("trusted comment: ".length))]);
  if (!verify(null, digest, key, raw) || !verify(null, trusted, key, global)) throw Error("Tauri 制品签名校验失败");
}

// 每次返回的内存只在迭代推进前有效。限制增长中的文件，避免对变化的构建快照签名。
function* fileBlocks(path) {
  const size = checkedSize(path);
  const fd = openSync(path, "r");
  try {
    const block = Buffer.allocUnsafe(Math.min(size, 2 * 1024 * 1024));
    let total = 0;
    for (let n; (n = readSync(fd, block)) > 0; ) {
      total += n;
      if (total > size) throw Error("生成更新期间文件大小发生变化");
      yield block.subarray(0, n);
    }
    if (total !== size) throw Error("生成更新期间文件被截断");
  } finally {
    closeSync(fd);
  }
}

function digest(path, consume) {
  const hash = createHash("sha256");
  let size = 0;
  for (const bytes of fileBlocks(path)) {
    hash.update(bytes);
    consume?.(bytes, size);
    size += bytes.length;
  }
  return { sha256: hash.digest("hex"), size };
}

function snapshot(opts, path, signature) {
  const hasher = createHash("blake2b512");
  const output = openSync(path, "wx");
  const marker = Buffer.from(opts.target.startsWith("windows") ? "4d5a" : "1f8b08", "hex");
  try {
    const full = digest(opts.artifact, (bytes, offset) => {
      if (!offset && !bytes.subarray(0, marker.length).equals(marker)) throw Error("更新制品文件头不符");
      writeFileSync(output, bytes);
      hasher.update(bytes);
    });
    verifyTauriSignature(opts.updaterPublicKey, signature, hasher.digest());
    return full;
  } finally {
    closeSync(output);
  }
}

// 从资源每 1 KiB 取一个 8 字节锚点。固定大小散列表只存位置和二次筛选值。
// 发生碰撞至多少复用一段，指令始终由原始字节相等判断产生。最大输入表占用 32 MiB。
function indexSidecar(sidecar, staging) {
  const bits = Math.max(10, Math.ceil(Math.log2(checkedSize(sidecar) / 512)));
  const slots = new Uint32Array(2 ** bits);
  const tags = new Uint32Array(slots.length);
  const slotAt = (bytes, i) => Math.imul(bytes.readUInt32LE(i), 0x9e3779b1) >>> (32 - bits);
  const chunks = [], starts = [];
  const objects = new Map();
  let offset = 0;
  for (const bytes of contentChunks(fileBlocks(sidecar))) {
    if (chunks.length >= 8192) throw Error("更新资源块数量超限");
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    if (!objects.has(sha256)) {
      writeFileSync(join(staging, sha256), bytes, { flag: "wx" });
      objects.set(sha256, {sha256, size: bytes.length});
    }
    starts.push(offset);
    chunks.push(objects.get(sha256));
    for (let i = 0; i + 8 <= bytes.length; i += 1024) {
      const slot = slotAt(bytes, i);
      if (slots[slot]) continue;
      slots[slot] = offset + i + 1;
      tags[slot] = bytes.readUInt32LE(i + 4);
    }
    offset += bytes.length;
  }
  let current = -1, block;
  return {
    chunks,
    find(bytes, i) {
      const slot = slotAt(bytes, i);
      if (!slots[slot] || tags[slot] !== bytes.readUInt32LE(i + 4)) return;
      const pos = slots[slot] - 1;
      // 按偏移反查源块，只在内存中保留当前块。
      let lo = 0, hi = starts.length;
      while (lo + 1 < hi) {
        const mid = (lo + hi) >>> 1;
        if (starts[mid] <= pos) lo = mid;
        else hi = mid;
      }
      if (current !== lo) {
        current = lo;
        block = readFileSync(join(staging, chunks[lo].sha256));
      }
      return {block, start: starts[lo], pos: pos - starts[lo]};
    },
  };
}

function writeRecipe(fullPath, fullSize, source, recipePath) {
  const fd = openSync(recipePath, "wx");
  const op = Buffer.alloc(9);
  let size = MAGIC.length;
  function literal(bytes) {
    if (!bytes.length) return;
    op[0] = 0;
    op.writeUInt32LE(bytes.length, 1);
    writeFileSync(fd, op.subarray(0, 5));
    writeFileSync(fd, bytes);
    size += 5 + bytes.length;
  }
  try {
    writeFileSync(fd, MAGIC);
    for (const bytes of fileBlocks(fullPath)) {
      let first = 0;
      for (let i = 0; i + 8 <= bytes.length; ) {
        const match = source.find(bytes, i);
        if (!match) { i++; continue; }
        const {block, start, pos} = match;
        let end = 0;
        const max = Math.min(block.length - pos, bytes.length - i);
        while (end < max && bytes[i + end] === block[pos + end]) end++;
        if (end < 8) { i++; continue; }
        let back = 0;
        while (back < pos && back < i - first && bytes[i - back - 1] === block[pos - back - 1]) back++;
        if (end + back < 64) { i += end; continue; }
        literal(bytes.subarray(first, i - back));
        op[0] = 1;
        op.writeUInt32LE(start + pos - back, 1);
        op.writeUInt32LE(end + back, 5);
        writeFileSync(fd, op);
        size += 9;
        i += end;
        first = i;
      }
      literal(bytes.subarray(first));
      if (size >= fullSize) return null;
    }
  } finally {
    closeSync(fd);
  }
  return digest(recipePath);
}

function manifestFor(opts, prefix, signature, full, delta) {
  const {packageRef, appIdentifier, expectedChannelRef, channel, target, version, notes} = opts;
  const payload = {schema: 1, packageRef, appIdentifier, expectedChannelRef, channel, target, version, notes, signature, full, delta};
  const raw = Buffer.from(JSON.stringify(payload));
  const signed = opts.signPayload(Buffer.concat([DOMAIN, raw]));
  if (!Buffer.isBuffer(signed) || signed.length !== 64) throw Error("更新清单签名长度错误");
  const manifest = {
    version, notes, url: opts.packageUpdateOrigin + "/" + prefix + "/objects/" + full.sha256, signature,
    creatoros: { payload: raw.toString("base64"), signature: signed.toString("base64") },
  };
  const json = JSON.stringify(manifest) + "\n";
  if (Buffer.byteLength(json) > MAX_MANIFEST) throw Error("更新清单超过 2 MiB");
  return {manifest, payload, json};
}

function outputDirectories(outDir, prefix) {
  let path = resolve(outDir);
  mkdirSync(path, {recursive: true});
  if (!lstatSync(path).isDirectory()) throw Error("更新输出根须为真实目录");
  for (const part of prefix.split("/").concat("objects")) {
    path = join(path, part);
    if (!existsSync(path)) mkdirSync(path);
    if (!lstatSync(path).isDirectory()) throw Error("更新目录必须为真实目录");
  }
  return path;
}

export function generateUpdateBundle(options) {
  const opts = {notes: "", ...options};
  validate(opts);
  const signaturePath = opts.artifact + ".sig";
  checkedSize(signaturePath, 16384);
  checkedSize(opts.artifact);
  checkedSize(opts.sidecar);
  const signature = readFileSync(signaturePath, "utf8").trim();
  const prefix = ["updates", "v2", "packages", opts.packageRef, opts.channel, opts.target].join("/");
  const dir = resolve(opts.outDir, prefix);
  const objects = outputDirectories(opts.outDir, prefix);
  const staging = mkdtempSync(join(dir, ".preparing-"));
  try {
    const fullPath = join(staging, "full");
    const full = snapshot(opts, fullPath, signature);
    // 先验独立 Tauri 签名，只检查准备实际托管的只读快照。
    opts.verifyArtifact?.(fullPath);
    const source = indexSidecar(opts.sidecar, staging);
    const recipePath = join(staging, "recipe");
    const recipe = writeRecipe(fullPath, full.size, source, recipePath);
    const delta = recipe ? { recipe, chunks: source.chunks } : null;
    const {manifest, payload, json} = manifestFor(opts, prefix, signature, full, delta);
    function publishObject(path, blob) {
      const target = join(objects, blob.sha256);
      const existing = existsSync(target);
      const seen = digest(existing ? target : path);
      if (seen.size !== blob.size || seen.sha256 !== blob.sha256) throw Error("更新内容对象校验失败");
      if (!existing) renameSync(path, target);
    }
    publishObject(fullPath, full);
    if (delta) {
      publishObject(recipePath, recipe);
      for (const chunk of new Set(source.chunks)) publishObject(join(staging, chunk.sha256), chunk);
    }
    const latestPath = join(dir, "latest.json");
    writeFileSync(join(staging, "latest.json"), json, {flag: "wx"});
    renameSync(join(staging, "latest.json"), latestPath);
    return {latestPath, manifest, payload};
  } finally {
    rmSync(staging, {recursive: true, force: true});
  }
}
