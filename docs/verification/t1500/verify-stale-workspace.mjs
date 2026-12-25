// 只在本次测试的本机隔离服务中模拟一个已失效的旧选择。通过真实按钮创建首个组，刷新后检查其归属。
import { strict as assert } from "node:assert";
import { runJourney } from "../t1497/app-harness.mjs";
import { space } from "../t1498/settings-journey.mjs";

async function check(name, origin, _, destination) {
  const { writeFile } = await import("node:fs/promises");
  const task = await useTaskSpace(name);
  const tabs = await task.tabs();
  if (tabs.length !== 1 || tabs[0].label !== "p1" || tabs[0].openedBy !== "agent")
    throw Error("仅允许在当前验收空间单独创建的页面执行");
  const p = task.page("p1");
  const until = (fn, arg) => p.waitForFunction(fn, arg, {timeout:45000});
  const current = "creatoros:current-account";
  const group = "creatoros:current-group";
  const marker = "expired-qa-1500";
  const label = "旧选择恢复验收";
  await p.goto(origin + "/accounts", {timeout:90000});
  await until(() => document.querySelector("#new-group-name:enabled"));
  await p.evaluate(({origin, current, group, marker}) => {
    if (location.origin !== origin || location.hostname !== "127.0.0.1" ||
        localStorage.getItem(group) || localStorage.getItem(current))
      throw Error("需要全新的本机数据目录与独立来源");
    localStorage.setItem(current, marker);
  }, {origin, current, group, marker});
  try {
    await p.reload({timeout:90000});
    await until(() => document.querySelector("#new-group-name:enabled"));
    if (!await p.evaluate(([key,id]) => localStorage.getItem(key) === id, [current,marker]))
      throw Error("没有复现旧选择");
    await p.fill("#new-group-name", label);
    await until(() => document.querySelector("#new-group-name + button:enabled"));
    await p.click("#new-group-name + button");
    await until(key => localStorage.getItem(key) || document.body.innerText.includes("操作没有完成"),group);
    const selected = await p.evaluate(key => localStorage.getItem(key),group);
    if (!selected) throw Error("创建首组失败，旧选择阻断了定位");
    await p.goto(origin + "/positioning?copilot=open&surface=positioning", {timeout:90000});
    const open = () => until(label =>
      document.querySelector('[data-slot="sidebar-workspace"]')?.innerText.includes(label) &&
      document.querySelector('[data-slot="positioning-lookup"]')?.innerText.includes("可选") &&
      document.querySelector('[data-slot="prompt-input"]'), label);
    await open();
    await p.reload({timeout:90000});
    await open();
    const result = await p.evaluate(({group,current,selected}) => ({
      sameGroup:localStorage.getItem(group) === selected,
      staleCleared:!localStorage.getItem(current),
      positioning:!!document.querySelector('[data-slot="positioning-without-login"]'),
      workspaceRequired:!!document.querySelector('[data-slot="copilot-workspace-required"]'),
    }), {group,current,selected});
    await writeFile(destination, JSON.stringify(result));
  } finally {
    await p.evaluate(({origin,current,marker}) => {
      if (location.origin === origin && localStorage.getItem(current) === marker) localStorage.removeItem(current);
    }, {origin,current,marker});
  }
}

const result = await runJourney(check, {}, undefined, space);
assert.deepEqual(result, {sameGroup:true,staleCleared:true,positioning:true,workspaceRequired:false});
console.log(JSON.stringify(result));
