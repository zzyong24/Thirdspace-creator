// 验证真实操作和裁剪边界。仅在隔离工作区填写未发送的草稿。
import { verify } from "../t1498/settings-journey.mjs";

async function checkTypography(name, origin, { viewports }, destination) {
  const { writeFile } = await import("node:fs/promises");
  const task = await useTaskSpace(name);
  const tabs = await task.tabs();
  if (tabs.length !== 1 || tabs[0].label !== "p1" || tabs[0].openedBy !== "agent")
    throw Error("请使用唯一的独立验收页");
  const p = task.page("p1");
  const until = (fn, arg) => p.waitForFunction(fn, arg, { timeout: 60000 });
  const go = (path) => p.goto(origin + path, { timeout: 90000 });
  const settle = async () => p.evaluate(async () => {
    await document.fonts.ready;
    await Promise.allSettled(document.getAnimations().filter(a => {
      const timing = a.effect?.getComputedTiming();
      return timing && timing.iterations === 1 && timing.endTime < 1000;
    }).map(a => a.finished));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))));
  });
  const size = async ({ width, height }) => {
    await p.cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    await until(([w, h]) => innerWidth === w && innerHeight === h, [width, height]);
    await settle();
  };
  const captures = [];
  const draft = "想拍一条 60 秒的城市散步短片，第一条怎么拍？";
  async function collect(check) {
    for (const viewport of viewports) {
      await size(viewport);
      const row = await p.evaluate(({ check, draft }) => {
        const slot = name => document.querySelector('[data-slot="' + name + '"]');
        const bounds = el => el.getBoundingClientRect();
        const font = el => +(parseFloat(getComputedStyle(el).fontSize) * el.currentCSSZoom).toFixed(1);
        const viewport = { width: innerWidth, height: innerHeight };
        function visible(el, name) {
          if (!el) throw Error("未显示" + name);
          const r = bounds(el);
          let left = 0, top = 0, right = innerWidth, bottom = innerHeight;
          for (let a = el.parentElement; a; a = a.parentElement) {
            const style = getComputedStyle(a), rect = bounds(a);
            if (style.overflowX !== "visible") {
              left = Math.max(left, rect.left);
              right = Math.min(right, rect.right);
            }
            if (style.overflowY !== "visible") {
              top = Math.max(top, rect.top);
              bottom = Math.min(bottom, rect.bottom);
            }
            // 固定弹层跨出工作台的滚动区。面板外的遮挡由实际命中测试判断。
            if (style.position === "fixed") break;
          }
          const clip = Math.max(0, left - r.left, top - r.top, r.right - right, r.bottom - bottom);
          if (r.width < 1 || r.height < 1 || clip > 1)
            throw Error(name + " 在 " + innerWidth + " 被裁切 " + clip + "px");
          const x = r.left + r.width / 2, y = r.top + r.height / 2;
          for (const [px, py] of [[x,y], [r.left+2,y], [r.right-2,y], [x,r.top+2], [x,r.bottom-2]]) {
            const hit = document.elementFromPoint(px, py);
            if (!el.contains(hit)) throw Error(check + " " + innerWidth + " " + name + " 被遮挡 " + hit?.tagName);
          }
          return Math.round(r.height);
        }
        if (document.documentElement.scrollWidth > innerWidth + 1) throw Error("全页横向溢出");
        if (check === "workspace") {
          const title = document.querySelector('[data-page="intelligence"] h1');
          const nav = slot("sidebar-scroll-region");
          const text = title?.innerText.trim();
          if (!text?.includes("内容雷达")) throw Error("工作台未加载");
          if (innerWidth === 1440 && (!nav || nav.scrollHeight > nav.clientHeight + 1))
            throw Error("常规窗口无法同时看到所有导航");
          return { text, viewport, title: font(title), body: font(document.body) };
        }
        const input = slot("prompt-input");
        if (input.value !== draft || font(input) < 16) throw Error("跨屏输入丢失或过小");
        const submit = slot("submit-button");
        const area = slot("copilot-message-scroll");
        const text = [slot("ai-copilot-dialog").querySelector("h2").innerText,
          slot("copilot-header").innerText, input.placeholder, submit.getAttribute("aria-label")]
          .filter(Boolean).join("\n");
        if (!text.includes("历史记录") || !text.includes("新对话")) throw Error("缺少对话操作");
        const height = visible(input, "输入框");
        const inputWidth = Math.round(bounds(input).width);
        if (inputWidth > 1300) throw Error(check + " 输入区过宽 " + inputWidth + "px");
        const send = visible(submit, "发送按钮");
        visible(slot("ai-copilot-close"), "关闭按钮");
        if (bounds(area).height < 92 || area.scrollWidth - area.clientWidth > 1 ||
            (check === "position" && innerHeight <= 500 && bounds(area).width < bounds(slot("ai-copilot-dialog")).width * .85))
          throw Error("消息区不可读");
        return { text, viewport, fontSize: font(input), inputWidth, height, send };
      }, { check, draft });
      captures.push({ checkpoint: check + " " + viewport.width, check_ids: [check], ...row });
    }
  }
  try {
    await size(viewports[0]);
    await go("/accounts");
    await until(() => document.querySelector("#new-group-name:enabled"));
    await p.fill("#new-group-name", "街区拍摄工作区");
    await until(() => document.querySelector("#new-group-name + button:enabled"));
    await p.click("#new-group-name + button");
    await until(() => localStorage.getItem("creatoros:current-group"));
    const group = await p.evaluate(() => localStorage.getItem("creatoros:current-group"));
    await go("/intelligence");
    const loaded = () => until(() => document.querySelector('[data-page="intelligence"] h1')
      && document.querySelector('[data-slot="sidebar-workspace"]')?.textContent.includes("街区拍摄工作区"));
    await loaded();
    await p.reload();
    await loaded();
    await collect("workspace");
    await size(viewports[0]);
    await p.click('[aria-label="打开 AI 助手"]');
    await until(() => document.querySelector('[data-slot="assistant-engine-status"]')?.innerText.includes("模型设置"));
    await p.fill('[data-slot="prompt-input"]', draft);
    await collect("assistant");
    await p.keyboard.press("Escape");
    await until(() => !document.querySelector('[data-slot="overlay-panel"]'));
    await go("/positioning?copilot=open&surface=positioning");
    await until(() => document.querySelector('[data-slot="positioning-conversation-start"]'));
    await p.fill('[data-slot="prompt-input"]', draft);
    await collect("position");
    await p.click('[data-slot="ai-copilot-close"]');
    await until(() => !document.querySelector('[data-slot="overlay-panel"]'));
    if (!group || group !== await p.evaluate(() => localStorage.getItem("creatoros:current-group")))
      throw Error("回到工作区后所属账号组不一致");
    await writeFile(destination, JSON.stringify({ captures, group, runtime: await p.evaluate(() => navigator.userAgent) }));
  } finally {
    await p.cdp("Emulation.clearDeviceMetricsOverride", {});
  }
}

await verify("T-1517", "docs/features/t1517-typography.md", checkTypography);
