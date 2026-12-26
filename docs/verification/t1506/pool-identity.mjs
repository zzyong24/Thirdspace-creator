// 从 backend 执行 node --import tsx ../docs/verification/t1506/pool-identity.mjs [目标仓库根目录]
// 用真实池和真实注入脚本观察持久档案。内存模拟页面、登录库、启动和关闭，不读取本机浏览器。
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runInNewContext } from "node:vm";

const root = resolve(
  process.argv[2] ?? fileURLToPath(new URL("../../../", import.meta.url)),
);
const { createBrowserPool } = await import(
  pathToFileURL(resolve(root, "ai-worker/src/runtime/browser/browser-pool.ts"))
    .href
);
const rounds = 25;
const domain = "example.test",
  other = "other.test";
const state = (domain, label) => ({
  cookies: [],
  origins: label
    ? [
        {
          origin: "https://" + domain,
          localStorage: [{ name: "actor", value: label }],
        },
      ]
    : [],
});
const labelOf = (json) =>
  JSON.parse(json ?? "{}").origins?.[0]?.localStorage?.[0]?.value ?? null;

async function exercise(mode) {
  const physical = new Map();
  let opened = 0,
    closed = 0,
    wipes = 0,
    conflicts = 0,
    readError = false;
  function pool() {
    return createBrowserPool({
      poolDir: "memory",
      size: 1,
      async wipeMemberStorage() {
        wipes++;
        physical.clear();
      },
      async launch() {
        opened++;
        const scripts = [];
        let pageDomain;
        return {
          async addInitScript(source) {
            scripts.push(source);
          },
          async addCookies() {},
          async clearCookies() {},
          async close() {
            closed++;
          },
          navigate(target) {
            pageDomain = target;
            const localStorage = {
              getItem: () => physical.get(target) ?? null,
              setItem: (_key, value) => physical.set(target, value),
            };
            for (const source of scripts)
              runInNewContext(source, {
                window: {
                  location: { origin: "https://" + target },
                  localStorage,
                },
              });
            return localStorage.getItem("actor");
          },
          async storageState() {
            return state(pageDomain, physical.get(pageDomain));
          },
        };
      },
    });
  }
  function session(userId, initial) {
    let generation = 0;
    const write = (json) => {
      s.json = json;
      s.revision = json === null ? null : String(++generation);
    };
    const s = {
      userId,
      replace: (label, target = domain) =>
        write(label ? JSON.stringify(state(target, label)) : null),
      // 同一替身兼容旧版无条件写端口和新版版本条件写端口。
      getState: async () => {
        if (readError) throw Error("read failed");
        return s.json;
      },
      saveState: async (_d, json) => write(json),
      getStateVersioned: async () => ({
        stateJson: await s.getState(),
        revision: s.revision,
      }),
      saveStateVersioned: async (_d, json, expected) => {
        if (expected !== s.revision) {
          conflicts++;
          return { saved: false, revision: s.revision };
        }
        write(json);
        return { saved: true, revision: s.revision };
      },
    };
    s.replace(initial);
    return s;
  }
  let p = pool();
  const a = session("one", "A");
  const first = await p.checkout(domain, a);
  try {
    assert.equal(first.context.navigate(domain), "A");
  } finally {
    if (mode === "late-release") a.replace("B");
    await first.release();
  }
  const coldWipes = wipes;
  let staleShown = false,
    staleSaved = false;
  if (mode === "late-release") staleSaved = labelOf(a.json) !== "B";
  else {
    if (mode === "restart") p = pool();
    const target = mode === "changed-domain" ? other : domain;
    const next = mode === "other-user" ? session("two", "B") : a;
    if (mode === "other-user") next.replace("B"); // 刻意让另一用户的版本号相同。
    if (mode === "logout" || mode === "restart") next.replace(null);
    if (mode === "relogin" || mode === "changed-domain")
      next.replace("B", target);
    if (mode === "read-error") readError = true;
    const wanted = labelOf(next.json),
      version = next.revision;
    const h = await p.checkout(target, next);
    try {
      staleShown = h.context.navigate(target) !== (readError ? null : wanted);
    } finally {
      await h.release();
    }
    staleSaved =
      labelOf(next.json) !== wanted || (readError && version !== next.revision);
  }
  const { busy, queued } = p.stats();
  return {
    staleShown: +staleShown,
    staleSaved: +staleSaved,
    coldWipes,
    extraWipes: wipes - coldWipes,
    conflicts,
    opened,
    closed,
    leaked: opened - closed,
    busy,
    queued,
  };
}
const results = {};
for (const mode of [
  "same",
  "relogin",
  "logout",
  "other-user",
  "restart",
  "late-release",
  "changed-domain",
  "read-error",
]) {
  const totals = {};
  for (let i = 0; i < rounds; i++) {
    const sample = await exercise(mode);
    for (const [key, count] of Object.entries(sample))
      totals[key] = (totals[key] ?? 0) + count;
  }
  results[mode] = totals;
}
console.log(
  JSON.stringify({
    node: process.version,
    platform: process.platform,
    rounds,
    results,
  }),
);
