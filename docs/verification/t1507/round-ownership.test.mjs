import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

// 运行两个实际入口。用内存模块替换网络、子进程和竞争发生的文件操作。
let counter = 0;
async function invoke(file, args, overrides) {
  const url = new URL(file, import.meta.url);
  url.search = String(++counter);
  const key = "__t1507_test_" + counter;
  const ports = `globalThis.${key}`;
  const modules = {
    "node:child_process": `export const spawn = ${ports}.spawn`,
    "node:http": `export const createServer = () => ${ports}.server`,
    "node:fs": `export * from 'node:fs'; export const {mkdirSync,symlinkSync,readFileSync} = ${ports}`,
    "../t1497/loopback.mts":
      "export const respond = () => { throw Error('不应有请求') }",
  };
  const server = new EventEmitter();
  server.listen = () => queueMicrotask(() => server.emit("listening"));
  server.address = () => ({ port: 1 });
  server.close = server.closeAllConnections = () => {};
  globalThis[key] = { ...fs, server, spawn: assert.fail, ...overrides };
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL === url.href && Object.hasOwn(modules, specifier))
        return {
          shortCircuit: true,
          url: "data:text/javascript," + encodeURIComponent(modules[specifier]),
        };
      return next(specifier, context);
    },
  });
  const argv = process.argv;
  try {
    process.argv = [process.execPath, file, ...args];
    await import(url.href);
  } finally {
    process.argv = argv;
    hook.deregister();
    delete globalThis[key];
  }
}
function labFor(t) {
  const lab = fs.realpathSync(
    fs.mkdtempSync(join(tmpdir(), "creatoros-1507-ownership-")),
  );
  t.after(() => fs.rmSync(lab, { recursive: true, maxRetries: 4 }));
  return lab;
}
const id = "tt-owned";
function desktop(t) {
  const lab = labFor(t),
    root = join(lab, "prod-a");
  const dist = join(root, "ai-worker/dist");
  const entry = join(root, "frontend/.next/standalone/frontend");
  fs.mkdirSync(dist, { recursive: true });
  fs.mkdirSync(entry, { recursive: true });
  fs.writeFileSync(join(dist, "execution-worker.cjs"), "");
  return {
    rt: join(lab, "test-" + id),
    runtime: join(entry, "runtime"),
    receipt: join(lab, id + "-runs.json"),
    dist,
    run: (overrides) => invoke("./desktop-round.mjs", [root, id], overrides),
  };
}
test("实验结束复用桌面宿主现有采样，只导出本轮内存计数，不导出进程和请求", async t=>{
  const {rt,run,receipt}=desktop(t);
  await run({
    spawn(){
      fs.writeFileSync(join(rt,id+".json"),JSON.stringify({build:"isolated",app:102}));
      const events=[
        {event:"start",trial:id,pid:102,platform:process.platform,now:1,rss:100,heapUsed:60,maxRSS:1},
        {event:"finish",now:4,rss:300,heapUsed:68,maxRSS:3,route:"private"},
        {event:"finish",now:7,rss:200,heapUsed:67,maxRSS:3,route:"private"},
      ];
      fs.writeFileSync(join(rt,"usage-"+id+".jsonl"),events.map(r=>JSON.stringify(r)).join("\n")+"\n");
      const child = new EventEmitter();
      queueMicrotask(()=>child.emit("close",0));
      return child;
    },
  });
  const data=JSON.parse(fs.readFileSync(receipt,"utf8"));
  assert.deepEqual(data.memory,{samples:3,peakKiB:3,beforeModelKiB:null,lastRss:200,lastHeap:67});
});
test("正常结束只写本轮收据，保留构建和代码，销毁临时目录与链接", async (t) => {
  const { rt, run, receipt, runtime, dist } = desktop(t);
  await run({
    spawn() {
      assert.equal(fs.realpathSync(runtime), dist);
      fs.writeFileSync(
        join(rt, id + ".json"),
        JSON.stringify({ build: "fixture" }),
      );
      fs.writeFileSync(
        join(rt, id + "-diagnostic.log"),
        "CHAT_FIXTURE 隔离诊断 CHAT_FIXTURE",
      );
      const child = new EventEmitter();
      queueMicrotask(() => child.emit("close", 0));
      return child;
    },
  });
  assert.deepEqual(JSON.parse(fs.readFileSync(receipt, "utf8")), {
    mode: "chat",
    os: process.platform,
    build: "fixture",
    runs: [],
    codes: ["CHAT_FIXTURE"],
  });
  assert.ok(!fs.existsSync(rt) && !fs.existsSync(runtime));
});
test("同编号竞争失败不碰另一轮目录、诊断或收据", async (t) => {
  const { rt, run, receipt } = desktop(t);
  await assert.rejects(
    run({
      mkdirSync(path, options) {
        if (path === rt) {
          fs.mkdirSync(rt);
          fs.writeFileSync(
            join(rt, "isolated-creatoros-1502"),
            "CreatorOS paired test 1502\n",
          );
        }
        return fs.mkdirSync(path, options);
      },
    }),
    { code: "EEXIST" },
  );
  assert.ok(fs.existsSync(rt));
  assert.ok(!fs.existsSync(receipt));
});
test("另一轮抢先链接到相同 dist，不删除链接、不产生收据，回收自己的目录", async (t) => {
  const { rt, run, receipt, runtime, dist } = desktop(t);
  await assert.rejects(
    run({
      symlinkSync(...args) {
        fs.symlinkSync(...args);
        fs.symlinkSync(...args);
      },
    }),
    { code: "EEXIST" },
  );
  assert.equal(fs.realpathSync(runtime), dist);
  assert.ok(!fs.existsSync(receipt) && !fs.existsSync(rt));
});
test("运行时别的进程写了同名收据，不覆盖且仍清理本轮目录和链接", async (t) => {
  const { rt, run, receipt, runtime } = desktop(t);
  await assert.rejects(
    run({
      spawn() {
        fs.writeFileSync(receipt, "other");
        const child = new EventEmitter();
        queueMicrotask(() => child.emit("close", 0));
        return child;
      },
    }),
    { code: "EEXIST" },
  );
  assert.equal(fs.readFileSync(receipt, "utf8"), "other");
  assert.ok(!fs.existsSync(rt) && !fs.existsSync(runtime));
});
test("原链接和目录被替换，固定标记与链接目标相同也不能删", async (t) => {
  const { rt, run, receipt, runtime, dist } = desktop(t);
  await assert.rejects(
    run({
      spawn() {
        fs.renameSync(runtime, runtime + "-first");
        fs.symlinkSync(
          dist,
          runtime,
          process.platform === "win32" ? "junction" : "dir",
        );
        fs.renameSync(rt, rt + "-first");
        fs.mkdirSync(rt);
        fs.writeFileSync(
          join(rt, "isolated-creatoros-1502"),
          "CreatorOS paired test 1502\n",
        );
        const child = new EventEmitter();
        queueMicrotask(() => child.emit("close", 0));
        return child;
      },
    }),
    /归属/,
  );
  assert.equal(fs.realpathSync(runtime), dist);
  assert.ok(fs.existsSync(rt) && !fs.existsSync(receipt));
});

// 捕获传给 Ego 的代码，注入内存空间。任何页面访问都在取得模拟对象时停止。
async function click(t, output) {
  let script;
  await assert.rejects(
    invoke(
      "./click-round.mjs",
      ["lab", "7", "1", "1", output ?? join(labFor(t), "click.json")],
      {
        readFileSync(...args) {
          const original = fs.readFileSync(...args);
          if (!output) return original;
          // 只为写入冲突用例替换实际页面操作，保留入口的空间及落盘路径。
          return (
            original.slice(0, original.indexOf("  const until =")) +
            '  await writeFile(destination, "test");\n}' +
            original.slice(original.indexOf("\nconst turns = Number("))
          );
        },
        spawn() {
          const child = new EventEmitter();
          child.stdin = {
            end(code) {
              script = code;
              queueMicrotask(() => child.emit("close", 1));
            },
          };
          return child;
        },
      },
    ),
    { code: "ERR_ASSERTION" },
  );
  assert.ok(script);
  if (!output) {
    const original = fs.readFileSync(
      new URL("../t1497/verify-model-flow.mjs", import.meta.url),
      "utf8",
    );
    const start = original.indexOf('  const p = task.page("p1");');
    const end = original.indexOf("\nconst turns = Number(", start);
    assert.ok(
      start > 0 && end > start && script.includes(original.slice(start, end)),
      "T-1497 自取得页面起的操作、计时和刷新回读必须原样复用",
    );
  }
  const AsyncFunction = (async () => {}).constructor;
  return new AsyncFunction(
    "listTaskSpaces",
    "useTaskSpace",
    "createTaskSpace",
    script,
  );
}
const space = { name: "lab", id: 7, ownership: "agent" };
const task = {
  spaceId: 7,
  tabs: async () => [{ label: "p1", openedBy: "agent" }],
  page() {
    throw Error("已取得指定模拟页");
  },
};
test("点击只使用核对过的那个空间对象，不重新按名称查找或新建", async (t) => {
  const exercise = await click(t);
  let acquisitions = 0;
  await assert.rejects(
    exercise(
      async () => [space],
      async () => {
        assert.equal(++acquisitions, 1);
        return task;
      },
      assert.fail,
    ),
    /已取得指定模拟页/,
  );
});
test("按名称拿到的对象编号改变时，不获取页面", async (t) => {
  const exercise = await click(t);
  await assert.rejects(
    exercise(
      async () => [space],
      async () => ({ ...task, spaceId: 8 }),
      assert.fail,
    ),
    /测试空间/,
  );
});
test("找不到空间、同名歧义、归属不符均不接管，已有其他页面时停止", async (t) => {
  const exercise = await click(t);
  for (const listing of [
    [],
    [space, { ...space, id: 8 }],
    [{ ...space, ownership: "user" }],
  ]) {
    await assert.rejects(
      exercise(async () => listing, assert.fail, assert.fail),
      /原测试空间/,
    );
  }
  const extra = {
    ...task,
    tabs: async () => [...(await task.tabs()), { label: "p2" }],
  };
  await assert.rejects(
    exercise(
      async () => [space],
      async () => extra,
      assert.fail,
    ),
    /已有其他页面/,
  );
});
test("点击收据路径在执行期间被占用，不覆盖先到的文件", async (t) => {
  const path = join(labFor(t), "click.json");
  const exercise = await click(t, path);
  fs.writeFileSync(path, "other");
  await assert.rejects(
    exercise(
      async () => [space],
      async () => ({ ...task, page: () => ({}) }),
      assert.fail,
    ),
    { code: "EEXIST" },
  );
  assert.equal(fs.readFileSync(path, "utf8"), "other");
});
