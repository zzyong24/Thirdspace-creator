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
  // 固定页面代号与目标标记。记录请求发起与结束，按编号匹配，省略实际查询值。
  const pages = new Set(["/", "/overview", "/intelligence", "/topics", "/projects", "/knowledge", "/assets",
      "/canvases", "/publishing", "/daily-report", "/automations"]);
  // 一条长连接可能完成多次请求。只累计各连接的最终字节，不在计时窗口拷贝正文。
  const sockets = new Set();
  const traffic = {
    connections: 0, receivedBytes: 0, sentBytes: 0, started: 0, expected403: 0, favicon404: 0, other4xx: 0, errors5xx: 0,
  };
  function collect(socket) {
    if (!sockets.delete(socket)) return;
    traffic.receivedBytes += socket.bytesRead;
    traffic.sentBytes += socket.bytesWritten;
  }
  let requestId = 0;
  channel("http.server.request.start").subscribe(({ request }) => {
    const socket = request.socket;
    if (!sockets.has(socket)) {
      traffic.connections++;
      sockets.add(socket);
      socket.once("close", () => collect(socket));
    }
    traffic.started++;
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
    const menu = pages.has(path) && request.headers.rsc === "1";
    const start = menu ? performance.now() : null;
    if (menu || route === "assets" || route === "projects") {
      const h = request.headers;
      meta.prefetch = Boolean(
        h["next-router-prefetch"] ||
          h["next-router-segment-prefetch"] ||
          /prefetch/i.test(h["purpose"] || h["sec-purpose"] || ""),
      );
      const query = new URL(request.url, "http://localhost").searchParams;
      query.delete("_rsc");
      meta.search = route === "assets" && query.getAll("q").length === 1 && query.get("q") === "孤峰_10%";
      if (meta.search) query.delete("q");
      meta.variant = query.size > 0;
      if (menu) meta.page = path;
      else if (route === "projects") {
        meta.html = request.method === "GET" &&
          (h["sec-fetch-dest"] === "document" || /text\/html/i.test(h.accept || ""));
      }
      record("request", meta);
    }
    routes.set(request, { meta, start, icon: path === "/favicon.ico" });
  });
  channel("http.server.response.finish").subscribe(({ request, response }) => {
    count++;
    const observed = routes.get(request);
    const meta = observed?.meta;
    if (response.statusCode >= 500) traffic.errors5xx++;
    else if (response.statusCode === 403 && meta?.requestId === 1) traffic.expected403++;
    else if (response.statusCode === 404 && observed?.icon) traffic.favicon404++;
    else if (response.statusCode >= 400) traffic.other4xx++;
    if (meta?.page) meta.responseMs = performance.now() - observed.start;
    if (meta?.page || meta?.html) meta.status = response.statusCode;
    record("finish", meta);
  });
  setInterval(() => record("sample"), 10000).unref();
  process.once("exit", () => {
    for (const socket of sockets) collect(socket);
    record("exit", { ...identity, traffic });
  });
}
