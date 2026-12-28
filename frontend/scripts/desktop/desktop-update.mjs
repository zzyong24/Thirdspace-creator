// 发行物与安装器分开交付。每个平台独立签名，合并端只持有公钥。
import { createHash, sign, verify } from "node:crypto";
import { closeSync, existsSync, lstatSync, openSync, readFileSync, readSync, readdirSync } from "node:fs";
import { join } from "node:path";

export const releaseIdentity = Object.freeze({
  releaseTrustRootKeyId: "creatoros-update-root-20260805-01",
  releaseTrustRootSha256: "54f51d62d88b4bf429acef9a21d869a9a0957e1695d79938c00bff7e869f8a4c",
});

export const officialIdentity = Object.freeze({
  packageRef: "creatoros-official",
  channelRef: "official",
  appIdentifier: "cloud.aitongban.creatoros",
  manifestUrl: "https://creatoros.aitongban.cloud/updates/latest.json",
});
const schema = "creatoros-desktop-update/v1";
const purpose = Buffer.from(schema + "\0");
const deltaSchema = "creatoros-desktop-blocks/v1";
const deltaPurpose = Buffer.from("CreatorOS/desktop-update-blocks/v1\0");
export const maxIndexBytes = 2 * 1024 ** 2;
const suffixes = new Map([
  ["darwin-aarch64", ".app.tar.gz"],
  ["darwin-x86_64", ".app.tar.gz"],
  ["windows-x86_64", "-setup.exe"],
  ["windows-aarch64", "-setup.exe"],
]);
function requireValue(ok, detail) {
  if (!ok) throw new Error("自动更新发行校验失败，" + detail);
}
export function validateIdentity(identity) {
  const { packageRef, channelRef, appIdentifier, manifestUrl } = identity;
  for (const id of [packageRef, channelRef, appIdentifier]) {
    requireValue(
      typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id),
      "安装包标识不完整",
    );
  }
  const url = new URL(manifestUrl);
  requireValue(
    url.href === manifestUrl &&
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      /^\/(?:[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\/)*latest\.json$/.test(url.pathname),
    "需要固定的本包清单地址",
  );
  if (["packageRef", "channelRef", "appIdentifier"].some((k) => identity[k] === officialIdentity[k])) {
    requireValue(
      Object.keys(officialIdentity).every((k) => identity[k] === officialIdentity[k]),
      "官方包身份不一致",
    );
  } else {
    requireValue(
      url.pathname.startsWith("/updates/v2/packages/" + packageRef + "/"),
      "渠道更新路径与安装包不符",
    );
  }
  return identity;
}

function location(identity, target, version) {
  validateIdentity(identity);
  const suffix = suffixes.get(target);
  requireValue(
    suffix &&
      typeof version === "string" &&
      /^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/.test(version),
    "目标或版本号无效",
  );
  const file = target + suffix;
  const relative = "desktop/" + version + "/" + file;
  return { relative, url: new URL(relative, identity.manifestUrl).href };
}

export function locateArtifact(folder, target) {
  const suffix = suffixes.get(target);
  requireValue(suffix, "不支持该目标");
  const files = [];
  function walk(dir) {
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, item.name);
      if (item.isDirectory() && !item.name.endsWith(".app")) walk(path);
      if (item.isFile() && item.name.endsWith(suffix)) files.push(path);
    }
  }
  walk(folder);
  requireValue(
    files.length === 1 && existsSync(files[0] + ".sig") && lstatSync(files[0] + ".sig").isFile(),
    "需要唯一的目标制品与伴随签名",
  );
  return files[0];
}

// 更新包可以很大，不让打包程序再分配一整份内存。
export function fingerprint(path) {
  const digest = createHash("sha256");
  const file = openSync(path, "r");
  let size = 0;
  try {
    const buffer = Buffer.allocUnsafe(512 * 1024);
    for (let length; (length = readSync(file, buffer, 0, buffer.length)) > 0;) {
      digest.update(buffer.subarray(0, length));
      size += length;
    }
  } finally {
    closeSync(file);
  }
  requireValue(size > 0 && size <= 4 * 1024 ** 3, "制品为空或超限");
  return { sha256: digest.digest("hex"), size };
}

export function buildUpdate({ target, version, identity, folder, key }) {
  const { url } = location(identity, target, version);
  const file = locateArtifact(folder, target);
  const signature = readFileSync(file + ".sig", "utf8").trim();
  requireValue(
    signature.length < 4096 &&
      signature.length > 0 &&
      Buffer.from(signature, "base64").toString("base64") === signature,
    "缺失或无效的更新签名",
  );
  const { packageRef, channelRef, appIdentifier } = identity;
  const payload = Buffer.from(
    JSON.stringify({
      schema,
      packageRef,
      channelRef,
      appIdentifier,
      version,
      target,
      url,
      ...fingerprint(file),
      signature,
    }),
  );
  return {
    payload: payload.toString("base64"),
    signature: sign(null, Buffer.concat([purpose, payload]), key).toString("base64"),
  };
}

// 增量提示独立签名，不改写已安装的 v1 客户端严格解析的整包 payload。
export function signIndex(bytes, artifactSha256, key) {
  requireValue(bytes.length > 0 && bytes.length <= maxIndexBytes, "索引长度越界");
  const payload = Buffer.from(JSON.stringify({
    schema: deltaSchema,
    artifactSha256,
    size: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  }));
  return {
    payload: payload.toString("base64"),
    signature: sign(null, Buffer.concat([deltaPurpose, payload]), key).toString("base64"),
  };
}

function verifyIndexSignature(delta, artifactSha256, root) {
  requireValue(
    delta && Object.keys(delta).length === 2 &&
      typeof delta.payload === "string" && delta.payload.length <= 1024 &&
      typeof delta.signature === "string" && delta.signature.length === 88,
    "增量索引回据无效",
  );
  const payload = Buffer.from(delta.payload, "base64");
  const signature = Buffer.from(delta.signature, "base64");
  requireValue(
    payload.toString("base64") === delta.payload &&
      signature.toString("base64") === delta.signature &&
      verify(null, Buffer.concat([deltaPurpose, payload]), root, signature),
    "增量索引签名不匹配",
  );
  const data = JSON.parse(payload);
  requireValue(
    data && Object.keys(data).length === 4 && data.schema === deltaSchema &&
      data.artifactSha256 === artifactSha256 &&
      Number.isSafeInteger(data.size) && data.size > 0 && data.size <= maxIndexBytes &&
      typeof data.sha256 === "string" && /^[0-9a-f]{64}$/.test(data.sha256),
    "增量索引与目标制品不符",
  );
  return data;
}

export function verifyUpdate(entry, root, identity) {
  const bytes = Buffer.from(entry.payload, "base64");
  const signature = Buffer.from(entry.signature, "base64");
  requireValue(
    bytes.length < 12_288 &&
      bytes.toString("base64") === entry.payload &&
      signature.toString("base64") === entry.signature &&
      root.asymmetricKeyType === "ed25519" &&
      verify(null, Buffer.concat([purpose, bytes]), root, signature),
    "发行签名不匹配",
  );
  const data = JSON.parse(bytes);
  const { relative, url } = location(identity, data.target, data.version);
  requireValue(
    data.schema === schema &&
      data.url === url &&
      ["packageRef", "channelRef", "appIdentifier"].every((k) => data[k] === identity[k]),
    "制品归属不符",
  );
  const result = { ...data, relative };
  if (Object.hasOwn(entry, "delta")) result.delta = verifyIndexSignature(entry.delta, data.sha256, root);
  return result;
}

export function mergeUpdates(entries, { identity, root, notes = "" }) {
  const manifest = { version: "", notes, desktop: { schema, platforms: {} } };
  requireValue(entries.length && typeof notes === "string" && notes.length <= 4096, "缺少制品或说明过长");
  for (const entry of entries) {
    const data = verifyUpdate(entry, root, identity);
    requireValue(!manifest.version || manifest.version === data.version, "不能混合版本");
    requireValue(!manifest.desktop.platforms[data.target], "不能重复合并同一目标");
    manifest.version = data.version;
    manifest.desktop.platforms[data.target] = entry;
  }
  requireValue(Buffer.byteLength(JSON.stringify(manifest, null, 2)) + 1 <= 64 * 1024, "更新清单超限");
  return manifest;
}
