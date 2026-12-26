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
  function record(event, route) {
    const { rss, heapUsed } = process.memoryUsage();
    const { userCPUTime, systemCPUTime, maxRSS, fsRead, fsWrite } = process.resourceUsage();
    appendFileSync(
      log,
      JSON.stringify({
        event,
        route,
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
  record("start");
  // 只保留计时分组，不记录参数、正文、凭证、文件路径或用户标识。
  const routes = new WeakMap();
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
    routes.set(request, route);
    if (route === "assets" || route === "projects") record("request", route);
  });
  channel("http.server.response.finish").subscribe(({ request }) => {
    count++;
    record("finish", routes.get(request));
  });
  setInterval(() => record("sample"), 10000).unref();
  process.once("exit", () => record("exit"));
}
