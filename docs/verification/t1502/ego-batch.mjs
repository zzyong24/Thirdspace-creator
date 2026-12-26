// 只调 Ego Lite，复用指定工作区内的唯一验收页，按预定顺序执行有限次配对。
// macOS 等待 app-pair 发布 ready。Windows 读已校验的同一标记，由操作者回传 done。
import { execFileSync } from "node:child_process";
import { strict as assert } from "node:assert";
import { readFileSync, existsSync, writeFileSync, realpathSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { parseArgs } from "node:util";
const names = [
  "root",
  "platform",
  "label",
  "prefix",
  "first",
  "count",
  "snapshot",
  "control",
  "candidate",
  "size",
  "space",
  "space-id",
  "memory-pairs",
  "a",
  "b",
];
const { values: arg } = parseArgs({
  options: {
    ...Object.fromEntries(names.map((n) => [n, { type: "string" }])),
    menu: { type: "boolean" },
  },
});
const root = realpathSync(arg.root);
const { platform, label, prefix, snapshot, control, candidate, space } = arg;
const win = platform === "win32";
assert(win || platform === "darwin");
for (const name of [label, prefix]) assert.match(name, /^[a-z][a-z0-9-]{1,30}$/);
const size = Number(arg.size),
  first = Number(arg.first),
  count = Number(arg.count),
  id = Number(arg["space-id"]);
assert([26, 20000].includes(size));
const memory = Number(arg["memory-pairs"] ?? 0);
assert(Number.isInteger(memory) && memory >= 0 && memory <= 20 && memory % 2 === 0);
if (memory) assert(!arg.menu && first === 0 && count === 1);
else assert.equal(Boolean(arg.menu),size === 26,"26 条页面必须含菜单，2 万条页面只测素材");
assert(
  Number.isInteger(first) &&
    Number.isInteger(count) &&
    first >= 0 &&
    count > 0 &&
    first + count <= 23,
);
assert(space && Number.isInteger(id) && id > 0);
const ports = win ? { A: Number(arg.a), B: Number(arg.b) } : {};
if (win)
  assert(
    ports.A !== ports.B &&
      Object.values(ports).every((n) => Number.isInteger(n) && n > 0 && n < 65536),
  );
assert.match(snapshot, /^[a-f0-9]{64}$/);
assert.notEqual(control, candidate);
const results = join(root, "results");
const file = join(
  root,
  "lab",
  "test-" + (win ? "w" : "m") + (size === 26 ? "a" : "sc"),
  "seed.json",
);
const sha = createHash("sha256").update(readFileSync(file)).digest("hex");
const moduleURL = new URL("./real-gallery.mjs", import.meta.url).href;
const q = JSON.stringify;
const launches = [34, 33, 33];
const load = (f) =>
  existsSync(f)
    ? readFileSync(f, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((s) => JSON.parse(s))
    : [];
const seed = JSON.parse(readFileSync(file));
assert(seed.fileVerified && seed.assets === size);
for (let i = first; i < first + count; i++) {
  const trial = label + "x" + i;
  const mark = join(win ? results : join(root, "lab"), (win ? "w-" : "") + "pair-" + trial);
  const start = Date.now();
  while (!existsSync(mark + ".ready.json")) {
    assert(!existsSync(mark + ".closed.json") && Date.now() - start < 740000, "未就绪");
    await pause(1200);
  }
  assert(
    !existsSync(mark + ".done") &&
      !existsSync(mark + ".abort") &&
      !existsSync(mark + ".closed.json"),
  );
  const s = JSON.parse(readFileSync(mark + ".ready.json"));
  assert(s.launch === i && s.trial === trial && s.order === (i % 2 ? "BA" : "AB"));
  const fixtures = {};
  for (const key of ["A", "B"]) {
    const st = s.states[key];
    assert.equal(st.revision, key === "A" ? control : candidate);
    assert.equal(st.platform, platform);
    assert.equal(st.seedHash, sha);
    assert.equal(st.size, size);
    assert.equal(st.snapshot, snapshot);
    assert(st.pass === 204 && st.missing === 403 && st.build);
    fixtures[key] = {
      origin: "http://127.0.0.1:" + (ports[key] || st.port),
      seedHash: sha,
      snapshot,
      build: st.build,
      platform,
      revision: st.revision,
      file,
    };
  }
  const cold = i < 20;
  const out = join(results, prefix + (memory ? "-memory" : cold ? "-cold" : "-hot") + ".jsonl");
  const menuOut = arg.menu ? out.replace(".jsonl", "-menu.jsonl") : undefined;
  if (i === 20 && size === 20000) {
    // 留出两个十秒采样边界。期间只记录原有服务活动，页面没有访问新进程。
    console.log("IDLE_START", trial, new Date().toISOString());
    await pause(625000);
    console.log("IDLE_END", trial, new Date().toISOString());
  }
  async function batch(phase, pair) {
    const opts = {
      fixtures,
      start: pair,
      pairs: 1,
      phase,
      launch: i,
      out,
      menuOut,
      memory: Boolean(memory),
      withSearch: true,
    };
    const before = load(out);
    assert(
      !before.some((r) => r.launch === i && r.phase === phase && r.pair === pair),
      "样本已存在",
    );
    const js = [
      "const task=await useTaskSpace(" + q(space) + ");",
      "const tabs=await task.tabs();",
      "if(task.spaceId!==" +
        id +
        "||tabs.length!==1||tabs[0].label!=='p1'||tabs[0].openedBy!=='agent')throw Error('验收页变化');",
      "const p=task.page('p1');",
      "const {galleryPairs}=await import(" + q(moduleURL) + ");",
      "await galleryPairs(p," + q(opts) + ");",
    ].join("\n");
    console.log("PAIR_START", trial, phase, pair, new Date().toISOString());
    execFileSync("ego-browser", ["nodejs"], {
      input: js + "\n",
      stdio: ["pipe", "inherit", "inherit"],
      timeout: 900000,
    });
    const added = load(out).slice(before.length);
    assert.equal(added.length, 4);
    const order = pair % 2 ? "BA" : "AB";
    assert(
      added.every(
        (r, k) =>
          r.launch === i &&
          r.pair === pair &&
          r.phase === phase &&
          r.key === order[Math.floor(k / 2)] &&
          r.search === !!(k % 2) &&
          r.data?.valid && !r.error && (memory ? !!r.memory : !r.memory),
      ),
    );
    if (menuOut) {
      const items = load(menuOut).filter(
        (r) => r.launch === i && r.pair === pair && r.phase === phase,
      );
      assert.equal(items.length, 22);
      assert(items.every((r) => r.data?.valid));
    }
    console.log("PAIR_END", trial, phase, pair, new Date().toISOString());
  }
  if (memory) {
    for (let j = -2; j < memory; j++) await batch(j < 0 ? "warm" : "hot", j);
  } else if (cold) await batch("cold", i);
  else {
    const n = i - 20,
      base = launches.slice(0, n).reduce((a, b) => a + b, 0);
    for (const warm of [-2, -1]) await batch("warm", warm);
    for (let j = 0; j < launches[n]; j++) await batch("hot", base + j);
  }
  writeFileSync(mark + ".done", "", { flag: "wx", mode: 0o600 });
  console.log("BATCH_DONE", trial);
}
