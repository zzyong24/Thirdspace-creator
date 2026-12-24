import { bundle } from "./bundle.mjs";
import { createServer } from "node:http";
const files = await bundle();
const codex = process.argv.includes("--codex");
const host = process.argv.includes("--chat")
  ? await (await import("./browser-host.mts")).createBrowserHost(codex)
  : null;
const html =
  '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/a.css"><div id="app"></div><script>localStorage.setItem("creatoros:current-account","timing-only");window.err=[];window.addEventListener("error",e=>window.err.push(e.message))</script><script src="/a.js"></script></html>';
const server = createServer(async (req, res) => {
  const path = req.url.split("?")[0];
  const send = (type, data) => {
    res.writeHead(200, {
      "content-type": type + "; charset=utf-8",
      "cache-control": "no-store",
    });
    res.end(data);
  };
  if (path === "/") return send("text/html", html);
  if (path === "/a.js") return send("text/javascript", files.js);
  if (path === "/a.css") return send("text/css", files.css);
  if (path === "/favicon.ico") {
    res.writeHead(204);
    return res.end();
  }
  if (
    req.method !== "POST" ||
    req.headers.origin !== "http://127.0.0.1:" + server.address().port
  ) {
    res.writeHead(403);
    return res.end();
  }
  try {
    let data = "";
    for await (const chunk of req) data += chunk;
    const body = JSON.parse(data);
    if (path === "/api/chat" && host) {
      await host.chat(body, res);
      return;
    }
    const routing = {
      schemaVersion: 1,
      revision: 0,
      choices: null,
      legacyExecutionEngine: codex ? "codex" : "pi",
      effectiveChoices: {},
      capabilities: [
        {
          capability: "copilot.assist",
          mode: "text",
          status: "ready",
          source: codex ? "codex" : "self",
          reasonCode: null,
        },
      ],
    };
    send(
      "application/json",
      JSON.stringify({
        data: body.id === "settings.modelRouting.get" ? routing : [],
        meta: { requestId: "fixture", page: 0, pageSize: 10, total: 0 },
      }),
    );
  } catch (e) {
    console.error("FIXTURE_FAILURE", e.message?.slice(0, 144));
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
});
async function close() {
  server.closeAllConnections();
  server.close();
  await host?.close();
}
process.once("SIGINT", close);
process.once("SIGTERM", close);
server.listen(0, "127.0.0.1", () =>
  console.log(
    "Listening http://127.0.0.1:" + server.address().port,
    files.js.length,
    files.css.length,
  ),
);
