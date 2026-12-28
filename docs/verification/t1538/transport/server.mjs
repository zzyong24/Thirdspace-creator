// 只提供三个确定的公开资源，不代理公网。证书仅用于这个回环进程。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { createReadStream, existsSync } from "node:fs";
import { createServer } from "node:https";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

export const host = "creatoros.aitongban.cloud";
const ip = "127.0.0.1";
function certificate() {
  const candidates = process.platform === "win32"
    ? [join(process.env.ProgramFiles || "C:\\Program Files", "Git/usr/bin/openssl.exe")]
    : ["/opt/homebrew/opt/openssl@3/bin/openssl", "/opt/homebrew/bin/openssl"];
  const result = spawnSync(candidates.find(existsSync) || "openssl", [
    "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1",
    "-nodes", "-keyout", "-", "-out", "-", "-days", "1", "-subj", "/CN=Loopback test",
    "-addext", "subjectAltName=DNS:" + host, "-addext", "basicConstraints=critical,CA:FALSE",
    "-addext", "extendedKeyUsage=serverAuth",
  ], { encoding: "utf8", timeout: 30_000, stdio: ["ignore", "pipe", "ignore"],
    env: { ...process.env, MSYS2_ARG_CONV_EXCL: "*" } });
  if (result.status !== 0) throw Error("生成临时 TLS 证书失败，请检查 OpenSSL");
  const cert = result.stdout.match(/-----BEGIN CERTIFICATE-----[^]*?-----END CERTIFICATE-----/)?.[0];
  const key = result.stdout.match(/-----BEGIN PRIVATE KEY-----[^]*?-----END PRIVATE KEY-----/)?.[0];
  if (!key || !cert) throw Error("临时 TLS 证书格式无效");
  return { cert, key };
}

async function send(req, res, routes, requests) {
  const { headers, url, method, socket } = req;
  assert.ok(socket.remoteAddress === ip && socket.servername === host && headers.host === host);
  assert.ok(!headers.authorization && !headers.cookie && !headers["proxy-authorization"]);
  assert.ok(method === "GET" || method === "HEAD");
  const entry = routes.get(url);
  assert.ok(entry, "请求越过本轮制品");
  const { size } = entry;
  const etag = '"' + entry.sha256 + '"';
  const range = headers.range ?? null;
  const ifRange = headers["if-range"] ?? null;
  const ifMatch = headers["if-match"] ?? null;
  let start = 0, end = size - 1;
  if (range !== null) {
    assert.ok(entry.kind === "package" && method === "GET");
    const match = /^bytes=(\d+)-(\d*)$/.exec(range);
    assert.ok(match, "只允许一个字节范围");
    start = Number(match[1]);
    end = match[2] ? Number(match[2]) : end;
    assert.ok(Number.isSafeInteger(start) && Number.isSafeInteger(end) && start <= end && end < size);
    assert.ok(ifRange === null || ifRange === etag, "If-Range 未与当前制品绑定");
    assert.ok(ifMatch === null || ifMatch === etag, "If-Match 未与当前制品绑定");
  }
  const status = range ? 206 : 200;
  const contentRange = range ? `bytes ${start}-${end}/${size}` : null;
  const record = {
    kind: entry.kind, path: url, method, status, range, ifRange, ifMatch, etag, contentRange, bodyBytes: 0,
    acceptEncoding: headers["accept-encoding"] ?? null,
  };
  requests.push(record);
  const t = performance.now();
  res.writeHead(status, {
    "accept-ranges": "bytes", "cache-control": "no-store", etag,
    "content-length": end - start + 1, ...(range ? { "content-range": contentRange } : {}),
  });
  if (method === "HEAD") {
    res.end();
    await once(res, "finish");
  } else {
    const body = entry.bytes
      ? Readable.from([entry.bytes.subarray(start, end + 1)])
      : createReadStream(entry.file, { start, end });
    const meter = new Transform({
      transform(chunk, _, done) {
        record.bodyBytes += chunk.length;
        done(null, chunk);
      },
    });
    await pipeline(body, meter, res);
    assert.ok(res.writableFinished);
    assert.equal(record.bodyBytes, end - start + 1);
  }
  record.responseMs = Math.round(performance.now() - t);
}

// 最后一次同版检查单列。其余请求一律按实际发送的完整响应体计费。
export function account(requests, expected, size) {
  const first = requests[0], last = requests.at(-1);
  assert.equal(requests.filter(r => r.kind === "manifest").length, 2);
  for (const r of [first, last]) {
    assert.ok(r.kind === "manifest" && r.method === "GET" && r.status === 200 && r.bodyBytes > 0);
    assert.equal(r.etag, first.etag);
  }
  const transfer = requests.slice(0, -1);
  const packages = transfer.filter(r => r.kind === "package" && r.method === "GET");
  const sum = rows => rows.reduce((total, r) => total + r.bodyBytes, 0);
  const packageBytes = sum(packages);
  const indexBytes = sum(transfer.filter(r => r.kind === "index"));
  const rangeRequests = packages.filter(r => r.status === 206).length;
  if (expected === "delta") {
    assert.ok(indexBytes > 0 && rangeRequests > 0 && packageBytes < size, "未发生实际增量传输");
    let previous = -1;
    const spans = packages.map((r, i) => {
      assert.equal(r.status, 206, "增量传输发生了整包回退");
      assert.equal(r.etag, packages[0].etag);
      if (i) assert.equal(r.ifRange, r.etag, "后续请求缺少 If-Range 绑定");
      const [, begin, end, total] = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(r.contentRange).map(Number);
      assert.ok(total === size && end - begin + 1 === r.bodyBytes && end < size);
      return [begin, end];
    });
    for (const [begin, end] of spans.sort((a, b) => a[0] - b[0])) {
      assert.ok(begin > previous, "重复下载同一个缺口");
      previous = end;
    }
  } else {
    assert.equal(expected, "full");
    assert.deepEqual(packages.map(r => [r.status, r.bodyBytes]), [[200, size]]);
  }
  const networkBytes = sum(transfer);
  assert.equal(networkBytes, first.bodyBytes + indexBytes + packageBytes);
  return {
    mode: expected, manifestBytes: first.bodyBytes, indexBytes, packageBytes, networkBytes,
    localBytes: size - packageBytes, rangeRequests, sameVersionBytes: last.bodyBytes, requests,
  };
}

export async function serve(routes, visit) {
  const { key, cert } = certificate();
  const requests = [], pending = [], errors = [];
  const server = createServer({ key, cert }, (req, res) => {
    pending.push(send(req, res, routes, requests).catch(error => {
      errors.push(error);
      res.destroy();
    }));
  });
  server.listen(0, ip);
  await once(server, "listening");
  try {
    const result = await visit({ address: ip + ":" + server.address().port, cert });
    await Promise.all(pending);
    if (errors.length) throw errors[0];
    return { requests, result };
  } finally {
    server.close();
    server.closeAllConnections();
  }
}
