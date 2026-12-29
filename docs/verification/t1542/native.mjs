// 只在新建临时目录生成验收壳，使用产品源码、依赖锁、公钥、1.3.0 版本与 1.3.2 正式清单。
import assert from "node:assert/strict";
import { createHash, createPublicKey } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { officialIdentity, releaseIdentity, verifyUpdate } from "../../../frontend/scripts/desktop/desktop-update.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../../..");
const frontend = join(repo, "frontend");
const shell = join(frontend, "src-tauri");
const root = resolve(process.argv[2]);
const onWindows = process.platform === "win32";
const sha = b => createHash("sha256").update(b).digest("hex");
const read = name => readFileSync(join(root, name));
const write = (name, data) => {
  mkdirSync(dirname(join(root, name)), { recursive: true });
  writeFileSync(join(root, name), data, { mode: 0o600, flag: "wx" });
};
const json = name => JSON.parse(readFileSync(name, "utf8"));
const key = createPublicKey(readFileSync(join(frontend, "branding/trust/creatoros-update-root-20260805.pub.pem")));
const der = key.export({ type: "spki", format: "der" });
assert.equal(sha(der), releaseIdentity.releaseTrustRootSha256);
const previous = json(join(here, "../t1537/receipt.json")).manifest.version;
assert.equal(previous, "1.3.0");
const live = readFileSync(join(here, "../t1539/latest.json"));
assert.equal(sha(live), "c22c2e004c94a9f1118b32c2f8b2bb6f0a57e99da596dcbe62671cb839ce3fe9");
const win = verifyUpdate(JSON.parse(live).desktop.platforms["windows-x86_64"], key, officialIdentity);
assert.equal(win.version, "1.3.2");

const env = {
  ...process.env,
  CARGO_INCREMENTAL: "0", CARGO_TARGET_DIR: join(root, "target"),
  CREATOROS_BUILTIN_PACKAGE_REF: officialIdentity.packageRef,
  CREATOROS_BUILTIN_EXPECTED_CHANNEL_REF: officialIdentity.channelRef,
  CREATOROS_BUILTIN_APP_IDENTIFIER: officialIdentity.appIdentifier,
  CREATOROS_BUILTIN_UPDATE_ENDPOINT: officialIdentity.manifestUrl,
};
delete env.TAURI_CONFIG;
const run = (cmd, args, timeout = 1200000) => execFileSync(cmd, args, {
  cwd: root, stdio: "inherit", env, timeout, windowsHide: true,
});
function createProject() {
  assert(!existsSync(root), "需要新的临时目录");
  mkdirSync(root, { mode: 0o700 });
  write("Cargo.toml", readFileSync(join(here, "probe.toml"), "utf8").replace("PREVIOUS", previous));
  write("build.rs", "fn main() { tauri_build::build() }");
  write("src/root.rs", "const RELEASE_SIDECAR_ROOT:[u8;32]=[" + [...der.subarray(-32)] + "];");
  const conf = json(join(shell, "tauri.conf.json"));
  write("tauri.conf.json", JSON.stringify({
    productName: "CreatorOS Notice Check", version: previous, identifier: "dev.creatoros.noticecheck",
    build: { frontendDist: "dist" }, bundle: { active: false, icon: ["icons/icon.png", "icons/icon.ico"] },
    app: { windows: [], security: { csp: conf.app.security.csp, capabilities: [{
      identifier: "observer", windows: ["main"], permissions: ["core:event:default"],
    }] } },
    plugins: { updater: { pubkey: conf.plugins.updater.pubkey } },
  }));
  for (const path of ["icons/icon.png", "icons/icon.ico", "Cargo.lock"]) write(path, readFileSync(join(shell, path)));
  for (const path of ["manifest", "storage", "protocol", "delta", "delta/transfer"]) {
    const file = "src/desktop_update/" + path + ".rs";
    write(file, readFileSync(join(shell, file)));
  }
  write("src/main.rs", readFileSync(join(here, "native.rs")));
  write("src/latest.json", live);
  write("dist/index.html", '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><link rel="stylesheet" href="./app.css"><div id="root"></div><script src="./app.js"></script></html>');
}
async function bundle() {
  const require = createRequire(join(frontend, "package.json"));
  const postcss = createRequire(require.resolve("@tailwindcss/postcss"))("postcss");
  const from = join(frontend, "src/app/globals.css");
  const css = await postcss([require("@tailwindcss/postcss")({ base: join(frontend, "src") })])
    .process(readFileSync(from), { from });
  write("dist/app.css", css.css);
  await require("esbuild").build({
    entryPoints: [join(here, "journey.tsx")],
    jsx: "automatic", bundle: true, minify: true,
    outfile: join(root, "dist/app.js"), tsconfig: join(frontend, "tsconfig.json"),
    alias: { "@": join(frontend, "src") }, nodePaths: [join(frontend, "node_modules")],
    define: { "process.env.NODE_ENV": '"production"', "process.env": "{}" },
  });
}
async function build() {
  createProject();
  await bundle();
  const sums = () => read("Cargo.lock").toString().match(/^checksum = "[0-9a-f]{64}"/gm);
  const allowed = new Set(sums());
  run("cargo", ["tree", "--depth", "0", "--quiet"]);
  assert(sums().length && sums().every(s => allowed.has(s)), "依赖超出原锁");
  run("cargo", ["build", "--locked", "--release"]);
}
function exercise() {
  const exe = join(root, "target/release/creatoros-notice" + (onWindows ? ".exe" : ""));
  const installer = onWindows ? resolve(process.argv[4]) : null;
  const results = [];
  for (const viewport of ["normal", "small"]) {
    const storage = join(root, viewport);
    mkdirSync(storage, { mode: 0o700 });
    for (const pass of ["first", "reopen"]) {
      run(exe, [storage, viewport, pass, ...(installer ? [installer] : [])], 240000);
      const result = json(join(storage, pass + ".json"));
      assert.equal(result.view.failure, undefined);
      assert(!result.actions.includes("blocked-install"), "保护机制未拦住安装指令");
      assert.equal(result.version, win.version);
      assert.equal(result.reminder.version, result.version);
      assert.equal(result.phase, onWindows ? "ready" : "manual");
      assert.equal(result.bytes, onWindows ? win.size : 0);
      if (pass === "reopen") assert.deepEqual(result.reminder, results.at(-1).reminder);
      console.log(viewport, pass, result.platform, result.runtime, result.phase, result.actions);
      results.push(result);
    }
  }
  write("observations.json", JSON.stringify(results, null, 2) + "\n");
  assert.deepEqual(results.map(({ view }) => [view.width, view.height]),
    [[1440, 900], [1440, 900], [800, 600], [800, 600]], "窗口尺寸不符");
}
if (process.argv[3] === "build") await build();
else if (process.argv[3] === "run") exercise();
else throw Error("参数需要 临时目录 build|run [Windows 安装包]");
