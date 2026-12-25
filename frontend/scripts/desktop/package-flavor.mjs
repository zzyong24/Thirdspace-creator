import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";

import { releaseIdentity } from "./desktop-update.mjs";

const TOP_LEVEL = new Set([
  "schema", "packageRef", "productRef", "projectKey", "expectedChannelRef",
  "displayName", "theme", "binaryName", "appIdentifier", "keychainService",
  "windowsUpgradeCode", "icons", "growthExpectations", "updates",
]);
const SECRET = /(secret|private.?key|password|token|api.?key|activation.?code)/i;
const REF = /^[a-z0-9][a-z0-9-]{1,62}$/;
const LOCATOR = /^[A-Za-z0-9][A-Za-z0-9._:-]{2,127}$/;
const IDENTIFIER = /^[A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z0-9-]+){2,}$/;
const HASH = /^[a-f0-9]{64}$/;
const GUID = /^[A-F0-9]{8}(?:-[A-F0-9]{4}){3}-[A-F0-9]{12}$/;
const COLOR = /^#[0-9a-fA-F]{6}$/;
const SIDEBAR_THEME_KEYS = new Set([
  "background", "surfaceSubtle", "foreground", "mutedForeground", "border",
  "brand", "brandHover", "brandSoft", "brandForeground",
]);

function fail(message) { throw new Error(`[package-manifest] ${message}`); }
function exactKeys(value, allowed, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(`${label} 必须是对象`);
  for (const key of Object.keys(value)) {
    if (SECRET.test(key)) fail(`${label}.${key} 命中秘密字段规则`);
    if (!allowed.has(key)) fail(`${label} 含未知字段 ${key}`);
  }
}
function text(value, label) {
  if (typeof value !== "string" || !value.trim() || value !== value.trim()) fail(`${label} 必须是非空且无首尾空白的字符串`);
  if (SECRET.test(value)) fail(`${label} 的值疑似包含秘密`);
  return value;
}
function packageTheme(value, label = "theme") {
  if (value === undefined) return undefined;
  exactKeys(value, new Set(["sidebar"]), label);
  exactKeys(value.sidebar, SIDEBAR_THEME_KEYS, `${label}.sidebar`);
  for (const key of SIDEBAR_THEME_KEYS) {
    const color = text(value.sidebar[key], `${label}.sidebar.${key}`);
    if (!COLOR.test(color)) fail(`${label}.sidebar.${key} 必须是 6 位十六进制颜色`);
  }
  return value;
}
function httpsOrigin(value, label) {
  const url = new URL(text(value, label));
  if (url.protocol !== "https:" || url.username || url.password || url.hash || url.search || url.pathname !== "/") {
    fail(`${label} 必须是无凭据、无路径、无查询、无 fragment 的 HTTPS origin`);
  }
  if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(url.hostname) || url.hostname === "localhost") fail(`${label} 不允许 IP/localhost`);
  if (url.port) fail(`${label} 不允许非默认端口`);
  return url.origin;
}

export function validatePackageManifest(input) {
  exactKeys(input, TOP_LEVEL, "manifest");
  if (input.schema !== "creatoros-desktop-package/v1") fail("schema 不受支持");
  if (input.productRef !== "creatoros" || input.projectKey !== "creatoros") fail("商品身份必须为 creatoros");
  if (!REF.test(text(input.packageRef, "packageRef"))) fail("packageRef 格式非法");
  if (!LOCATOR.test(text(input.expectedChannelRef, "expectedChannelRef"))) fail("expectedChannelRef 必须是精确渠道 locator");
  text(input.displayName, "displayName");
  packageTheme(input.theme);
  if (!/^[A-Za-z][A-Za-z0-9_-]{1,63}$/.test(text(input.binaryName, "binaryName"))) fail("binaryName 格式非法");
  if (!IDENTIFIER.test(text(input.appIdentifier, "appIdentifier"))) fail("appIdentifier 格式非法");
  if (!IDENTIFIER.test(text(input.keychainService, "keychainService"))) fail("keychainService 格式非法");
  if (!GUID.test(text(input.windowsUpgradeCode, "windowsUpgradeCode").toUpperCase())) fail("windowsUpgradeCode 必须是固定 GUID");

  exactKeys(input.icons, new Set(["macos", "windows"]), "icons");
  for (const platform of ["macos", "windows"]) {
    const icon = input.icons[platform];
    exactKeys(icon, new Set(["path", "sha256"]), `icons.${platform}`);
    text(icon.path, `icons.${platform}.path`);
    if (!HASH.test(text(icon.sha256, `icons.${platform}.sha256`))) fail(`icons.${platform}.sha256 格式非法`);
  }
  // 渠道包只固化离线品牌名；购买、续费、下载、反馈和客服链接统一由官方
  // runtime 决定。旧渠道清单中仍可能保留这些字段，因此只做兼容性校验，
  // 新渠道不得再把渠道专属外链写进包清单。
  const growthKeys = new Set(["brandName", "purchaseUrl", "renewalUrl", "downloadUrl", "bugFeedbackUrl", "channelSupportUrl"]);
  const requiredGrowthKeys = new Set(["brandName"]);
  exactKeys(input.growthExpectations, growthKeys, "growthExpectations");
  for (const key of requiredGrowthKeys) {
    text(input.growthExpectations[key], `growthExpectations.${key}`);
  }
  for (const key of [...growthKeys].filter((candidate) => !requiredGrowthKeys.has(candidate))) {
    if (input.growthExpectations[key] === undefined) continue;
    const value = text(input.growthExpectations[key], `growthExpectations.${key}`);
    if (key !== "brandName") {
      const url = new URL(value);
      if (url.protocol !== "https:" || url.username || url.password || url.hash) fail(`growthExpectations.${key} 必须是安全 HTTPS URL`);
    }
  }
  exactKeys(input.updates, new Set(["channel", "packageUpdateOrigin", "sharedRuntimeOrigin"]), "updates");
  if (!REF.test(text(input.updates.channel, "updates.channel"))) fail("updates.channel 格式非法");
  input.updates.packageUpdateOrigin = httpsOrigin(input.updates.packageUpdateOrigin, "updates.packageUpdateOrigin");
  input.updates.sharedRuntimeOrigin = httpsOrigin(input.updates.sharedRuntimeOrigin, "updates.sharedRuntimeOrigin");
  return input;
}

export function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

export function compilePackageBrandBuildEnv({ manifest, iconBytes, iconMimeType }) {
  return readPackageBrandBuildEnv(
    compilePackageBrandBuildInput({ manifest, iconBytes, iconMimeType }),
  );
}

export function compilePackageBrandBuildInput({ manifest, iconBytes, iconMimeType }) {
  validatePackageManifest(structuredClone(manifest));
  if (!Buffer.isBuffer(iconBytes) || iconBytes.length === 0) {
    fail("WebView 品牌图标必须是非空 Buffer");
  }
  if (!["image/x-icon", "image/vnd.microsoft.icon"].includes(iconMimeType)) {
    fail("WebView 品牌图标只接受已校验的 ICO");
  }
  return {
    schema: "creatoros-package-brand-build-input/v1",
    packageRef: manifest.packageRef,
    ...(manifest.theme ? { theme: manifest.theme } : {}),
    brandName: manifest.displayName,
    iconMimeType,
    iconBase64: iconBytes.toString("base64"),
    iconSha256: createHash("sha256").update(iconBytes).digest("hex"),
  };
}

export function readPackageBrandBuildEnv(input) {
  if (!input || input.schema !== "creatoros-package-brand-build-input/v1") {
    fail("WebView 品牌编译输入 schema 不受支持");
  }
  if (!REF.test(text(input.packageRef, "packageRef"))) {
    fail("WebView 品牌编译输入 packageRef 格式非法");
  }
  const theme = packageTheme(input.theme, "WebView 品牌编译输入 theme");
  const brandName = text(input.brandName, "brandName");
  if (!["image/x-icon", "image/vnd.microsoft.icon"].includes(input.iconMimeType)) {
    fail("WebView 品牌编译输入只接受已校验的 ICO");
  }
  if (typeof input.iconBase64 !== "string" || !input.iconBase64) {
    fail("WebView 品牌编译输入缺图标内容");
  }
  const iconBytes = Buffer.from(input.iconBase64, "base64");
  if (!iconBytes.length || iconBytes.toString("base64") !== input.iconBase64) {
    fail("WebView 品牌编译输入图标 base64 非法");
  }
  const actualSha256 = createHash("sha256").update(iconBytes).digest("hex");
  if (actualSha256 !== input.iconSha256) {
    fail("WebView 品牌编译输入图标摘要不匹配");
  }
  return {
    NEXT_PUBLIC_CREATOROS_PACKAGE_BRAND_NAME: brandName,
    ...(theme
      ? {
        NEXT_PUBLIC_CREATOROS_PACKAGE_SIDEBAR_THEME: JSON.stringify(theme.sidebar),
      }
      : {}),
    NEXT_PUBLIC_CREATOROS_PACKAGE_BRAND_ICON_DATA_URL:
      `data:${input.iconMimeType};base64,${input.iconBase64}`,
  };
}

export function validateManifestFiles(manifest, manifestPath) {
  const root = dirname(resolve(manifestPath));
  for (const [platform, icon] of Object.entries(manifest.icons)) {
    const path = resolve(root, icon.path);
    if (relative(root, path).startsWith("..")) fail(`icons.${platform}.path 越出清单目录`);
    if (!existsSync(path)) fail(`icons.${platform}.path 不存在: ${path}`);
    if (sha256File(path) !== icon.sha256) fail(`icons.${platform}.sha256 与文件不一致`);
  }
}

export function compilePackagePlan(input, { target }) {
  const manifest = validatePackageManifest(structuredClone(input));
  const iconKey = target.startsWith("windows") ? "windows" : "macos";
  return {
    schema: "creatoros-package-plan/v1",
    target,
    packageIdentity: {
      packageRef: manifest.packageRef,
      displayName: manifest.displayName,
      binaryName: manifest.binaryName,
      appIdentifier: manifest.appIdentifier,
      keychainService: manifest.keychainService,
      windowsUpgradeCode: manifest.windowsUpgradeCode,
      expectedChannelRef: manifest.expectedChannelRef,
      ...releaseIdentity,
    },
    iconKey,
    latestUrl: `${manifest.updates.packageUpdateOrigin}/updates/v2/packages/${manifest.packageRef}/${manifest.updates.channel}/latest.json`,
    runtimeBaseUrl: `${manifest.updates.sharedRuntimeOrigin}/updates/v2/runtime/creatoros/${target}`,
  };
}

export function assertIdentityLock(manifest, lock) {
  if (lock.schema !== "creatoros-package-identity-lock/v1") fail("identity.lock schema 不受支持");
  for (const [key, approved] of Object.entries(releaseIdentity)) {
    if (lock[key] !== approved) fail(`${key} 与已锁定的发行签名身份不符`);
  }
  for (const key of ["packageRef", "appIdentifier", "keychainService", "windowsUpgradeCode"]) {
    if (manifest[key] !== lock[key]) fail(`${key} 已被 identity.lock 固化，禁止变更`);
  }
}
