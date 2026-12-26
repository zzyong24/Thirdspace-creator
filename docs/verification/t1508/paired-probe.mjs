/** 跨机器复用同一网页旅程。固定模型只在应用所在机器监听回环地址。
 * 两端由验收终端交换 13 条有限的控制消息，无通用执行接口或额外网络监听。
 */
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as wait } from "node:timers/promises";
import { startProbe } from "./assistant-retry-journey.mjs";

const actions = ["begin", "hold", "reload", "done"];
const step = (n) => n ? actions[(n - 1) % actions.length] : "setup";

export async function serve(id, seedWorkflow) {
  assert.match(id, /^tt-w-pi[a-z0-9-]+$/);
  const dir = join(process.cwd(), "test-" + id);
  assert.equal(await readFile(join(dir, "isolated-creatoros-1502"), "utf8"), "CreatorOS paired test 1502\n");
  const ready = JSON.parse(await readFile(join(dir, id + ".json"), "utf8"));
  assert(ready.mode === "production" && ready.platform === process.platform &&
    ready.missing === 403 && ready.pass === 204 && ready.build && Number.isInteger(ready.port));
  const origin = "http://127.0.0.1:" + ready.port;
  const seed = await seedWorkflow(origin, { createGroup: true, subset: "group" });
  const probe = await startProbe({ origin, group: seed.group, mixed: id.startsWith("tt-w-pi-mixed") });
  const input = createInterface({ input: process.stdin });
  let turn, n = 0;
  const timer = setTimeout(() => input.close(), 320000);
  try {
    for await (const line of input) {
      assert.equal(line.trim(), id + " " + n + " " + step(n));
      if (step(n) === "begin") turn = probe.begin(n === 9);
      else if (n) {
        await probe.inspect(step(n) === "done");
        if (step(n) === "reload") {
          turn.allowedAt = Date.now();
          turn.released = true;
        }
      }
      const data = n ? turn : { group: seed.group, groupName: seed.groupName };
      console.log("START" + n + "X" + Buffer.from(JSON.stringify(data)).toString("base64") + "XEND" + n);
      if (++n === 13) break;
    }
    assert.equal(n, 13);
  } finally {
    clearTimeout(timer);
    input.close();
    await probe.close();
  }
}

export async function connect(base) {
  let n = 0, turn;
  const results = [];
  async function exchange(action) {
    assert.equal(step(n), action);
    const path = base + "." + n++;
    await writeFile(path + ".request", action, { flag: "wx", mode: 0o600 });
    for (let i = 0; i < 450; i++) {
      try {
        return JSON.parse(await readFile(path + ".reply", "utf8"));
      } catch (e) {
        if (e.code !== "ENOENT") throw e;
      }
      await wait(100);
    }
    throw Error("验收终端未确认 " + action);
  }
  const seed = await exchange("setup");
  return { seed, retryHost: {
    paired: true, results,
    async begin(early) {
      turn = await exchange("begin");
      assert.equal(turn.early, early);
      return turn;
    },
    async inspect(done) {
      const reply = await exchange(done ? "done" : turn.id ? "reload" : "hold");
      assert.equal(reply.question, turn.question);
      if (turn.id) assert.equal(reply.id, turn.id);
      Object.assign(turn, reply);
    },
    async close() {},
  } };
}

if (import.meta.main) {
  const { prepareWorkflow } = await import("../t1502/seed-workflow.mjs");
  await serve(process.argv[2], prepareWorkflow);
}
