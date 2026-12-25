// 只服务合成的测试文件，不读取本地用户配置，不修改系统信任库。
// node docs/verification/t1499/https-smoke.mjs <空目录> [本机IPv4] [额外许可的测试机IPv4]
import { createServer } from "node:https";
import { isIPv4 } from "node:net";
import { generateKeyPairSync } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writePart, assemble } from "../../../frontend/scripts/desktop/desktop-update-release.mjs";

const [directory, host = "127.0.0.1", peer = host] = process.argv.slice(2);
if (!directory || ![host, peer].every(isIPv4) || host === "0.0.0.0")
  throw Error("需要明确的测试目录和地址");
const raw = execFileSync(
  "openssl",
  [
    "req",
    "-x509",
    "-newkey",
    "ec",
    "-pkeyopt",
    "ec_paramgen_curve:prime256v1",
    "-noenc",
    "-keyout",
    "-",
    "-out",
    "-",
    "-days",
    "1",
    "-subj",
    "/CN=CreatorOS isolated TLS fixture",
    "-addext",
    "subjectAltName=IP:" + host,
    "-addext",
    "basicConstraints=critical,CA:FALSE",
    "-addext",
    "extendedKeyUsage=serverAuth",
  ],
  { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
);
const key = raw.match(/-----BEGIN PRIVATE KEY-----[^]*?-----END PRIVATE KEY-----/)[0];
const cert = raw.match(/-----BEGIN CERTIFICATE-----[^]*?-----END CERTIFICATE-----/)[0];
const { publicKey: root, privateKey: signing } = generateKeyPairSync("ed25519");
const fixture = JSON.parse(readFileSync(new URL("./fixtures/desktop-public.json", import.meta.url)));
const target = "windows-x86_64";
const { signature } = JSON.parse(Buffer.from(fixture.latest.desktop.platforms[target].payload, "base64"));
const files = new Map();
const server = createServer({ key, cert }, (req, res) => {
  const record = files.get(req.url);
  if (
    ![host, peer].includes(req.socket.remoteAddress) ||
    req.method !== "GET" ||
    !record ||
    Object.keys(req.headers).some((name) =>
      /authorization|cookie|creatoros|license|machine|project-key|referer/.test(name),
    )
  ) {
    res.writeHead(403).end();
    return;
  }
  const { data, mode } = record;
  console.log("GET", req.url, mode);
  switch (mode) {
    case "redirect":
      return res.writeHead(302, { location: req.url.replace("/redirect/", "/valid/") }).end();
    case "error":
      return res.writeHead(503).end();
    case "oversize":
      return res.end(Buffer.alloc(65537));
    case "short":
      return res
        .writeHead(200, { "content-length": data.length, connection: "close" })
        .end(data.subarray(2));
    case "long":
      return res.end(Buffer.concat([data, Buffer.from("!")]));
    case "tamper":
      return res.end(Buffer.alloc(data.length));
    default:
      return res.end(data);
  }
});
server.listen(0, host, () => {
  const origin = "https://" + host + ":" + server.address().port;
  const prefix = "/updates/v2/packages/cos-test/";
  const folder = join(directory, "source");
  mkdirSync(folder);
  writeFileSync(join(folder, "fixture-setup.exe"), fixture.content);
  writeFileSync(join(folder, "fixture-setup.exe.sig"), signature);
  for (const mode of ["valid", "redirect", "error", "oversize", "short", "long", "tamper"]) {
    const path = prefix + mode + "/";
    const identity = {
      packageRef: "cos-test",
      channelRef: "partner-test",
      appIdentifier: "local.test.creatoros",
      manifestUrl: origin + path + "latest.json",
    };
    const input = join(directory, mode + "-input"),
      output = join(directory, mode);
    writePart({ folder, target, version: "1.3.1", identity, root, key: signing, out: input });
    assemble({ input, output, root, identity, targets: [target], notes: "升级说明仅以纯文本展示" });
    const testManifest = ["redirect", "error", "oversize"].includes(mode);
    files.set(path + "latest.json", {
      mode: testManifest ? mode : "valid",
      data: readFileSync(join(output, "latest.json")),
    });
    const artifact = "desktop/1.3.1/windows-x86_64-setup.exe";
    files.set(path + artifact, { mode, data: readFileSync(join(output, artifact)) });
  }
  writeFileSync(
    join(directory, "https.json"),
    JSON.stringify({
      url: origin + prefix,
      cert,
      root: root.export({ format: "der", type: "spki" }).subarray(-32).toString("base64"),
    }),
    { flag: "wx" },
  );
  console.log("测试源已就绪", process.pid);
});
setTimeout(() => server.close(), 60 * 60 * 1000).unref();
