// 只在隔离的 Node 验收进程内观察。采样相同事件，不改应用路由、请求或响应。
import { channel } from "node:diagnostics_channel";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
const home = process.env.CREATOROS_APP_DATA_DIR;
if (home && process.env.T1502_WITNESS_PID === String(process.ppid)) {
  const trial = process.env.T1502_TRIAL;
  if (!trial || !/^[\w-]+$/.test(trial)) throw Error("缺少测试轮次");
  const log = join(home, "usage-" + trial + ".jsonl");
  let count = 0;
  function record(event, metadata) {
    const { rss, heapUsed } = process.memoryUsage();
    const { userCPUTime, systemCPUTime, maxRSS, fsRead, fsWrite } = process.resourceUsage();
    appendFileSync(
      log,
      JSON.stringify({
        event,
        ...metadata,
        now: Date.now(),
        elapsed: performance.now(),
        count,
        rss,
        heapUsed,
        userCPUTime,
        systemCPUTime,
        maxRSS,
        fsRead,
        fsWrite,
      }) + "\n",
    );
  }
  const identity = { trial, platform: process.platform, pid: process.pid };
  record("start", identity);
  // 只保留计时分组，不记录参数、正文、凭证、文件路径或用户标识。
  const routes = new WeakMap();
  let requestId = 0;
  channel("http.server.request.start").subscribe(({ request }) => {
    const path = request.url?.split("?")[0];
    const route =
      path === "/assets"
        ? "assets"
        : path === "/projects"
          ? "projects"
          : path === "/api/v1/dispatch"
            ? "dispatch"
            : "other";
    const meta = { route, requestId: ++requestId };
    if (route === "assets" || route === "projects") {
      const h = request.headers;
      meta.prefetch = Boolean(
        h["next-router-prefetch"] ||
          h["next-router-segment-prefetch"] ||
          /prefetch/i.test(h["purpose"] || h["sec-purpose"] || ""),
      );
      meta.search = route === "assets" && Boolean(new URL(request.url, "http://localhost").searchParams.get("q"));
      record("request", meta);
    }
    routes.set(request, meta);
  });
  channel("http.server.response.finish").subscribe(({ request }) => {
    count++;
    record("finish", routes.get(request));
  });
  setInterval(() => record("sample"), 10000).unref();
  process.once("exit", () => record("exit", identity));
}
