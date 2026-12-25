// 真实项目的编辑、版本读回、编导分栏及窄窗输入保留。只在本轮隔离账号组操作。
import { writeFileSync } from "node:fs";
import { strict as assert } from "node:assert";
import { runJourney } from "../t1497/app-harness.mjs";
import { space } from "./settings-journey.mjs";

export async function project(name, origin, options, destination) {
  const { writeFile } = await import("node:fs/promises");
  const task = await useTaskSpace(name);
  const pages = await task.tabs();
  if (pages.length !== 1 || pages[0].label !== "p1" || pages[0].openedBy !== "agent")
    throw Error("需要独立验证页");
  const p = task.page("p1");
  const until = (fn, arg) => p.waitForFunction(fn, arg, { timeout: options.timeout });
  const go = (path) => p.goto(origin + path, { timeout: options.timeout });
  const size = async (width, height, deviceScaleFactor = 1) => {
    await p.cdp("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor,
      mobile: false,
    });
    await until(([w, h]) => innerWidth === w && innerHeight === h, [width, height]);
    await p.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))),
    );
  };
  const result = {};
  const saveResult = () => writeFile(destination, JSON.stringify(result));
  const slot = (k) => '[data-slot="' + k + '"]';
  const enter = async (key) => {
    await until(
      (key) => document.querySelector('[data-slot="' + key + '"]')?.getBoundingClientRect().width > 0,
      key,
    );
  };
  const title = "跨屏尺寸核对";
  const text = "第一段要在小窗口里看得清，也能在大屏上继续编辑。";
  const draft = "给文章加一个合适的标题";
  try {
    await size(1440, 900);
    await go("/accounts");
    await until(() => document.querySelector("#new-group-name:enabled"));
    await p.fill("#new-group-name", "项目适配验证");
    await until(() => document.querySelector("#new-group-name + button:enabled"));
    await p.click("#new-group-name + button");
    await until(() =>
      document.querySelector('[data-slot="sidebar-workspace"]')?.textContent.includes("项目适配验证"),
    );
    console.log("新建项目");
    await size(760, 480);
    await go("/projects/new");
    await until(() => document.querySelector('[data-overlay-panel="new-project"] input[name="name"]'));
    await p.fill('input[name="name"]', title);
    await p.fill('textarea[name="brief"]', "小窗起稿并在大屏上继续创作");
    await p.click('[data-overlay-panel="new-project"] button[type=submit]');
    await enter("script-prosemirror");
    await p.click(slot("script-prosemirror"));
    await p.keyboard.type(text);
    await until(() => !!document.querySelector('[data-slot="editor-save-button"]:enabled'));
    result.edit = await p.evaluate(() => {
      const editor = document.querySelector('[data-slot="script-prosemirror"]');
      const first = editor.querySelector("p").getBoundingClientRect();
      const save = document.querySelector('[data-slot="editor-save-button"]');
      const rect = save.getBoundingClientRect();
      return {
        line: editor.contains(document.elementFromPoint(first.x + 10, first.y + first.height / 2)),
        button: save.contains(
          document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2),
        ),
        length: editor.innerText.trim().length,
      };
    });
    await p.click(slot("editor-save-button"));
    await until(() => !!document.querySelector('[data-slot="draft-pane"] [data-save-status="saved"]'));
    const base = await p.evaluate(() => location.pathname);
    await p.reload({ timeout: options.timeout });
    await until(() => document.querySelector('[data-slot="draft-pane"]')?.innerText.includes("分镜脚本"));
    if (!(await p.evaluate(() => !!document.querySelector('[data-slot="script-prosemirror"]'))))
      await p.click('loc=role:button[name="纯文本稿"]');
    await until(
      (text) => document.querySelector('[data-slot="script-prosemirror"]')?.innerText.trim() === text,
      text,
    );
    result.reloaded = true;
    console.log("项目编导栏");
    result.chat = [];
    for (const [width, height, dpr] of [
      [760, 480],
      [800, 600],
      [1024, 680],
      [1280, 480],
      [1366, 568],
      [1280, 720],
      [1440, 900],
      [1680, 1050, 1.5],
      [1920, 1080],
      [2560, 1370],
      [3840, 2160, 2],
      [3440, 1370],
    ]) {
      await size(width, height, dpr);
      if (width < 1280 || height <= 640) {
        await enter("draft-rail-mobile-trigger");
        await p.click(slot("draft-rail-mobile-trigger"));
      }
      await enter("prompt-input");
      await p.fill('[data-slot="draft-chat-rail"] [data-slot="prompt-input"]', draft);
      const m = await p.evaluate(() => {
        const el = document.querySelector('[data-slot="draft-chat-rail"]');
        const rect = (k) => el.querySelector('[data-slot="' + k + '"]').getBoundingClientRect();
        const box = rect("ai-copilot-content"),
          btn = rect("submit-button"),
          msg = rect("copilot-message-scroll"),
          input = rect("prompt-input");
        const draft = el.querySelector('[data-slot="prompt-input"]');
        return {
          width: innerWidth,
          height: innerHeight,
          rail: Math.round(el.getBoundingClientRect().width),
          bottom: Math.round(btn.bottom),
          message: Math.round(msg.height),
          overlap: Math.round(msg.bottom - input.y),
          visible:
            btn.right <= box.right + 1 &&
            btn.bottom <= box.bottom + 1 &&
            btn.bottom <= innerHeight &&
            input.y >= box.y &&
            input.bottom <= btn.top &&
            draft.value.length > 0,
        };
      });
      result.chat.push(m);
      if (width < 1280 || height <= 640) {
        await p.click(slot("draft-rail-collapse-toggle"));
        await enter("draft-rail-mobile-trigger");
      }
    }
    const handle = slot("draft-rail-resize-handle");
    await enter("draft-rail-resize-handle");
    const [x, y, before] = await p.evaluate((sel) => {
      const b = document.querySelector(sel).getBoundingClientRect();
      return [
        Math.round(b.x + b.width / 2),
        Math.round(b.y + b.height / 2),
        document.querySelector('[data-slot="draft-chat-rail"]').getBoundingClientRect().width,
      ];
    }, handle);
    await p.mouse.move(x, y);
    await p.mouse.down();
    try {
      await p.mouse.move(x - 150, y);
    } finally {
      await p.mouse.up();
    }
    await size(3440, 1370);
    const after = await p.evaluate(
      () => document.querySelector('[data-slot="draft-chat-rail"]').getBoundingClientRect().width,
    );
    result.drag = { expected: 150, actual: Math.round(after - before) };
    console.log("拖动", result.drag);
    await saveResult();
    await p.fill('[data-slot="draft-chat-rail"] [data-slot="prompt-input"]', "");
    await size(1440, 900);
    await p.click('a[href*="/article?"]');
    await until(() => location.pathname.endsWith("/article"));
    await enter("prompt-input");
    await until((text) => {
      const host = document.querySelector('[aria-label="公众号排版编辑器"]');
      return (
        host?.parentElement.getAttribute("aria-busy") === "false" &&
        host?.shadowRoot?.textContent.includes(text)
      );
    }, text);
    const stage = '[data-slot="stage-chat-rail"] [data-slot="prompt-input"]';
    result.article = await p.evaluate(
      (text) =>
        document.querySelector('[aria-label="公众号排版编辑器"]')?.shadowRoot?.textContent.includes(text),
      text,
    );
    await p.fill(stage, draft);
    await size(760, 480);
    await p.click('loc=role:button[name="打开编导"]');
    await enter("prompt-input");
    const kept = () =>
      p.evaluate(([sel, text]) => document.querySelector(sel)?.value === text, [stage, draft]);
    result.shrink = await kept();
    await p.click(slot("stage-rail-collapse-toggle"));
    await p.click('loc=role:button[name="打开编导"]');
    result.reopen = await kept();
    await p.keyboard.press("Escape");
    await size(3440, 1370);
    await enter("prompt-input");
    result.restore = await kept();
    result.sameProject = await p.evaluate((path) => location.pathname === path + "/article", base);
    await saveResult();
    console.log("文章工作台", result.article, result.shrink, result.reopen, result.restore);
  } finally {
    await p.cdp("Emulation.clearDeviceMetricsOverride", {});
  }
}
export function validate(result) {
  assert.ok(result.edit.line && result.edit.button && result.edit.length === 24 && result.reloaded);
  assert.equal(result.chat.length, 12);
  assert.deepEqual(
    result.chat.filter((m) => !m.visible || m.message < 90 || m.overlap > 0),
    [],
  );
  assert.ok(Math.abs(result.drag.actual - result.drag.expected) <= 2, "拖拽宽度与指针位置不符");
  assert.ok(result.article && result.shrink && result.reopen && result.restore && result.sameProject);
}
if (import.meta.main) {
  const result = await runJourney(project, { timeout: 90000 }, undefined, space);
  if (process.argv.includes("--record"))
    writeFileSync(new URL("./project.json", import.meta.url), JSON.stringify(result, null, 2) + "\n");
  validate(result);
  console.log("小窗新建、保存与刷新，12 组编导栏，拖拽和文章输入保留通过");
}
