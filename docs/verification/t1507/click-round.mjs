/** 单页复用 T-1497 真实点击与刷新回读。Ego 只在 Mac 运行，连接本机服务或已授权的 Windows 本机中继。 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { faultModes, checkStop } from "./faults.mjs";
const [name, space, port, turns, path, mode = "chat"] = process.argv.slice(2);
const count = Number(turns);
assert(
  name &&
    /^\d+$/.test(space) &&
    Number.isSafeInteger(+space) &&
    /^\d+$/.test(port) &&
    +port > 0 &&
    +port < 65536,
);
assert(
  Number.isInteger(count) && count > 0 && count <= 24 && !existsSync(path),
);
assert(["chat", "positioning", ...faultModes].includes(mode));
if (faultModes.includes(mode)) assert.equal(count, 1);
const original = readFileSync(
  new URL("../t1497/verify-model-flow.mjs", import.meta.url),
  "utf8",
);
const start = original.indexOf("async function exercise(");
const setup = original.indexOf(
  '  const { writeFile } = await import("node:fs/promises");',
  start,
);
const page = original.indexOf('  const p = task.page("p1");', setup);
const end = original.indexOf("\nconst turns = Number(", start);
assert(start > 0 && setup > start && page > setup && end > page);
// T-1497 的独立入口会按名称查找或创建空间。这里只复用其页面操作和计时，直接注入已核验的对象。
const exercise =
  original.slice(start, setup) +
  `
  const task = current;
  const { writeFile: save } = await import("node:fs/promises");
  const writeFile = (file, data) => save(file, data, {flag:"wx", mode:0o600});
` +
  original.slice(page, end);
assert(!/\b(?:useTaskSpace|createTaskSpace)\b/.test(exercise));
const positioning = mode === "positioning" || mode === "rate-limit";
const expected = positioning
  ? "过去一年，你最常因哪段工作经历被人请教？请举一个你帮别人解决具体问题的例子。"
  : "48 除以 6 等于 8，每组分到 8 条素材。";
const args = [
  name,
  "http://127.0.0.1:" + port,
  { expected, turns: count, positioning, probeFrames: true,
    probeInput: process.env.CREATOROS_CLICK_PROBE === "1",
    fault: mode === "invalid-tool", authFault: mode === "rate-limit" ? 429 : false,
    verifyTask: faultModes.includes(mode) },
  resolve(path),
];
const task = spawn("ego-browser", ["nodejs"], {
  stdio: ["pipe", "inherit", "inherit"],
  timeout: 285000,
});
const closed = once(task, "close");
task.stdin.end(`const chosen = ${JSON.stringify({ name, id: Number(space) })};
const matches = (await listTaskSpaces()).filter(s=>s.name===chosen.name || s.id===chosen.id);
const target = matches[0];
if (matches.length!==1 || target.name!==chosen.name || target.id!==chosen.id || target.ownership!=="agent") throw Error("先核对原测试空间");
const current = await useTaskSpace(target.name);
if (current.spaceId!==chosen.id) throw Error("测试空间编号已变化");
const tabs=await current.tabs();
if (tabs.length!==1 || tabs[0].label!=="p1" || tabs[0].openedBy!=="agent") throw Error("测试空间已有其他页面");
${exercise}
await exercise(...${JSON.stringify(args)});`);
const [rc] = await closed;
assert.equal(rc, 0);
const results = JSON.parse(readFileSync(path, "utf8"));
if (faultModes.includes(mode)) {
  checkStop(mode, results);
} else {
  assert.equal(results.verified, count);
  assert(results.timings.every(t =>
    t.trusted && t.posts === 1 && t.first > 0 && t.frame >= t.first && t.headers > 0,
  ));
  if (positioning) assert.equal(results.distinct, count);
}
console.log("复验通过", count);
