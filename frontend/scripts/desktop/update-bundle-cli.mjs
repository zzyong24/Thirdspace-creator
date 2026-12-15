#!/usr/bin/env node
// 在受控签名进程中生成待托管目录。无上传动作，参数不接受签名密钥或任意源地址。
import { sign, verify } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { validatePackageManifest, assertIdentityLock } from "./package-flavor.mjs";
import { assertSidecarSigningKey, verifySignedSidecarSync } from "./sign-sidecar.mjs";
import { verifyUpdateArtifact } from "./verify-update-artifact.mjs";
import { generateUpdateBundle } from "./update-bundle.mjs";

const here = fileURLToPath(import.meta.url);
const tauri = resolve(dirname(here), "../../src-tauri");
const readJson = path => JSON.parse(readFileSync(path, "utf8"));

function findArtifact(target, expectedName) {
  const win = target === "windows-x86_64";
  const dir = join(tauri, "target/release/bundle", win ? "nsis" : "macos");
  const files = readdirSync(dir, { withFileTypes: true })
    .filter(f => f.isFile() && f.name.normalize("NFC") === expectedName);
  if (files.length !== 1) throw Error("无法唯一定位 Tauri 更新制品，请通过 --artifact 明确选择");
  return join(dir, files[0].name);
}

export function readBundleOptions(args) {
  const { values } = parseArgs({
    args: args[0] === "--" ? args.slice(1) : args,
    options: Object.fromEntries(["target", "out", "manifest", "artifact", "sidecar", "notes"].map(k => [k, {type: "string"}])),
  });
  const target = values.target?.replace(/^macos-/, "darwin-");
  if (!["darwin-aarch64", "darwin-x86_64", "windows-x86_64"].includes(target) || !values.out) {
    throw Error("用法：update-bundle-cli.mjs --target <平台> --out <目录> [--manifest <渠道清单>] [--artifact <制品>] [--sidecar <资源>] [--notes <说明>]");
  }
  const config = readJson(join(tauri, "tauri.conf.json"));
  let displayName = config.productName;
  let identity = {
    packageRef: "creatoros-official", appIdentifier: config.identifier, expectedChannelRef: "official",
    channel: "stable", packageUpdateOrigin: "https://creatoros.aitongban.cloud",
  };
  if (values.manifest !== undefined) {
    const manifest = validatePackageManifest(readJson(values.manifest));
    assertIdentityLock(manifest, readJson(join(dirname(values.manifest), "identity.lock.json")));
    displayName = manifest.displayName;
    identity = {
      packageRef: manifest.packageRef, appIdentifier: manifest.appIdentifier,
      expectedChannelRef: manifest.expectedChannelRef, channel: manifest.updates.channel,
      packageUpdateOrigin: manifest.updates.packageUpdateOrigin,
    };
  }
  // 文件名按 Tauri 的 productName（渠道显示名）与平台生成，保留空格和非 ASCII。
  // 只在比较时规范化 Mac 文件系统可能拆开的 Unicode 字符，不拼接为 shell 命令。
  const expectedName = (target === "windows-x86_64"
    ? displayName + "_" + config.version + "_x64-setup.exe"
    : displayName + ".app.tar.gz").normalize("NFC");
  const artifact = values.artifact ? resolve(values.artifact) : findArtifact(target, expectedName);
  if (basename(artifact).normalize("NFC") !== expectedName) throw Error("更新文件名与包、版本或平台不一致");
  return {
    ...identity, target, displayName, version: config.version, notes: values.notes ?? "", updaterPublicKey: config.plugins.updater.pubkey,
    artifact,
    sidecar: values.sidecar ? resolve(values.sidecar) : join(tauri, "sidecar.tar.gz"),
    outDir: resolve(values.out),
  };
}

function signRelease(bytes) {
  const {root, key} = assertSidecarSigningKey();
  const signature = sign(null, bytes, key);
  if (!verify(null, bytes, root, signature)) throw Error("更新清单签名自检失败");
  return signature;
}

if (process.argv[1] && resolve(process.argv[1]) === here) {
  let stage = "输入制品或渠道身份检查，请确认已配置 TAURI_SIGNING_PRIVATE_KEY 并生成 Tauri 更新包";
  try {
    const options = readBundleOptions(process.argv.slice(2));
    stage = "Tauri 更新签名检查，请确认签名构建已生成配套 .sig";
    if (!statSync(options.artifact + ".sig").isFile()) throw Error("缺少 Tauri 更新签名");
    stage = "正式密钥环境检查";
    if (!process.env.CREATOROS_UPDATE_ROOT_PRIVATE_KEY_PATH?.trim() || process.env.CREATOROS_LOCAL_PACKAGE === "1") {
      throw Error("更新制品仅接受正式签名进程提供的受控密钥路径");
    }
    stage = "离线资源签名校验";
    verifySignedSidecarSync({tarball: options.sidecar});
    stage = "Tauri 验签、内容分块及更新清单签名";
    const {latestPath, payload} = generateUpdateBundle({
      ...options,
      verifyArtifact: snapshot => {
        stage = "最终安装制品的平台、版本与内层签名检查";
        verifyUpdateArtifact(snapshot, options);
        stage = "内容分块及更新清单签名";
      },
      signPayload: signRelease,
    });
    console.log(JSON.stringify({
      latestPath, target: payload.target, version: payload.version, packageRef: payload.packageRef,
      fullBytes: payload.full.size, recipeBytes: payload.delta?.recipe.size ?? null,
      chunks: payload.delta?.chunks.length ?? 0, published: false,
    }));
  } catch {
    console.error("[update-bundle] " + stage + "失败。未发布更新。");
    process.exitCode = 1;
  }
}
