// Rust 联测专用。在临时目录内构造两版离线资源。只用测试密钥，不运行生成的制品。
import {createHash, generateKeyPairSync, sign} from "node:crypto";
import {execFileSync} from "node:child_process";
import {copyFileSync, existsSync, linkSync, mkdirSync, readFileSync, writeFileSync} from "node:fs";
import {createServer} from "node:http";
import {join} from "node:path";
import {gzipSync} from "node:zlib";
import {verifyWindowsResources} from "./verify-update-artifact.mjs";
import {MAGIC, DOMAIN, digestTarball} from "./sign-sidecar.mjs";
import {generateUpdateBundle} from "./update-bundle.mjs";
import {createStableSidecar} from "./update-sidecar.mjs";

const scratch = process.argv[2];
const runtime = join(scratch, "runtime");
mkdirSync(runtime);
const root = generateKeyPairSync("ed25519");
const installer = generateKeyPairSync("ed25519");
const keyId = Buffer.from("test-key");
const publicBytes = key => key.publicKey.export({type:"spki",format:"der"}).subarray(-32);
const b64 = data => Buffer.from(data).toString("base64");
const updaterKey = b64("untrusted comment: fixture\n" + b64(Buffer.concat([
  Buffer.from("Ed"), keyId, publicBytes(installer),
])) + "\n");

function minisign(bytes) {
  const digest = createHash("blake2b512").update(bytes).digest();
  const comment = "timestamp:12345678";
  const sig = sign(null, digest, installer.privateKey);
  const global = sign(null, Buffer.concat([sig, Buffer.from(comment)]), installer.privateKey);
  return b64(["untrusted comment: fixture",b64(Buffer.concat([Buffer.from("ED"),keyId,sig])),
    "trusted comment: " + comment,b64(global),""].join("\n"));
}

// 固定的不可压缩样本，确保每轮运行的分块和字节量相同。
const bytes = Buffer.alloc(16 * 1024 * 1024);
let x = 71;
for (let i = 0; i < bytes.length; i += 4) {
  x ^= x << 13;
  x ^= x >>> 17;
  x ^= x << 5;
  bytes.writeUInt32LE(x >>> 0, i);
}
writeFileSync(join(runtime,"runtime.bin"),bytes);
writeFileSync(join(runtime,"app.js"),"old");
await createStableSidecar({sourceDir:runtime, tarball:join(scratch,"installed.tar.gz")});
writeFileSync(join(runtime,"app.js"),"const title = '新版本';\n".repeat(100));
const sidecar = join(scratch,"sidecar.tar.gz");
await createStableSidecar({sourceDir:runtime,tarball:sidecar});

const hash = digestTarball(sidecar);
writeFileSync(sidecar+".sig",Buffer.concat([
  MAGIC,hash,sign(null,Buffer.concat([DOMAIN,hash]),root.privateKey),
]));

// 可选的真实 NSIS 容器联测。只在隔离目录生成并拆包，禁止运行安装器。
function windowsArchive(artifact) {
  const env = {PATH:process.env.PATH, NSISDIR:process.env.NSISDIR, SystemRoot:process.env.SystemRoot,
    HOME:scratch, TMPDIR:scratch, TMP:scratch, TEMP:scratch, LANG:"en_US.UTF-8"};
  const settings = {env,cwd:scratch,timeout:120000,stdio:"pipe"};
  const input = [
    "Unicode true", "SetCompress off", 'Name "Fixture"', 'OutFile "Test-setup.exe"',
    'VIProductVersion "1.2.1.0"', 'VIAddVersionKey "ProductVersion" "1.2.1"',
    'VIAddVersionKey "ProductName" "Fixture"', "Section", 'SetOutPath "$INSTDIR"',
    'File "sidecar.tar.gz"', 'File "sidecar.tar.gz.sig"', "SectionEnd", "",
  ].join("\n");
  writeFileSync(join(scratch,"fixture.nsi"),input);
  execFileSync("makensis",["-V1","-NOCONFIG","fixture.nsi"],settings);
  verifyWindowsResources((_, args) => {
    execFileSync(process.platform === "win32" ? "7z" : "7zz",args,settings);
  },artifact,{sidecar},"C:\\Windows");
}

// macOS 联测使用真实的 App Bundle 和临时 ad hoc 签名。二进制只是系统 true 的副本。
function darwinArchive(artifact) {
  const app = join(scratch,"Test.app");
  const contents = join(app,"Contents");
  const resources = join(contents,"Resources");
  mkdirSync(resources,{recursive:true});
  mkdirSync(join(contents,"MacOS"));
  copyFileSync("/usr/bin/true",join(contents,"MacOS","Fixture"));
  linkSync(sidecar,join(resources,"sidecar.tar.gz"));
  linkSync(sidecar+".sig",join(resources,"sidecar.tar.gz.sig"));
  writeFileSync(join(contents,"Info.plist"),[
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<plist version="1.0"><dict>',
    '<key>CFBundleIdentifier</key><string>cloud.aitongban.creatoros</string>',
    '<key>CFBundleExecutable</key><string>Fixture</string>',
    '<key>CFBundlePackageType</key><string>APPL</string>',
    '<key>CFBundleShortVersionString</key><string>1.2.1</string>',
    '<key>CFBundleVersion</key><string>1</string>',
    '</dict></plist>',
  ].join(""));
  const options = {env:{PATH:"/usr/bin:/bin", COPYFILE_DISABLE:"1"}, timeout:120000, stdio:"pipe"};
  execFileSync("/usr/bin/codesign",["--force","--sign","-","--timestamp=none",app],options);
  execFileSync("/usr/bin/tar",["-czf",artifact,"-C",scratch,"Test.app"],options);
}

const recipes = new Set();
const outDir = join(scratch,"host");
for (const target of ["darwin-aarch64","windows-x86_64"]) {
  const win = target === "windows-x86_64";
  const artifact = join(scratch,win ? "Test-setup.exe" : "Test.app.tar.gz");
  if (!win && process.platform === "darwin" && process.arch === "arm64") {
    darwinArchive(artifact);
  } else if (win && process.env.CREATOROS_UPDATE_NSIS_SAMPLE === "1") {
    windowsArchive(artifact);
  } else {
    const sample = Buffer.concat([Buffer.from(win ? "MZfixture":"Test.app"), readFileSync(sidecar), Buffer.alloc(39,123)]);
    writeFileSync(artifact,win ? sample : gzipSync(sample));
  }
  const file = readFileSync(artifact);
  writeFileSync(artifact + ".sig",minisign(file));
  linkSync(artifact,join(scratch,target + ".expected"));
  const {payload} = generateUpdateBundle({target,artifact,sidecar,outDir,updaterPublicKey:updaterKey,
    version:"1.2.1",notes:"保存并更新",packageRef:"creatoros-official",appIdentifier:"cloud.aitongban.creatoros",
    expectedChannelRef:"official",channel:"stable",packageUpdateOrigin:"https://creatoros.aitongban.cloud",
    signPayload:raw=>sign(null,raw,root.privateKey)});
  recipes.add(payload.delta.recipe.sha256);
}

let sent = 0;
const server = createServer((req,res) => {
  if (req.url === "/bytes") {
    res.end(String(sent));
    sent = 0;
    return;
  }
  if (!/^\/updates\/v2\/packages\/creatoros-official\/stable\/(?:darwin-aarch64|windows-x86_64)\/(?:latest\.json|objects\/[a-f0-9]{64})$/.test(req.url)
      || !existsSync(join(outDir,req.url))) return res.writeHead(404).end();
  const content = readFileSync(join(outDir,req.url));
  if (req.url.includes("/objects/")) {
    sent += content.length;
    if (req.headers["x-test-damage"] === "yes" && recipes.has(req.url.split("/").at(-1))) content[0] ^= 1;
  }
  res.end(content);
});
server.listen(0,"127.0.0.1",() => {
  process.stdout.write(JSON.stringify({port:server.address().port,root:b64(publicBytes(root)),updaterKey,
    wrongSignature:minisign(Buffer.from("wrong"))})+"\n");
});
process.stdin.resume();
process.stdin.once("end",() => { server.close(); server.closeAllConnections(); });
