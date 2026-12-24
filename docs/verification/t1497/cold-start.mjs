// 用 node cold-start.mjs <旧 execution-worker.cjs> <新 execution-worker.cjs> [轮数]。
// 只启动真实 IPC worker 并正常关闭，不发送任务。带探针的诊断轮和计时轮分开。
import { fork } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

if (process.env.CREATOROS_T1497_PROBE === "1" && process.send) {
  const require = createRequire(import.meta.url);
  const send = process.send;
  process.send = function (message, ...rest) {
    if (message.type === "ready") {
      const usage = process.cpuUsage();
      const modules = Object.keys(require.cache);
      message = {
        ...message,
        diagnostic: {
          browserLoaded: modules.some((name) =>
            /[/\\]@playwright[/\\]test[/\\]/.test(name),
          ),
          modules: modules.length,
          cpuMs: (usage.user + usage.system) / 1000,
          rssMiB: process.memoryUsage().rss / 1048576,
        },
      };
    }
    return send.call(this, message, ...rest);
  };
} else {
  const [before, after, n = "24"] = process.argv.slice(2);
  if (!before || !after || !Number.isSafeInteger(+n) || +n < 1)
    throw Error("请提供旧、新 worker 路径和正整数轮数");
  const home = await mkdtemp(join(tmpdir(), "creatoros-worker-ready-"));
  const once = (entry, probe) =>
    new Promise((ok, reject) => {
      let sample;
      const start = performance.now();
      const child = fork(resolve(entry), [], {
        cwd: home,
        stdio: ["ignore", "ignore", "inherit", "ipc"],
        serialization: "advanced",
        env: {
          PATH: process.env.PATH,
          HOME: home,
          USERPROFILE: home,
          TMPDIR: home,
          CODEX_HOME: home,
          SystemRoot: process.env.SystemRoot,
          CREATOROS_T1497_PROBE: probe ? "1" : "0",
        },
        execArgv: probe ? ["--import", import.meta.url] : [],
      });
      const timeout = setTimeout(() => child.kill("SIGKILL"), 30000);
      child.on("message", (m) => {
        if (m.type === "ready" && !sample) {
          sample = probe
            ? m.diagnostic
            : +(performance.now() - start).toFixed(3);
          child.disconnect();
        }
      });
      child.on("error", reject);
      child.once("exit", (code, signal) => {
        clearTimeout(timeout);
        if (code === 0 && sample) ok(sample);
        else
          reject(Error("未能收到 ready 或正常关闭 " + String(code ?? signal)));
      });
    });
  try {
    for (const probe of [false, true]) {
      const pairs = [];
      for (let i = 0; i < (probe ? Math.min(8, +n) : +n); i++) {
        const order = i % 2 ? [1, 0] : [0, 1],
          pair = [];
        for (const id of order)
          pair[id] = await once([before, after][id], probe);
        pairs.push(pair);
      }
      console.log(
        JSON.stringify({
          kind: probe ? "ready-diagnostic" : "ready-ms",
          columns: ["before", "after"],
          pairs,
        }),
      );
    }
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}
