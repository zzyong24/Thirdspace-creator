// 只生成公开测试向量。用 Tauri 自带工具产生临时测试密钥，丢弃命令输出与私钥。
import { generateKeyPairSync } from "node:crypto";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { spawnSync } from "node:child_process";
import {
  buildUpdate,
  mergeUpdates,
  officialIdentity,
} from "../../../frontend/scripts/desktop/desktop-update.mjs";

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const folder = mkdtempSync(join(tmpdir(), "cos-upgrade-test-"));
const keyFile = join(folder, "test-only.key");
function signer(args) {
  const env = { ...process.env, TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "" };
  delete env.TAURI_SIGNING_PRIVATE_KEY;
  delete env.TAURI_SIGNING_PRIVATE_KEY_PATH;
  const run = spawnSync(
    process.execPath,
    [resolve(repo, "frontend/node_modules/@tauri-apps/cli/tauri.js"), "signer", ...args],
    {
      cwd: folder,
      env,
      timeout: 60_000,
      stdio: "ignore",
    },
  );
  if (run.status !== 0) throw Error("生成临时更新签名失败，步骤 " + args[0]);
}
try {
  const content = "CreatorOS isolated updater test v1.3.1\n";
  const file = join(folder, "CreatorOS_1.3.1_x64-setup.exe");
  writeFileSync(file, content);
  signer(["generate", "--ci", "-w", keyFile]);
  signer(["sign", "-f", keyFile, file]);
  const { publicKey: root, privateKey: key } = generateKeyPairSync("ed25519");
  const entry = buildUpdate({
    target: "windows-x86_64",
    version: "1.3.1",
    folder,
    identity: officialIdentity,
    key,
  });
  const latest = mergeUpdates([entry], { root, identity: officialIdentity });
  writeFileSync(
    new URL("fixtures/desktop-public.json", import.meta.url),
    JSON.stringify(
      {
        content,
        root: root.export({ format: "der", type: "spki" }).subarray(-32).toString("base64"),
        updaterKey: readFileSync(keyFile + ".pub", "utf8").trim(),
        latest,
      },
      null,
      2,
    ) + "\n",
  );
} finally {
  rmSync(folder, { recursive: true, force: true });
}
