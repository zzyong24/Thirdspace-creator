// 用实测副本做反例，避免给数据改个时间或漏掉一次重试仍能通过验收。
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";
import { checkBefore, checkReceipt, checkRepeat } from "./verify.mjs";
import { replaceRecord } from "./record.mjs";

test("Windows 观察器短暂占用回执时只重做改名", () => {
  const calls = [], delays = [];
  replaceRecord(() => {
    calls.push("rename");
    if (calls.length < 3) throw Object.assign(new Error("busy"), { code: "EPERM" });
  }, "win32", (ms) => delays.push(ms));
  assert.equal(calls.length, 3);
  assert.deepEqual(delays, [20, 40]);
});
test("持续占用必须有限失败，其他错误立即上抛", () => {
  for (const [os, code, attempts] of [
    ["win32", "EPERM", 6], ["win32", "EBUSY", 6], ["win32", "EACCES", 6],
    ["win32", "ENOSPC", 1], ["darwin", "EPERM", 1],
  ]) {
    let calls = 0;
    const cause = Object.assign(new Error("record"), { code });
    assert.throws(() => replaceRecord(() => { calls++; throw cause; }, os, () => {}), (e) => e === cause);
    assert.equal(calls, attempts);
  }
});

const fixture = JSON.parse(readFileSync(new URL("data/mac-business.json", import.meta.url)));
const event = (d, kind) => d.events.find((e) => e.kind === kind).data;
test("原始桌面记录", () => checkReceipt("mac-business", fixture));
test("Windows 必须使用 WebView2，菜单也要紧邻触发器", () => {
  const win = JSON.parse(readFileSync(new URL("data/windows-business.json", import.meta.url)));
  checkReceipt("windows-business", win);
  const missing = structuredClone(win);
  const init = missing.host.launches[0];
  init.children = init.children.filter((c) => !/^msedgewebview2\.exe$/i.test(c.name));
  assert.throws(() => checkReceipt("windows-business", missing), assert.AssertionError);
  event(win, "layout-menu").menu[1] += 80;
  assert.throws(() => checkReceipt("windows-business", win), assert.AssertionError);
});
test("复用同一安装的 Mac 在独立账号组复测", () => {
  const repeat = JSON.parse(readFileSync(new URL("data/mac-repeat.json", import.meta.url)));
  checkRepeat(fixture, repeat);
  const copy = structuredClone(repeat);
  for (const e of copy.events.filter((e) => e.kind === "journey-group"))
    e.data.witness = event(fixture, "journey-group").witness;
  assert.throws(() => checkRepeat(fixture, copy), assert.AssertionError);
  repeat.runtime.entryTime++;
  assert.throws(() => checkRepeat(fixture, repeat), assert.AssertionError);
});
for (const os of ["windows", "mac"]) {
  test(os + " 修复前对照也需完成真实发送并在原任务上恢复", () => {
    const before = JSON.parse(readFileSync(new URL("before/" + os + "-business.json", import.meta.url)));
    checkBefore(before);
    event(before, "journey-restored").sameTask = false;
    assert.throws(() => checkBefore(before), assert.AssertionError);
  });
}
for (const [label, mutate] of Object.entries({
  子进程意外退出: (d) => d.host.launches[1].signals.push({ name: "SIDECAR_EXIT", ms: 55 }),
  原生探针已报错: (d) => d.host.launches[1].signals.push({ name: "T1530_NATIVE_TEST_FAILURE", ms: 55 }),
  缺少载入完成事件: (d) => {
    d.host.launches[1].signals = [];
  },
  首段早于上游正文: (d) => {
    event(d, "journey-turn").firstMs = 1;
  },
  已退出仍在生成: (d) => {
    event(d, "journey-turn").doneMs = 999999999;
  },
  缺少暂停等待时间: (d) => {
    delete event(d, "journey-paused").pauseMs;
  },
  首个限流比点击还早: (d) => {
    d.model.rows[0].receivedAt = d.host.launches[0].started;
  },
  限流后提前发出第四次: (d) => {
    d.model.rows[3].receivedAt = d.model.rows[2].doneAt + 2000;
  },
  重启后丢失原任务: (d) => {
    event(d, "journey-restored").sameTask = false;
  },
  继续时切到了不同任务: (d) => {
    event(d, "journey-restored").task = "different";
  },
  继续时重复提交了原始请求: (d) => {
    event(d, "journey-turn").http.at(-1).intent = "send";
  },
  缺失继续命令: (d) => {
    event(d, "journey-turn").http.shift();
  },
  原任务被重复续跑: (d) => {
    const h = event(d, "journey-turn").http;
    h.unshift(h[0]);
  },
  删除正文请求路径: (d) => {
    event(d, "journey-turn").http = [];
  },
  正文缺少服务器任务标识: (d) => {
    delete event(d, "journey-paused").http[0].task;
  },
  保存失败: (d) => {
    event(d, "journey-source").http[0].status = 500;
  },
  响应早于派发: (d) => {
    event(d, "journey-turn").http[0].headersMs = -100;
  },
  保存遗漏回读: (d) => {
    event(d, "journey-source").http.pop();
  },
  漏测短宽屏: (d) => {
    d.events = d.events.filter((e) => !(e.kind === "layout" && e.data.viewport.height === 900));
  },
  工作台被缩成两栏宽: (d) => {
    event(d, "layout").shellWidth = 760;
  },
  说明文字固定行高: (d) => {
    d.events.find((e) => e.kind === "layout" && e.data.viewport.height === 1440).data.description.lineHeight =
      20;
  },
  菜单水平偏移: (d) => {
    event(d, "layout-menu").menu[0] -= 590;
  },
  菜单坐标模式缺失: (d) => {
    delete event(d, "layout-menu").rectMode;
  },
  分栏重复换算: (d) => {
    event(d, "layout-rail").moved.pixels /= 1.5;
  },
  消息区裁切: (d) => {
    d.events.find((e) => e.kind === "layout" && e.data.input).data.input.clip = 2;
  },
  状态未授权出现额外请求: (d) => {
    d.model.background = 1;
  },
  工作进程未退出: (d) => {
    d.late.remaining.push(d.late.pid);
  },
  只在保存设置时见到Codex进程: (d) => {
    const first = d.events.find((e) => e.data.stage === "codex-1").at;
    d.late.children = d.late.children.filter((p) => p.name !== "codex" || p.firstScan < first);
  },
  Codex进程不属于本次客户端: (d) => {
    for (const child of d.late.children.filter((p) => p.name === "codex")) child.ppid = 1;
  },
})) {
  test(label, () => {
    const copy = structuredClone(fixture);
    mutate(copy);
    assert.throws(() => checkReceipt("mac-business", copy), assert.AssertionError);
  });
}
