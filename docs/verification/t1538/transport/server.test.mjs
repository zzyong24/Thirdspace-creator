import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { request } from "node:https";
import { test } from "node:test";
import { account, host, serve } from "./server.mjs";

const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const file = new URL("server.mjs", import.meta.url);
const pkg = readFileSync(file);
const marker = Buffer.from("{}");
const routes = new Map([
  ["/latest", { kind: "manifest", bytes: marker, size: marker.length, sha256: sha(marker) }],
  ["/index", { kind: "index", bytes: marker, size: marker.length, sha256: sha(marker) }],
  ["/package", { kind: "package", file, size: pkg.length, sha256: sha(pkg) }],
]);
function get({ cert, address }, path, headers = {}, method = "GET") {
  const [ip, port] = address.split(":");
  return new Promise((resolve, reject) => {
    const req = request({ host: ip, port, servername: host, ca: cert, headers: { host, ...headers },
      method, path, agent: false }, res => {
      const chunks = [];
      res.on("data", c => chunks.push(c));
      res.on("error", reject);
      res.on("end", () => resolve({ body: Buffer.concat(chunks), headers: res.headers, status: res.statusCode }));
    });
    req.on("error", reject);
    req.end();
  });
}

test("完整包只计算一次，重查清单单列", async () => {
  const { requests } = await serve(routes, async tls => {
    await get(tls, "/latest");
    const full = await get(tls, "/package");
    assert.deepEqual(full.body, pkg);
    await get(tls, "/latest");
  });
  const data = account(requests, "full", pkg.length);
  assert.equal(data.networkBytes, 2 + pkg.length);
  assert.equal(data.sameVersionBytes, 2);
  assert.throws(() => account(requests, "delta", pkg.length));
});

test("206 按实际缺口计费，HEAD 不含响应体，拒绝重复或无绑定的区间", async () => {
  const { requests } = await serve(routes, async tls => {
    await get(tls, "/latest");
    await get(tls, "/index");
    await get(tls, "/package", {}, "HEAD");
    const prefix = await get(tls, "/package", { range: "bytes=0-2" });
    assert.equal(prefix.status, 206);
    assert.deepEqual(prefix.body, pkg.subarray(0, 3));
    assert.equal(prefix.headers.etag, '"' + sha(pkg) + '"');
    const suffix = await get(tls, "/package", {
      range: "bytes=" + (pkg.length - 5) + "-", "if-range": prefix.headers.etag,
    });
    assert.deepEqual(suffix.body, pkg.subarray(-5));
    await get(tls, "/latest");
  });
  const data = account(requests, "delta", pkg.length);
  assert.equal(data.networkBytes, 12);
  assert.equal(data.localBytes, pkg.length - 8);
  assert.equal(data.rangeRequests, 2);
  assert.equal(data.sameVersionBytes, 2);
  assert.throws(() => account(requests, "full", pkg.length));
  const overlap = [...requests];
  overlap.splice(-1, 0, requests.at(-2));
  assert.throws(() => account(overlap, "delta", pkg.length), /重复下载/);
  requests.at(-2).ifRange = null;
  assert.throws(() => account(requests, "delta", pkg.length), /If-Range/);
});

test("拒绝跨制品复用 ETag", async () => {
  await assert.rejects(serve(routes, async tls => {
    await assert.rejects(get(tls, "/package", { range: "bytes=0-1", "if-range": '"other"' }));
  }), /If-Range/);
});
