// Rust 联测专用。构造两版离线资源与模拟外壳，不生成可运行的应用，不接收任何真实签名输入。
import {createHash, generateKeyPairSync, sign} from "node:crypto";
import {existsSync, linkSync, mkdirSync, readFileSync, writeFileSync} from "node:fs";
import {createServer} from "node:http";
import {join} from "node:path";
import {gzipSync} from "node:zlib";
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

const recipes = new Set();
const outDir = join(scratch,"host");
for (const target of ["darwin-aarch64","windows-x86_64"]) {
  const win = target === "windows-x86_64";
  const artifact = join(scratch,win ? "Test-setup.exe" : "Test.app.tar.gz");
  const sample = Buffer.concat([Buffer.from(win ? "MZfixture":"Test.app"), readFileSync(sidecar), Buffer.alloc(39,123)]);
  const file = win ? sample : gzipSync(sample);
  writeFileSync(artifact,file);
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
