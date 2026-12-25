// 正式页面旅程使用单个 Ego Lite 标签页和新建的隔离数据库，不访问付费查询或修改凭据。
import { verify } from "../t1498/settings-journey.mjs";

async function positioningJourney(name, origin, {viewports}, destination) {
  const { writeFile } = await import("node:fs/promises");
  const task = await useTaskSpace(name);
  const pages = await task.tabs();
  if (pages.length !== 1 || pages[0].label !== "p1" || pages[0].openedBy !== "agent")
    throw Error("需要独立验收空间及本轮创建的页面");
  const p = task.page("p1");
  const until = (fn, arg) => p.waitForFunction(fn, arg, { timeout: 45000 });
  const size = async ({width, height}) => {
    await p.cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    await until(([w,h]) => innerWidth === w && innerHeight === h,[width,height]);
  };
  const ready = () => until(() =>
    document.querySelector('[data-slot="positioning-lookup"]')?.textContent.includes("未配置") &&
    document.querySelector('[data-slot="assistant-engine-status"]')?.textContent.includes("未配置"),
  );
  const captures = [];
  const capture = async (checkpoint, check, draft) => {
    await ready();
    const data = await p.evaluate(async expected => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))));
      await Promise.allSettled(document.getAnimations().filter(a =>
        a.effect?.getTiming().iterations === 1 && a.effect.getComputedTiming().endTime < 1000
      ).map(a => a.finished));
      const slot = key => document.querySelector('[data-slot="' + key + '"]');
      const input = slot("prompt-input"), send = slot("submit-button"), lookup = slot("positioning-lookup");
      const required = slot("assistant-engine-status"), panel = slot("overlay-panel");
      const rect = panel.getBoundingClientRect();
      const errors = [];
      const inside = (el, label) => {
        const box = el.getBoundingClientRect();
        const center = document.elementFromPoint(box.left+box.width/2, box.top+box.height/2);
        if (!box.width || box.top < rect.top-1 || box.left < rect.left-1 || box.bottom > rect.bottom+1 ||
            box.right > rect.right+1 || !(center && (el.contains(center) || (el.disabled && center.contains(el)))))
          errors.push(label + "被遮挡");
      };
      inside(input, "输入");
      inside(send, "发送");
      inside(lookup.querySelector("a"), "可选查询设置");
      inside(required.querySelector("a"), "模型设置");
      const start = slot("positioning-conversation-start");
      if (expected && innerWidth === 800) {
        const bounds = slot("copilot-message-scroll").getBoundingClientRect();
        const choices = start?.querySelectorAll("button[data-mode]") ?? [];
        if (choices.length !== 3) errors.push("未展示三个定位起点");
        for (const button of choices) {
          inside(button, "定位起点");
          const box = button.getBoundingClientRect();
          if (box.top < bounds.top-1 || box.bottom > bounds.bottom+1) errors.push("定位起点超出对话区");
        }
      }
      if (!lookup.innerText.includes("可选") || !required.innerText.includes("定位需要") || !send.disabled ||
          slot("copilot-workspace-required") || !slot("positioning-without-login")) errors.push("前置条件");
      if (input.value !== expected) errors.push("输入变化");
      if (rect.left < 0 || rect.right > innerWidth || rect.bottom > innerHeight ||
          slot("ai-copilot-content").scrollWidth > slot("ai-copilot-content").clientWidth+1)
        errors.push("窗口越界");
      return {
        viewport:{width:innerWidth, height:innerHeight},
        text: [panel.innerText, input.value].filter(Boolean).join("\n"),
        disabled:send.disabled, errors,
      };
    }, draft);
    if (data.errors.length) throw Error(checkpoint + " " + JSON.stringify(data));
    captures.push({checkpoint,check_ids:[check], ...data});
  };
  try {
    const [normal,small,wide] = viewports;
    await size(normal);
    await p.goto(origin + "/accounts", { timeout:90000 });
    await until(()=>document.querySelector("#new-group-name:enabled"));
    await p.fill("#new-group-name","定位体验工作区");
    await until(()=>document.querySelector("#new-group-name + button:enabled"));
    await p.click("#new-group-name + button");
    await until(()=>document.querySelector('[data-slot="sidebar-workspace"]')?.textContent.includes("定位体验工作区"));
    const group = await p.evaluate(()=>localStorage.getItem("creatoros:current-group"));
    if (!group) throw Error("缺少新建账号组");
    await p.goto(origin + "/positioning?copilot=open&surface=positioning", {timeout:90000});
    await capture("定位对话检查文本模型和可选数据源", "start", "");
    await size(small);
    await p.click('[data-slot="positioning-conversation-start"] [data-mode="scratch"]');
    await until(()=>document.querySelector('[data-slot="prompt-input"]')?.value.includes("我想完全从零开始定位"));
    const prefill = await p.evaluate(()=>document.querySelector('[data-slot="prompt-input"]').value);
    await capture("从零开始预填", "prefill", prefill);
    const draft = "我讲历史故事，想让初学者也听得懂。";
    await p.fill('[data-slot="prompt-input"]',draft);
    await until(text=>document.querySelector('[data-slot="prompt-input"]')?.value===text,draft);
    await p.click('[data-slot="positioning-lookup"] a');
    await until(()=>location.pathname==="/settings" && location.search.includes("highlight=everyinfra") &&
      document.querySelector('[data-slot="everyinfra-configuration"]')?.textContent.includes("尚未配置"));
    const settings = await p.evaluate(()=>document.querySelector('[data-slot="everyinfra-configuration"]').innerText);
    if (!settings.includes("万有引擎")) throw Error("没有到达对应设置");
    await p.click('[data-slot="settings-dialog"] [data-slot="dialog-close"]');
    await ready();
    await until(value=>document.querySelector('[data-slot="prompt-input"]')?.value===value,draft);
    await capture("从万有引擎设置返回后仍可编辑", "return", draft);
    await size(wide);
    await capture("超宽屏保留本轮输入", "return", draft);
    await p.click('[data-slot="assistant-engine-status"] a');
    await until(()=>location.pathname==="/settings" && location.search.includes("highlight=assistant-engine") &&
      document.querySelector('[data-slot="settings-dialog"]'));
    await p.click('[data-slot="settings-dialog"] [data-slot="dialog-close"]');
    await ready();
    await until(value=>document.querySelector('[data-slot="prompt-input"]')?.value===value,draft);
    await capture("从模型设置返回后仍可编辑", "return", draft);
    await p.reload();
    await capture("刷新后重读配置", "refresh", "");
    if (group !== await p.evaluate(()=>localStorage.getItem("creatoros:current-group"))) throw Error("工作区改变");
    await writeFile(destination,JSON.stringify({captures,group,runtime:await p.evaluate(()=>navigator.userAgent)}));
  } finally {
    await p.cdp("Emulation.clearDeviceMetricsOverride",{});
  }
}

await verify("T-1500", "docs/features/t1500-positioning-readiness.md", positioningJourney);
