// 只在隔离的 Node 验收进程内观察。采样相同事件，不改应用路由、请求或响应。
import { channel } from "node:diagnostics_channel";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
const home = process.env.CREATOROS_APP_DATA_DIR;
if (home && process.env.T1502_WITNESS_PID === String(process.ppid)) {
  const log = join(home, "usage-" + process.pid + ".jsonl");
  let count = 0;
  function record(event) {
    const { rss, heapUsed } = process.memoryUsage();
    const { userCPUTime, systemCPUTime, maxRSS, fsRead, fsWrite } = process.resourceUsage();
    appendFileSync(
      log,
      JSON.stringify({
        event,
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
  channel("http.server.response.finish").subscribe(() => {
    count++;
    record("finish");
  });
  setInterval(() => record("sample"), 10000).unref();
  process.once("exit", () => record("exit"));
}
