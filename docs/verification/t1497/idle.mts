/** 空队列，两个聊天执行槽。第一轮巡检结束后记录相同长度的窗口，再于下一次空查后立即关停。 */
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { createDb } from "../../../backend/src/index.ts";
import { createChatWorkerDispatcher } from "../../../backend/src/modules/execution/model-worker-dispatcher.ts";
const { db, client } = await createDb();
const r = (x) => Math.round(x * 100) / 100;
let ready = Promise.withResolvers();
let calls = 0,
  empty = 0,
  requests = 0,
  listen = true;
const observed = new Proxy(db, {
  get(target, prop) {
    if (prop === "transaction")
      return async (...args) => {
        const result = await target.transaction(...args);
        calls++;
        if (result === null) {
          empty++;
          if (listen && empty % 2 === 0) ready.resolve();
        }
        return result;
      };
    return Reflect.get(target, prop, target);
  },
});
const host = createChatWorkerDispatcher(observed, {
  entryPath: "/nonexistent/idle-no-worker",
  workerId: "idle-host",
  budget: { maxCalls: 48, maxTokens: 1000000, deadlineMs: 600000 },
  modelConcurrency: 2,
  tools: {},
  resolveModelCredential: async () => {
    requests++;
    throw Error("待机时不应发起请求");
  },
});
const check = async () => {
  let timer;
  try {
    await Promise.race([
      ready.promise,
      new Promise((_, fail) => {
        timer = setTimeout(() => fail(Error("没有完成空队列轮询")), 6000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};
const memory = () => {
  const { rss, heapUsed } = process.memoryUsage();
  return [r(rss / 2 ** 20), r(heapUsed / 2 ** 20)];
};
let stopped = false;
try {
  host.start();
  await check();
  listen = false;
  await delay(1500);
  global.gc();
  const baseMem = memory(),
    cpu = process.cpuUsage(),
    started = performance.now();
  const previous = [calls, empty];
  await delay(30200);
  const durationMs = r(performance.now() - started),
    usage = process.cpuUsage(cpu),
    beforeGc = memory(),
    reads = [calls - previous[0], empty - previous[1]];
  global.gc();
  const afterGc = memory();
  ready = Promise.withResolvers();
  listen = true;
  await check();
  const stopping = performance.now();
  await host.stop();
  stopped = true;
  const stopMs = r(performance.now() - stopping);
  assert.equal(requests, 0);
  assert(reads[1] > 0 && durationMs < 31500);
  console.log(
    JSON.stringify({
      durationMs,
      cpuMs: r((usage.user + usage.system) / 1000),
      transactions: reads[0],
      emptyClaims: reads[1],
      baseMem,
      beforeGc,
      afterGc,
      stopMs,
      requests,
    }),
  );
} finally {
  if (!stopped) await host.stop();
  await client.close();
}
