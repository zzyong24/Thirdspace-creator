// 有界的 A/B 验收。每轮依次启动两份独立应用，待同一个 Ego 任务完成本轮核验后全部关闭。
// 用法见验证报告。只接受 copy-gallery 创建的两个样本，不操作安装目录。
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { existsSync, readFileSync, realpathSync, writeFileSync, renameSync } from "node:fs";
import { join, relative, isAbsolute } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
const [source, lab, a, b, label, first, amount, snapshot, baseline, candidate, pa, pb] =
  process.argv.slice(2);
const root = realpathSync(source),
  work = realpathSync(lab);
const start = Number(first),
  count = Number(amount);
assert.match(label, /^[a-z][a-z0-9]{0,24}$/);
assert.match(snapshot, /^[a-f0-9]{64}$/);
for (const revision of [baseline, candidate]) assert.match(revision, /^[a-f0-9]{40}$/);
assert.notEqual(baseline, candidate);
assert(Number.isInteger(start) && start >= 0 && Number.isInteger(count) && count > 0 && count <= 30);
assert.match(a, /^test-[mw]sa\d*$/);
assert.match(b, /^test-[mw]sb\d*$/);
const rel = relative(root, work);
assert(!isAbsolute(rel) && !rel.startsWith("..") && (rel === "" || rel === "lab"));
const samples = { A: a, B: b },
  ports = { A: Number(pa ?? 0), B: Number(pb ?? 0) };
const revisions = { A: baseline, B: candidate };
const service = join(import.meta.dirname, "app-service.mjs");
const hash = (data) => createHash("sha256").update(data).digest("hex");
const seeds = [a, b].map((home) => {
  const raw = readFileSync(join(work, home, "seed.json"));
  const parsed = JSON.parse(raw);
  assert(
    parsed.fileVerified && [26, 20000].includes(parsed.assets) && parsed.counts["assets.uploads.complete"] === parsed.assets,
  );
  return hash(raw);
});
assert.equal(seeds[0], seeds[1]);
const size = JSON.parse(readFileSync(join(work, a, "seed.json"))).assets;
// 未修的基准在事故规模重启时无法提供页面。常用规模始终使用原基准。
const control = size === 20000 ? "prod-a1" : "prod-a";
let interrupted = false;
for (const signal of ["SIGTERM", "SIGINT"])
  process.once(signal, () => {
    interrupted = true;
  });
for (let launch = start; launch < start + count; launch++) {
  const trial = label + "x" + launch;
  const mark = join(work, "pair-" + trial);
  const states = {},
    running = [];
  const check = () => {
    assert(!interrupted && !existsSync(mark + ".abort"), "本轮已中止");
    for (const { child } of running)
      assert(child.exitCode === null && !child.signalCode, "隔离应用未保持运行");
  };
  for (const suffix of [".ready.json", ".done", ".abort", ".closed.json"])
    assert(!existsSync(mark + suffix), "避免覆盖旧证据");
  const order = launch % 2 ? "BA" : "AB";
  const publish = (suffix, value) => {
    const file = mark + suffix;
    writeFileSync(file + ".part", JSON.stringify(value), { flag: "wx", mode: 0o600 });
    renameSync(file + ".part", file);
  };
  let error;
  try {
    for (const key of order) {
      check();
      const home = join(work, samples[key]);
      const target = join(home, trial);
      assert(!existsSync(target + ".stop") && !existsSync(target + ".json"));
      const build = join(root, key === "A" ? control : "prod-b");
      const child = spawn(process.execPath, [service, build, home, trial, String(ports[key])], {
        stdio: ["ignore", "inherit", "inherit"],
        windowsHide: true,
      });
      const closed = once(child, "close");
      running.push({ child, closed, target, key });
      const deadline = Date.now() + 360000;
      while (!existsSync(target + ".json")) {
        check();
        assert(Date.now() < deadline, "双端验收等待应用就绪超时");
        await pause(200);
      }
      const info = JSON.parse(readFileSync(target + ".json"));
      assert(
        info.owner === child.pid &&
          info.missing === 403 &&
          info.pass === 204 &&
          info.mode === "production",
      );
      ports[key] ||= info.port;
      assert.equal(ports[key], info.port);
      states[key] = { ...info, revision: revisions[key], snapshot, size, seedHash: seeds[0] };
    }
    assert.notEqual(states.A.build, states.B.build);
    assert.notEqual(ports.A, ports.B);
    publish(".ready.json", { trial, launch, order, states });
    console.log("PAIR_READY", trial, ports.A, ports.B);
    const deadline = Date.now() + 3 * 3600000;
    while (!existsSync(mark + ".done")) {
      check();
      assert(Date.now() < deadline, "未收到本轮验收记录");
      await pause(800);
    }
    check();
  } catch (e) {
    error = e;
  } finally {
    for (const { target } of running) writeFileSync(target + ".stop", "", { mode: 0o600 });
    const exits = await Promise.all(
      running.map(async ({ closed, key }) => {
        const [code, signal] = await closed;
        return { key, code, signal };
      }),
    );
    publish(".closed.json", { trial, launch, order, states, exits, error: error?.message });
    console.log("PAIR_CLOSED", trial, JSON.stringify(exits));
    if (!error)
      for (const { code, signal } of exits)
        assert(code === 0 || code === 143 || signal === "SIGTERM", "停止应用异常");
  }
  if (error) throw error;
}
