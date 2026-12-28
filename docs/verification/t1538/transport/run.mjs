// 真实旧包 + 真实目标包，分别以空缓存和给定本地基线调用生产下载模块。
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash, createPublicKey } from "node:crypto";
import { once } from "node:events";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { parseArgs, promisify } from "node:util";
import { fingerprint, maxIndexBytes, officialIdentity, releaseIdentity, verifyUpdate } from "../../../../frontend/scripts/desktop/desktop-update.mjs";
import { buildIndex, verifyIndex } from "../../../../frontend/scripts/desktop/desktop-update-blocks.mjs";
import { build, sha } from "./build.mjs";
import { account, serve } from "./server.mjs";

const usage = "node docs/verification/t1538/transport/run.mjs --from OLD --to NEW --base PATH/sidecar.tar.gz --work NEW_DIR [--data APP_DATA] [--expect delta|full]";
const string = { type: "string" };
const { values: args } = parseArgs({ options: {
  from: string, to: string, base: string, work: string, data: string,
  expect: { ...string, default: "delta" }, help: { type: "boolean" },
} });
if (args.help) {
  console.log(usage);
  process.exit(0);
}
assert.ok(args.from && args.to && args.base && args.work && ["delta", "full"].includes(args.expect), usage);
const os = { win32: "windows", darwin: "darwin" }[process.platform];
const arch = { x64: "x86_64", arm64: "aarch64" }[process.arch];
assert.ok(os && arch, "需要在 Windows 或 Mac 原生平台运行");
const target = os + "-" + arch;
const pub = new URL("../../../../frontend/branding/trust/creatoros-update-root-20260805.pub.pem", import.meta.url);
const key = createPublicKey(readFileSync(pub));
assert.equal(sha(key.export({ type: "spki", format: "der" })), releaseIdentity.releaseTrustRootSha256);
const regular = path => {
  const meta = lstatSync(path);
  assert.ok(meta.isFile() && meta.size > 0, "需要非空常规文件");
  return meta.size;
};
function signed(dir) {
  const latest = resolve(dir, "latest.json");
  assert.ok(regular(latest) <= 65536);
  const bytes = readFileSync(latest);
  const doc = JSON.parse(bytes);
  const entry = doc.desktop?.platforms?.[target];
  assert.ok(entry, "官方合并清单缺少本机平台");
  const offer = verifyUpdate(entry, key, officialIdentity);
  assert.equal(offer.target, target);
  assert.equal(offer.version, doc.version);
  const file = resolve(dir, offer.relative);
  assert.equal(regular(file), offer.size);
  const index = file + ".blocks";
  if (offer.delta) {
    assert.ok(offer.delta.size <= maxIndexBytes);
    assert.equal(regular(index), offer.delta.size);
    assert.deepEqual(fingerprint(index), { sha256: offer.delta.sha256, size: offer.delta.size });
  }
  const receipt = {
    version: offer.version, target, url: offer.url, size: offer.size, sha256: offer.sha256,
    manifestSha256: sha(bytes), index: offer.delta ?? null,
  };
  return { offer, file, index, bytes, receipt };
}

// 无索引的第一代安装包只有提取后才能与本地基线精确比对，流式计算摘要即可。
async function legacySidecar(file) {
  const win = os === "windows";
  const seven = join(process.env.ProgramFiles || "C:\\Program Files", "7-Zip/7z.exe");
  const cmd = win ? (existsSync(seven) ? seven : "7z") : "/usr/bin/tar";
  const argv = win ? ["x", "-so", file, "sidecar.tar.gz"]
    : ["-xOzf", file, "CreatorOS.app/Contents/Resources/sidecar.tar.gz"];
  const child = spawn(cmd, argv, { windowsHide: true, stdio: ["ignore", "pipe", "inherit"], timeout: 600_000 });
  const hash = createHash("sha256");
  let size = 0;
  const [[exit]] = await Promise.all([once(child, "close"), (async () => {
    for await (const part of child.stdout) {
      hash.update(part);
      size += part.length;
    }
  })()]);
  assert.ok(exit === 0 && size > 0, "无法提取旧版 sidecar.tar.gz");
  return { size, sha256: hash.digest("hex") };
}

const old = signed(args.from), next = signed(args.to);
assert.notEqual(old.offer.version, next.offer.version);
assert.notEqual(old.offer.sha256, next.offer.sha256);
if (args.expect === "delta") assert.ok(next.offer.delta, "目标版本没有签名索引");
if (next.offer.delta) verifyIndex(next.file, next.index, next.offer);
const base = resolve(args.base);
assert.equal(basename(base), "sidecar.tar.gz");
regular(base);
const baseline = fingerprint(base);
if (old.offer.delta) {
  assert.equal(sha(buildIndex(old.file, base, old.offer)), old.offer.delta.sha256,
    "旧版安装基线与旧版签名索引不一致");
  baseline.source = "signed-block-index";
} else {
  assert.deepEqual(await legacySidecar(old.file), baseline, "本地基线不是此旧包的安装文件");
  baseline.source = "archive-extraction";
}

const endpoint = new URL(officialIdentity.manifestUrl).pathname;
const path = new URL(next.offer.url).pathname;
const routes = new Map([
  [endpoint, { kind: "manifest", size: next.bytes.length, sha256: sha(next.bytes), bytes: next.bytes }],
  [path, { kind: "package", size: next.offer.size, sha256: next.offer.sha256, file: next.file }],
]);
if (next.offer.delta) routes.set(path + ".blocks", { kind: "index", ...next.offer.delta, file: next.index });

async function trial(binary, data, withBase) {
  const { requests, result } = await serve(routes, async tls => {
    const task = promisify(execFile)(binary, [data], { timeout: 3_900_000, windowsHide: true });
    task.child.stdin.on("error", () => {}); // 子进程提前退出由 execFile 报错。
    task.child.stdin.end(JSON.stringify({
      ...tls, target, from: old.offer.version, to: next.offer.version, manifest: sha(next.bytes),
      sha256: next.offer.sha256, size: next.offer.size, base: withBase ? base : null,
      previous: withBase ? null : { manifest: old.bytes.toString("utf8"), path: old.file },
    }));
    return JSON.parse((await task).stdout);
  });
  assert.equal(result.verifiedPreviousSha256, withBase ? null : old.offer.sha256);
  assert.equal(result.usedBaseArgument, withBase);
  assert.equal(result.sha256, next.offer.sha256);
  assert.equal(result.reconstructedBytes, next.offer.size);
  assert.ok(result.reopened && result.sameVersion);
  const cache = join(data, "desktop-update-v1");
  assert.equal(regular(join(cache, next.offer.sha256 + ".package")), next.offer.size);
  assert.equal(sha(readFileSync(join(cache, "ready.json"))), sha(next.bytes));
  return { ...result, ...account(requests, withBase ? args.expect : "full", next.offer.size) };
}

const work = resolve(args.work);
mkdirSync(work, { mode: 0o700 });
const data = args.data ? resolve(args.data) : join(work, "data");
const full = join(work, "full");
const native = join(work, "native");
if (args.data) {
  assert.ok(lstatSync(data).isDirectory(), "请预先准备独立的 appData 测试目录");
  assert.ok(!lstatSync(join(data, "desktop-update-v1"), { throwIfNoEntry: false }), "不能复用已有更新缓存");
  assert.notEqual(realpathSync(work), realpathSync(data));
} else {
  mkdirSync(data, { mode: 0o700 });
}
try {
  const { binary, receipt } = build(work, key, old.offer.version);
  mkdirSync(full, { mode: 0o700 });
  const control = await trial(binary, full, false);
  rmSync(full, { recursive: true, maxRetries: 3 });
  const measured = await trial(binary, data, true);
  const savedBytes = control.networkBytes - measured.networkBytes;
  if (args.expect === "delta") assert.ok(savedBytes > 0, "增量实收流量没有减少");
  const summary = {
    target, from: old.offer.version, to: next.offer.version, mode: measured.mode,
    fullBytes: control.networkBytes, measuredBytes: measured.networkBytes,
    savedBytes, savedPercent: +(100 * savedBytes / control.networkBytes).toFixed(3),
    fullMs: control.checkDownloadAndVerifyMs, measuredMs: measured.checkDownloadAndVerifyMs,
    ranges: measured.rangeRequests, sha256: next.offer.sha256,
  };
  const report = {
    measuredAt: new Date().toISOString(), protocol: "loopback-https", summary,
    source: receipt, identity: officialIdentity, old: old.receipt, next: next.receipt,
    baseline, noBase: control, withBase: measured,
  };
  writeFileSync(join(work, "report.json"), JSON.stringify(report, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  console.log("T1538_TRANSPORT", JSON.stringify(summary));
} finally {
  for (const dir of [full, native]) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
}
