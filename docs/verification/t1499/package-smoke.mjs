// 仅在隔离目录中给本机开发构建制作一次性测试回据，不读取任何正式发行材料。
// node docs/verification/t1499/package-smoke.mjs <bundle 目录> <隔离临时目录>
import { generateKeyPairSync } from "node:crypto";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import {
  packFinal,
  writePart,
  assemble,
} from "../../../frontend/scripts/desktop/desktop-update-release.mjs";
import { officialIdentity } from "../../../frontend/scripts/desktop/desktop-update.mjs";

const frontend = resolve(import.meta.dirname, "../../../frontend");
const config = JSON.parse(readFileSync(join(frontend, "src-tauri/tauri.conf.json"), "utf8"));
if (!["darwin", "win32"].includes(process.platform) || !process.argv[2] || !process.argv[3])
  throw Error("需要本机构建和临时目录");
const target =
  (process.platform === "darwin" ? "darwin-" : "windows-") +
  (process.arch === "arm64" ? "aarch64" : "x86_64");
const rootDir = mkdtempSync(join(resolve(process.argv[3]), "cos-1499-full-"));
const folder = join(rootDir, "to-sign"),
  input = join(rootDir, "parts"),
  output = join(rootDir, "isolated");
const keys = join(rootDir, "keys"),
  signFile = join(keys, "synthetic");
const { publicKey: root, privateKey: key } = generateKeyPairSync("ed25519");
const identity = officialIdentity;
const version = config.version;
function signer(args, sign = false) {
  const env = {};
  for (const n of ["SystemRoot", "SYSTEMROOT", "TEMP", "TMP", "TMPDIR", "PATH", "Path", "ComSpec"])
    if (process.env[n]) env[n] = process.env[n];
  env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD = "";
  if (sign) env.TAURI_SIGNING_PRIVATE_KEY = readFileSync(signFile, "utf8").trim();
  const child = spawnSync(
    process.execPath,
    [join(frontend, "node_modules/@tauri-apps/cli/tauri.js"), "signer", ...args],
    { cwd: rootDir, env, stdio: "ignore" },
  );
  if (child.status !== 0) throw Error("测试签名未通过 " + args[0] + " " + child.status);
}
try {
  mkdirSync(keys, { mode: 0o700 });
  mkdirSync(folder);
  const file = packFinal({
    bundle: resolve(process.argv[2]),
    folder,
    target,
    identity,
    version,
    binaryName: config.mainBinaryName,
    displayName: config.productName,
  });
  signer(["generate", "--ci", "-w", signFile]);
  signer(["sign", file], true);
  const updaterKey = readFileSync(signFile + ".pub", "utf8").trim();
  writePart({ folder, target, version, identity, root, key, out: input });
  assemble({ input, output, root, identity, targets: [target], notes: "隔离的完整桌面包回归" });
  const latest = JSON.parse(readFileSync(join(output, "latest.json"), "utf8"));
  const entry = JSON.parse(Buffer.from(latest.desktop.platforms[target].payload, "base64"));
  writeFileSync(
    join(rootDir, "local-fixture.json"),
    JSON.stringify({
      target,
      root: root.export({ format: "der", type: "spki" }).subarray(-32).toString("base64"),
      updaterKey,
      latest,
    }),
  );
  console.log(JSON.stringify({ rootDir, target, version, bytes: entry.size, sha256: entry.sha256 }));
} finally {
  for (const dir of [keys, folder, input]) rmSync(dir, { recursive: true, force: true });
}
