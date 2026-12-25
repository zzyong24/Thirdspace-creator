// 本地装配真实 NativeEditorSurface 与生产版编辑器。通过 Ego Lite 测量，不写业务数据。
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
const frontend = resolve(import.meta.dirname, "../../../frontend");
const require = createRequire(join(frontend, "package.json"));
const { buildSync } = require("esbuild");
const html =
  '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>跨屏编辑回归</title>' +
  '<link rel="stylesheet" href="/shell.css"><body><div id="app"></div><script type="module" src="/app.js"></script></body></html>';
const css = () =>
  ["tokens", "creatoros-system"]
    .map((name) => readFileSync(join(frontend, "src/styles/" + name + ".css"), "utf8"))
    .join("\n") +
  "body{margin:0}#app{height:var(--creatoros-window-height);display:flex;flex-direction:column}main{flex:1;min-height:0;min-width:0}.h-full{height:100%}.w-full{width:100%}.relative{position:relative}output{font-size:12px}";
const server = createServer((req, res) => {
  const route = req.url;
  try {
    if (route === "/startup" || route === "/startup-error") {
      const splash = readFileSync(join(frontend, "src-tauri/placeholder-dist/index.html"), "utf8");
      const sample =
        '<script>window.__creatorosSplashFailure("启动失败","请查看诊断日志","D:/"+ "测试路径".repeat(80) +"/log.txt")</script>';
      return res
        .setHeader("content-type", "text/html")
        .end(route === "/startup" ? splash : splash.replace("</body>", sample + "</body>"));
    }
    if (["/video", "/design"].includes(route))
      return res.setHeader("content-type", "text/html").end(html);
    if (route === "/shell.css") return res.setHeader("content-type", "text/css").end(css());
    if (route === "/app.js")
      return res.setHeader("content-type", "text/javascript").end(
        buildSync({
          stdin: {
            contents: readFileSync(join(import.meta.dirname, "editor.tsx"), "utf8"),
            resolveDir: frontend,
            loader: "tsx",
          },
          format: "esm",
          bundle: true,
          write: false,
          jsx: "automatic",
          define: { "process.env.NODE_ENV": '"production"' },
        }).outputFiles[0].contents,
      );
    if (/^\/reference-editors\/(kuaitu|opencut-classic)\/native\/native\.(js|css)$/.test(route)) {
      const data = readFileSync(join(frontend, "public", route));
      return res
        .setHeader("content-type", route.endsWith(".js") ? "text/javascript" : "text/css")
        .end(data);
    }
    res.writeHead(404).end();
  } catch (e) {
    console.error(e.message);
    res.writeHead(500).end();
  }
});
server.listen(0, "127.0.0.1", () => console.log(server.address().port, process.pid));
