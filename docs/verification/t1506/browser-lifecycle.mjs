// 在 backend 下执行 node --import tsx ../docs/verification/t1506/browser-lifecycle.mjs [目标仓库根目录]
// 仅运行目标代码的调度逻辑。所有 I/O 端口均在内存中模拟，不读写登录档案，不启动浏览器。
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { resolve } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(
  process.argv[2] ?? fileURLToPath(new URL("../../../", import.meta.url)),
);
const runtime = (name) =>
  import(
    pathToFileURL(resolve(root, "ai-worker/src/runtime/browser", name)).href
  );
const { createBrowserPool } = await runtime("browser-pool.ts");
const { createSharedReadBrowserSessionPool } = await runtime(
  "shared-read-browser-session.ts",
);
const session = { getState: async () => null, saveState: async () => {} };
const rounds = 25;

// 替身仅用 Promise 控制先后关系。检查点在当前微任务排空后，不以毫秒阈值判定阻塞。
async function wipeFailure() {
  const wipe = Promise.withResolvers();
  const stop = new AbortController();
  const order = [];
  let opened = 0,
    closed = 0,
    attempts = 0,
    rejected = false;
  const pool = createBrowserPool({
    size: 1,
    poolDir: "memory",
    launch: async () => {
      opened++;
      return {
        close: async () => {
          closed++;
        },
      };
    },
    wipeMemberStorage: async () => {
      if (++attempts === 1) await wipe.promise;
    },
  });
  await (await pool.checkout("a.example", session)).release();
  const checkout = (domain) =>
    pool.checkout(domain, session, { signal: stop.signal });
  const blocked = checkout("b.example").then(
    (h) => h.release(),
    () => {
      rejected = true;
    },
  );
  const waiting = ["C", "D"].map((id) =>
    checkout("a.example").then(
      async (h) => {
        order.push(id);
        await h.release();
      },
      () => {},
    ),
  );
  await nextTurn();
  assert.equal(pool.stats().queued, 2);
  wipe.reject(new Error("T1506_WIPE"));
  await nextTurn();
  const { busy, queued } = pool.stats();
  const fifo = order.join("") === "CD";
  const ok = rejected && fifo && !busy && !queued && opened === closed;
  stop.abort();
  await Promise.all([blocked, ...waiting]);
  return {
    ok,
    stalled: queued > 0,
    queued,
    fifo,
    closed,
    leaked: opened - closed,
  };
}

async function cancelDuringNewPage() {
  const pending = Promise.withResolvers();
  const stop = new AbortController();
  let opened = 0,
    closed = 0,
    login,
    settled = false;
  const pool = createSharedReadBrowserSessionPool({
    authorize: async (authDir) => ({
      authDir,
      userId: "probe",
      profileKey: "profile",
    }),
    open: async () => {
      opened++;
      const ctx = new EventEmitter();
      ctx.newPage = () => pending.promise;
      ctx.close = async () => {
        closed++;
        if (!settled) pending.reject(new Error("T1506_CONTEXT_CLOSED"));
        ctx.emit("close");
      };
      return ctx;
    },
  });
  const reader = await pool.checkoutRead("profile", stop.signal);
  const page = reader.newPage().catch(() => {
    settled = true;
  });
  const exclusive = pool.checkoutExclusive("profile").then((handle) => {
    login = handle;
  });
  await nextTurn();
  assert.equal(opened, 1);
  stop.abort();
  await nextTurn();
  const stalled = !login || !settled;
  const released = closed === 1;
  // 基线可能互相等待。先记录失败，再主动解除依赖，避免跨轮保留待处理任务。
  if (!settled) pending.reject(new Error("T1506_PROBE_CLEANUP"));
  await Promise.all([page, reader.close(), exclusive]);
  await login.close();
  const ok = !stalled && released && opened === 2 && closed === 2;
  return { ok, stalled, released, closed, leaked: opened - closed };
}

async function closeFailure() {
  const failing = Promise.withResolvers();
  const stop = new AbortController();
  let attempts = 0,
    closed = 0,
    writes = 0,
    secondReturned = false,
    unsafe = false,
    next = false;
  const live = new Set();
  const pool = createBrowserPool({
    size: 1,
    poolDir: "memory",
    wipeMemberStorage: async () => {
      if (live.size) unsafe = true;
    },
    launch: async () => {
      if (live.size) unsafe = true;
      const ctx = {
        storageState: async () => ({ cookies: [{ name: "probe" }] }),
        close: async () => {
          if (++attempts === 1) await failing.promise;
          if (live.delete(ctx)) closed++;
        },
      };
      live.add(ctx);
      return ctx;
    },
  });
  const first = await pool.checkout("a.example", {
    ...session,
    saveState: async () => {
      writes++;
    },
  });
  const releases = Promise.allSettled([
    first.release(),
    first.release().finally(() => {
      secondReturned = true;
    }),
  ]);
  await nextTurn();
  assert.equal(attempts, 1);
  const premature = secondReturned;
  failing.reject(new Error("T1506_CLOSE"));
  await releases;
  const second = pool
    .checkout("b.example", session, { signal: stop.signal })
    .then(
      async (handle) => {
        await handle.release();
        next = true;
      },
      () => {},
    );
  await nextTurn();
  const stalled = pool.stats().queued > 0;
  const leaked = live.size;
  const ok =
    !premature &&
    !unsafe &&
    next &&
    !stalled &&
    !leaked &&
    writes === 1 &&
    closed === 2;
  stop.abort();
  await second;
  const confirmed = closed;
  await Promise.all([...live].map((ctx) => ctx.close()));
  assert.equal(live.size, 0);
  return {
    ok,
    stalled,
    premature,
    unsafe,
    next,
    writes,
    duplicateWrites: Math.max(0, writes - 1),
    closed: confirmed,
    leaked,
  };
}

const result = {
  os: process.platform,
  arch: process.arch,
  node: process.version,
  rounds,
};
const warn = console.warn;
console.warn = (...args) => {
  // 只静音预设的两种故障。任何意料之外的告警原样输出到 stderr。
  if (args.includes("T1506_WIPE") || args.includes("T1506_CLOSE")) return;
  if (args[0] === "[browser-pool] 成员 p1 关闭未确认，暂时隔离") return;
  warn(...args);
};
try {
  for (const probe of [wipeFailure, cancelDuringNewPage, closeFailure]) {
    const totals = (result[probe.name] = {});
    for (let i = 0; i < rounds; i++)
      for (const [key, value] of Object.entries(await probe()))
        totals[key] = (totals[key] ?? 0) + Number(value);
  }
} finally {
  console.warn = warn;
}
console.log(JSON.stringify(result));
