// 真实工作台、隔离数据库。Ego Lite 负责输入、导航、尺寸和 DOM 回读。
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { createHash } from "node:crypto";
import { strict as assert } from "node:assert";
import { runJourney } from "../t1497/app-harness.mjs";

export const space = process.env.CREATOROS_ASSISTANT_EGO_SPACE?.trim() || "CreatorOS 全局适配与更新回归";

export async function journey(name, origin, { id, viewports }, destination) {
  const { writeFile } = await import("node:fs/promises");
  const existing = (await listTaskSpaces()).find((s) => s.name === name);
  const task = existing ? await useTaskSpace(name) : await createTaskSpace(name);
  const pages = await task.tabs();
  if (pages.length !== 1 || pages[0].label !== "p1" || pages[0].openedBy !== "agent")
    throw Error("请在本轮独立验收页运行");
  const p = task.page("p1");
  const until = (fn, arg) => p.waitForFunction(fn, arg, { timeout: 60000 });
  const go = (path) => p.goto(origin + path, { timeout: 90000 });
  const settle = async () =>
    p.evaluate(async () => {
      await new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))),
      );
      await Promise.allSettled(
        document
          .getAnimations()
          .filter(
            (a) => a.effect?.getTiming().iterations === 1 && a.effect.getComputedTiming().endTime < 1000,
          )
          .map((a) => a.finished),
      );
      return true;
    });
  const size = async ({ width, height, dpr = 1 }) => {
    await p.cdp("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: dpr,
      mobile: false,
    });
    await until(([w, h]) => innerWidth === w && innerHeight === h, [width, height]);
    await settle();
  };
  const captures = [];
  const capture = async (checkpoint, check) => {
    await settle();
    const row = await p.evaluate((check) => {
      const slot = (k) => document.querySelector('[data-slot="' + k + '"]');
      const value = (k) => slot(k)?.innerText?.trim();
      const expected = Math.max(1, Math.min(1.5, 1 + (innerWidth - 1440) / 4000, innerHeight / 864));
      const zoom = document.body.currentCSSZoom;
      const errors = [];
      if (!Number.isFinite(zoom) || Math.abs(zoom - expected) > 0.001) errors.push("全局比例");
      const rect = (el) => el.getBoundingClientRect();
      const fits = (r, name) => {
        if (
          r.left < -1 ||
          r.top < -1 ||
          r.right > innerWidth + 1 ||
          r.bottom > innerHeight + 1 ||
          r.width < 1 ||
          r.height < 1
        )
          errors.push(name);
      };
      const box = (r) => [r.x, r.y, r.width, r.height].map(Math.round);
      const font = (el) =>
        Math.round(100 * parseFloat(getComputedStyle(el).fontSize) * el.currentCSSZoom) / 100;
      const info = {};
      if (
        document.documentElement.scrollWidth > innerWidth + 1 ||
        document.documentElement.scrollHeight > innerHeight + 1
      )
        errors.push("页面溢出");
      const workspace = slot("sidebar-workspace");
      if (
        workspace &&
        !workspace.querySelector("button")?.getAttribute("aria-label")?.includes("跨屏测试工作区") &&
        !workspace.textContent.includes("跨屏测试工作区")
      )
        errors.push("账号组丢失");
      let text = "";
      if (["settings", "web", "dialog", "reopen"].includes(check)) {
        const dialog = slot("settings-dialog"),
          tabs = slot("settings-tabs"),
          panels = slot("settings-panels");
        fits(rect(dialog), "设置窗口");
        fits(rect(tabs), "设置导航");
        fits(rect(panels), "设置面板");
        const account = tabs.querySelector('[role="tab"]');
        text = tabs.innerText.trim();
        if (!text.includes("账户") || !text.includes("外观") || !text.includes("模型配置"))
          errors.push("设置分类");
        info.dialog = box(rect(dialog));
        info.font = font(account);
        if (panels.scrollWidth > panels.clientWidth + 1) errors.push("设置横溢出");
        if (["web", "reopen"].includes(check)) {
          const card = slot("check-update-card");
          const r = rect(card),
            v = rect(panels);
          if (r.top < v.top - 1 || r.bottom > v.bottom + 1 || r.width < 1 || r.height < 1)
            errors.push("更新说明未滚动至可见范围");
          if (
            card.dataset.desktop !== "false" ||
            slot("check-update-action") ||
            slot("desktop-update-controls") ||
            slot("update-notice")
          )
            errors.push("网页端误报可安装");
          text += "\n" + value("check-update-badge") + "\n" + value("check-update-card");
          if (!text.includes("无需手动安装") || !text.includes("桌面端专属")) errors.push("说明错误");
          info.box = box(r);
          info.font = font(card);
        }
      } else if (check === "assistant") {
        const panel = slot("overlay-panel"),
          input = slot("prompt-input"),
          send = slot("submit-button"),
          scroll = slot("copilot-message-scroll");
        for (const el of [panel, input, send, scroll]) fits(rect(el), "助手控件");
        text = [value("overlay-panel"), input.value].join("\n");
        if (input.value !== "跨屏保留的中文草稿" || slot("copilot-workspace-required"))
          errors.push("草稿或账号");
        if (
          rect(scroll).height < 90 ||
          rect(send).bottom > rect(panel).bottom + 1 ||
          rect(input).top < rect(scroll).bottom - 1
        )
          errors.push("输入与对话遮挡");
        if (Math.abs(panel.currentCSSZoom - 1) > 0.001 || font(input) < 16) errors.push("助手二次缩放");
        info.panel = box(rect(panel));
        info.font = font(input);
      } else {
        for (const s of ["app-shell", "app-sidebar", "sidebar-identity-footer"]) fits(rect(slot(s)), s);
        const radar = document.querySelector('[data-page="intelligence"]');
        fits(rect(radar), "内容雷达");
        text = radar.querySelector("h1")?.innerText ?? radar.querySelector("header")?.innerText;
        if (!text?.includes("内容雷达")) errors.push("雷达未就绪");
        info.shell = box(rect(slot("app-shell")));
        info.bodyFont = font(document.body);
        info.titleFont = font(radar.querySelector("h1") ?? radar.querySelector("header"));
        if (info.shell[2] !== innerWidth || Math.abs(info.shell[3] - innerHeight) > 1)
          errors.push("壳层尺寸");
      }
      return {
        text,
        viewport: { width: innerWidth, height: innerHeight },
        zoom: Math.round(zoom * 10000) / 10000,
        dpr: devicePixelRatio,
        errors,
        ...info,
      };
    }, check);
    if (row.errors.length) throw Error(checkpoint + " " + JSON.stringify(row));
    captures.push({ checkpoint, check_ids: [check], ...row });
  };
  const wide = viewports.at(-1),
    normal = viewports[0];
  const ready = () =>
    until(() =>
      document.querySelector('[data-slot="sidebar-workspace"]')?.textContent.includes("跨屏测试工作区"),
    );
  const open = async () => {
    await p.click('a[href="/settings"]');
    await until(() => document.querySelector('[data-slot="check-update-card"]'));
    await settle();
  };
  const close = async () => {
    await until(() => !document.querySelector('[role="listbox"]'));
    await settle();
    await p.click('[data-slot="settings-dialog"] [data-slot="dialog-close"]');
    await until(
      () => !document.querySelector('[data-slot="settings-dialog"]') && location.pathname !== "/settings",
    );
    await until(() => document.querySelector('[data-page="intelligence"] h1'));
  };
  const reveal = async () => {
    await p.hover('[data-slot="check-update-card"]');
    await until(() => {
      const c = document.querySelector('[data-slot="check-update-card"]').getBoundingClientRect();
      const v = document.querySelector('[data-slot="settings-panels"]').getBoundingClientRect();
      return c.top >= v.top - 1 && c.bottom <= v.bottom + 1;
    });
  };
  try {
    await size(normal);
    await go("/accounts");
    await until(() => document.querySelector("#new-group-name:enabled"));
    if (
      !(await p.snapshot({ scope: "full_page" })).includes("新建") &&
      !(await p.evaluate(() => !!document.querySelector("#new-group-name")))
    )
      throw Error("缺少账号组输入");
    await p.fill("#new-group-name", "跨屏测试工作区");
    await until(() => document.querySelector("#new-group-name + button:enabled"));
    await p.click("#new-group-name + button");
    await ready();
    const group = await p.evaluate(() => localStorage.getItem("creatoros:current-group"));
    if (!group) throw Error("创建空账号组失败");
    await go("/intelligence");
    await until(() => document.querySelector('[data-page="intelligence"] h1'));
    await ready();
    await p.snapshot();
    if (id === "T-1498") {
      await p.reload();
      await until(() => document.querySelector('[data-page="intelligence"] h1'));
      await ready();
      await capture("刷新工作台", "shell");
      const extra = [
        { width: 1024, height: 680 },
        { width: 1600, height: 980, dpr: 1.5 },
        { width: 1920, height: 1080 },
        { width: 2100, height: 930 },
        { width: 3440, height: 850 },
        { width: 3840, height: 2160 },
      ];
      for (const screen of [...viewports, ...extra]) {
        await size(screen);
        await capture("工作台 " + screen.width + "×" + screen.height, "resize");
      }
      await size(wide);
      const handle = async () =>
        p.evaluate(() => {
          const el = document.querySelector('[aria-label="调整作品详情宽度"]'),
            r = el.getBoundingClientRect();
          return [r.x + r.width / 2, r.y + r.height / 2, Number(el.getAttribute("aria-valuenow"))];
        });
      const [x, y, width] = await handle();
      const distance = width > 550 ? 120 : -120;
      await p.mouse.move(x, y);
      await p.mouse.down();
      try {
        await p.mouse.move(x + distance, y);
      } finally {
        await p.mouse.up();
      }
      await settle();
      const [left, , nextWidth] = await handle();
      if (Math.abs(left - x - distance) > 1 || Math.abs(nextWidth - width + distance / 1.5) > 1)
        throw Error("分栏偏移 " + left + " " + nextWidth);
      await capture("宽屏分栏拖动", "resize");
      captures.at(-1).drag = { pixels: Math.round(left - x), logical: Math.round(nextWidth - width) };
      await p.reload();
      await until(
        (w) =>
          Math.abs(
            Number(
              document.querySelector('[aria-label="调整作品详情宽度"]')?.getAttribute("aria-valuenow"),
            ) - w,
          ) < 1,
        nextWidth,
      );
      await ready();
      await open();
      for (const s of viewports) {
        await size(s);
        await capture("设置 " + s.width, "dialog");
      }
      await p.click('loc=role:tab[name="外观"]');
      await until(() =>
        document.querySelector('[role="tabpanel"]:not([hidden])')?.innerText.includes("舒适"),
      );
      await p.click('[role="combobox"]:has-text("舒适")');
      await until(() => document.querySelector('[role="option"]'));
      await settle();
      const pos = await p.evaluate(() => {
        const active = document.querySelector('[role="combobox"][aria-expanded=true]');
        const list = document.querySelector('[role="listbox"]');
        const a = active?.getBoundingClientRect(),
          b = list?.getBoundingClientRect();
        if (
          !a ||
          !b ||
          Math.abs(a.x - b.x) > 3 ||
          Math.abs(a.width - b.width) > 3 ||
          b.top < 0 ||
          b.bottom > innerHeight + 1
        )
          throw Error("选项位置偏离");
        return [a.x, a.width, b.x, b.width].map(Math.round);
      });
      captures.at(-1).anchor = pos;
      await p.click('loc=role:option[name="紧凑"]');
      await until(() => document.documentElement.dataset.density === "compact");
      await close();
      await ready();
      await p.click('[aria-label="打开 AI 助手"]');
      await until(() =>
        document.querySelector('[data-slot="assistant-engine-status"]')?.innerText.includes("模型设置"),
      );
      await p.fill('[data-slot="prompt-input"]', "跨屏保留的中文草稿");
      for (const s of [...viewports, { width: 1920, height: 1080, dpr: 1.5 }]) {
        await size(s);
        await capture("草稿保留 " + s.width, "assistant");
      }
      await p.keyboard.press("Escape");
      await until(() => !document.querySelector('[data-slot="overlay-panel"]'));
    } else {
      await open();
      await capture("真实账户设置", "settings");
      for (const s of viewports) {
        await size(s);
        await reveal();
        await capture("网页版说明 " + s.width, "web");
      }
      await close();
      await ready();
      await p.reload();
      await until(() => document.querySelector('[data-page="intelligence"] h1'));
      await ready();
      await open();
      await reveal();
      await capture("刷新再进入更新说明", "reopen");
      await close();
    }
    if (group !== (await p.evaluate(() => localStorage.getItem("creatoros:current-group"))))
      throw Error("当前工作区不一致");
    await writeFile(
      destination,
      JSON.stringify({ captures, group, runtime: await p.evaluate(() => navigator.userAgent) }),
    );
  } finally {
    await p.cdp("Emulation.clearDeviceMetricsOverride", {});
  }
}

const root = resolve(import.meta.dirname, "../../..");
const sha = (value) => createHash("sha256").update(value).digest("hex");
export async function verify(id, spec, run = journey) {
  const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  const out = join(root, "docs/verification/t" + id.slice(2));
  const specText = readFileSync(join(root, spec), "utf8");
  const contract = JSON.parse(specText.split("```frontend-journey-contract")[1].split("```")[0]);
  const result = await runJourney(run, { id, viewports: contract.viewports }, undefined, space);
  const actual = new Set(result.captures.flatMap((row) => row.check_ids));
  for (const check of contract.required_checks) assert.ok(actual.has(check.id), check.id);
  const path = join(out, "visible-copy.json");
  const body =
    JSON.stringify(
      { schema: "frontend-visible-copy/v1", task_id: id, commit_sha: head, captures: result.captures },
      null,
      2,
    ) + "\n";
  if (process.argv.includes("--record")) {
    writeFileSync(path, body);
    writeFileSync(
      join(out, "observation.json"),
      JSON.stringify(
        {
          commit_sha: head,
          contract_sha: sha(specText).slice(0, 12),
          observed_at: new Date().toISOString(),
          runtime: result.runtime,
          group: sha(result.group).slice(0, 12),
          artifact_sha256: sha(body),
        },
        null,
        2,
      ) + "\n",
    );
  } else {
    assert.deepEqual(result.captures, JSON.parse(readFileSync(path, "utf8")).captures);
  }
  console.log(id + " 正式页面操作、边界与回读通过，共 " + result.captures.length + " 次界面核对");
}
