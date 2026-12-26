/** 只接收 Ego Lite 当前公共搜索页在内存中的快照。分别执行两套真实解析器，无新请求、不写页面内容。 */
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
const chunks = [];
for await (const bytes of process.stdin) chunks.push(bytes);
const { query, engine, url, html, status, elapsed, projection, projectionMs } =
  JSON.parse(Buffer.concat(chunks).toString("utf8"));
assert(["baidu", "duckduckgo"].includes(engine));
const spec = {
  provider: "browser",
  baseUrl: engine === "baidu" ? "https://www.baidu.com/s?wd={q}" : null,
  model: "",
  token: "",
};
const results = [];
for (const source of process.argv.slice(2)) {
  const load = async (file) =>
    import(
      pathToFileURL(
        resolve(source, "ai-worker/src/runtime/browser", file + ".ts"),
      ).href
    );
  const { createBrowserScrapeAdapter } = await load("search-browser");
  let closed = 0,
    screens = 0,
    requests = 0,
    reads = 0,
    dom = 0;
  const adapter = createBrowserScrapeAdapter({
    openContext: async () => ({
      newPage: async () => ({
        goto: async () => {
          requests++;
          return { status: () => status, url: () => url };
        },
        ...(projection
          ? {
              evaluate: async () => {
                dom++;
                return projection;
              },
            }
          : {}),
        content: async () => {
          reads++;
          return html;
        },
        url: () => url,
        screenshot: async () => {
          screens++;
          return new Uint8Array([1]);
        },
      }),
      close: async () => {
        closed++;
      },
    }),
    saveScreenshot: async () => {},
  });
  let rows, reason;
  const start = performance.now();
  try {
    rows = await adapter.search(spec, query, { count: 10, timeoutMs: 120000 });
  } catch (e) {
    reason = /登录墙|反爬/.test(e.message)
      ? "login_or_challenge"
      : /HTTP/.test(e.message)
        ? "http"
        : /查询/.test(e.message)
          ? "query_mismatch"
          : /链接/.test(e.message)
            ? "invalid_links"
            : "unavailable";
  }
  assert.equal(closed, 1);
  assert.equal(requests, 1);
  results.push({
    results: rows?.length ?? null,
    reason,
    closed,
    reads,
    dom,
    parseMs: +(performance.now() - start).toFixed(2),
  });
}
console.log(
  JSON.stringify({
    engine,
    status,
    elapsed,
    projectionMs,
    htmlBytes: Buffer.byteLength(html),
    projectionBytes: projection
      ? Buffer.byteLength(JSON.stringify(projection))
      : 0,
    results,
  }),
);
