/** 在隔离副本 backend 下执行 node --import tsx /path/occupancy.mjs .. 。
 * 仓库真实读取池和启动守卫。页面、目录、登录库和进程端口全部为替身。
 * 先看另一请求能否在故障解除前完成，再明确解除并检查没有残留。 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const dir = resolve(process.argv[2], "ai-worker/src/runtime/browser");
const source = ["browser-pool.ts", "chromium-guard.ts"].map(name => resolve(dir, name));
const sha256 = source.map(path => createHash("sha256").update(readFileSync(path)).digest("hex"));
const { createBrowserPool } = await import(pathToFileURL(source[0]).href);
const { guardedLaunch, liveContextCount, assertBrowserProfileIdle } =
  await import(pathToFileURL(source[1]).href);
const session = {
  userId:"test",
  getStateVersioned: async () => ({stateJson:null,revision:null}),
  saveStateVersioned: async () => ({saved:false,revision:null}),
};
const deps = {
  listProfileProcesses: async () => [],
  killPid: async () => assert.fail("不能接管进程"),
  removeFile: async () => {},
};

async function run(kind, id) {
  const root = "/memory/" + kind + "/" + id;
  const first = root+"/p1", spare = root+"/p2";
  const starting = Promise.withResolvers(), stopping = Promise.withResolvers();
  let owned, calls = 0, opened = 0, closed = 0;
  let held = true, unsafe = false, served = false;
  const close = async () => {
    calls++;
    if (held && kind === "closePending") await stopping.promise;
    if (held && (kind === "closeRejected" || (kind === "launchPending" && calls === 1)))
      throw new Error("未确认退出");
    if (held && kind === "active") unsafe = true;
    closed++;
  };
  const pool = createBrowserPool({
    poolDir:root, size:2,
    guardLaunch:(path,start,options) => guardedLaunch(path,start,options,deps),
    wipeMemberStorage:async path => { if (liveContextCount(path)) unsafe = true; },
    launch:async path => {
      opened++;
      if (opened === 1) {
        assert.equal(path, first);
        await starting.promise;
        return {close};
      }
      if (path === first && held && closed === 0) unsafe = true;
      return {close:async () => {closed++;}};
    },
  });
  if (kind === "active") {
    owned = await guardedLaunch(first, async () => {opened++;return {close};}, {}, deps);
  } else {
    const controller = new AbortController();
    const cancelled = assert.rejects(pool.checkout("a.example", session, {signal:controller.signal}), {name:"AbortError"});
    await nextTurn();
    assert.equal(opened, 1);
    controller.abort();
    await cancelled;
    if (kind !== "launchPending") starting.resolve();
  }
  await nextTurn();
  const next = pool.checkout("b.example", session).then(async h => {
    await h.release();
    served = h.memberDir === spare;
  });
  // I/O 均为已知可控 Promise。排空微任务。此刻故障仍未解除。
  await nextTurn();
  const independent = served;
  starting.resolve();
  await nextTurn();
  const recovered = kind !== "launchPending" || liveContextCount(first) === 0;
  const attempts = calls;
  held = false;
  stopping.resolve();
  await owned?.close();
  await nextTurn();
  // 只在最初的关闭已被明确拒绝时，用同一守卫的清理能力模拟重新得到退出确认。
  if (kind === "closeRejected") {
    try { await assertBrowserProfileIdle(first); }
    catch (error) { assert.equal(error.code,"CHROMIUM_PROFILE_LOCKED"); }
  }
  await next;
  await nextTurn();
  await assertBrowserProfileIdle(first);
  await assertBrowserProfileIdle(spare);
  assert.deepEqual(pool.stats(), {size:2,busy:0,queued:0});
  assert.equal(liveContextCount(first) + liveContextCount(spare), 0);
  assert(!unsafe);
  assert.equal(opened, 2);
  assert.equal(closed, opened);
  assert(attempts <= 2);
  return {independent, recovered, attempts, opened, closed};
}
const results = {};
const rounds = 25;
for (const kind of ["closePending","closeRejected","launchPending","active"]) {
  const row = {independent:0,attempts:0,opened:0,closed:0};
  for (let i=0;i<rounds;i++) {
    const point = await run(kind,i);
    if (kind === "launchPending") assert(point.recovered);
    for (const k of Object.keys(row)) row[k] += Number(point[k]);
  }
  results[kind] = row;
}
console.log(JSON.stringify({os:process.platform, node:process.version, sha256, rounds, results}));
