import { writeFileSync } from "node:fs";
import { strict as assert } from "node:assert";
import { runJourney } from "../t1497/app-harness.mjs";
import { space } from "./settings-journey.mjs";
export const paths = [
  "/",
  "/overview",
  "/accounts",
  "/accounts/works",
  "/positioning",
  "/intelligence",
  "/topics",
  "/projects",
  "/projects/new",
  "/projects/create",
  "/knowledge",
  "/assets",
  "/canvases",
  "/publishing",
  "/daily-report",
  "/automations",
  "/search",
  "/settings",
];
export const screens = [
  [1440, 900],
  [760, 480],
  [800, 600],
  [1280, 720, 1.5],
  [1920, 1080],
  [3440, 1370],
  [3840, 2160, 2],
];
export async function survey(name, origin, { paths, screens }, destination) {
  const { writeFile } = await import("node:fs/promises");
  const task = await useTaskSpace(name);
  const pages = await task.tabs();
  if (pages.length !== 1 || pages[0].label !== "p1" || pages[0].openedBy !== "agent")
    throw Error("请使用本轮独立验收页");
  const p = task.page("p1");
  const until = (fn, arg) => p.waitForFunction(fn, arg, { timeout: 45000 });
  const go = (path) => p.goto(origin + path, { timeout: 80000 });
  const size = async ([width, height, deviceScaleFactor = 1]) => {
    await p.cdp("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor,
      mobile: false,
    });
    await until(([w, h]) => innerWidth === w && innerHeight === h, [width, height]);
    await p.evaluate(async () => {
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))));
      const transitions = document
        .getAnimations()
        .filter(
          (a) =>
            a.playState === "running" &&
            a.effect?.getTiming().iterations === 1 &&
            a.effect.getComputedTiming().endTime < 1000,
        );
      await Promise.race([
        Promise.allSettled(transitions.map((a) => a.finished)),
        new Promise((done) => setTimeout(done, 1100)),
      ]);
      return true;
    });
  };
  const results = [];
  try {
    await size(screens[0]);
    await go("/accounts");
    await until(() => document.querySelector("#new-group-name:enabled"));
    await p.fill("#new-group-name", "主界面跨屏巡检");
    await until(() => document.querySelector("#new-group-name + button:enabled"));
    await p.click("#new-group-name + button");
    const ready = () =>
      until(() =>
        document.querySelector('[data-slot="sidebar-workspace"]')?.textContent.includes("主界面跨屏巡检"),
      );
    await ready();
    for (const path of paths) {
      console.log("检查", path);
      await size(screens[0]);
      await go(path);
      await ready();
      await until(
        () =>
          !document.querySelector('[data-slot="route-loading"]') &&
          (document.querySelector("#creatoros-main-content")?.innerText?.trim() ||
            document.querySelector('[role="dialog"]')),
      );
      for (const screen of screens) {
        await size(screen);
        const item = await p.evaluate(() => {
          const doc = document.documentElement;
          const el =
            document.querySelector('[role="dialog"]') ||
            document.querySelector("#creatoros-main-content");
          const rect = el.getBoundingClientRect();
          const zoom = document.body.currentCSSZoom;
          const errors = [];
          if (doc.scrollWidth > innerWidth + 1 || doc.scrollHeight > innerHeight + 1)
            errors.push("页面溢出");
          // 长页面允许在工作台内竖向滚动。实测滚到最下方再回到顶部，防止用隐藏溢出掩盖截断。
          const modal = el.matches('[role="dialog"]');
          const viewport = modal ? el : el.closest('[data-slot="scroll-area-viewport"]');
          const vertical = viewport && ["scroll", "auto"].includes(getComputedStyle(viewport).overflowY);
          const box = vertical ? viewport.getBoundingClientRect() : rect;
          if (
            box.left < -1 ||
            box.top < -1 ||
            box.right > innerWidth + 1 ||
            box.bottom > innerHeight + 1 ||
            box.width < 260 ||
            box.height < 120
          )
            errors.push("主区域边界");
          let travel = 0;
          if (vertical) {
            viewport.scrollTo({ top: viewport.scrollHeight, behavior: "instant" });
            travel = Math.round(viewport.scrollTop);
            const end = modal ? el.querySelector("button[type=submit]") || el.lastElementChild : el;
            if (end.getBoundingClientRect().bottom > box.bottom + 2) errors.push("无法到达底部");
            viewport.scrollTo({ top: 0, behavior: "instant" });
            if ((modal ? el.firstElementChild : el).getBoundingClientRect().top < box.top - 2)
              errors.push("无法回到顶部");
          }
          if (el.scrollWidth > el.clientWidth + 2) errors.push("主区域横溢出");
          if (
            Math.abs(
              zoom - Math.max(1, Math.min(1.5, 1 + (innerWidth - 1440) / 4000, innerHeight / 864)),
            ) > 0.001
          )
            errors.push("界面比例");
          const clipped = new Set();
          let controls = 0;
          for (const control of el.querySelectorAll(
            'a,button,input:not([type=hidden]),textarea,[role="button"]',
          )) {
            const r = control.getBoundingClientRect();
            if (
              r.height < 5 ||
              r.width < 5 ||
              control.closest("[hidden],[aria-hidden=true]") ||
              getComputedStyle(control).visibility !== "visible"
            )
              continue;
            controls++;
            for (
              let parent = control.parentElement;
              parent && parent !== document.body;
              parent = parent.parentElement
            ) {
              const css = getComputedStyle(parent);
              if (css.overflowX === "visible" && css.overflowY === "visible") continue;
              const b = parent.getBoundingClientRect();
              const beyondX = r.left > b.right - 4 || r.right < b.left + 4;
              const beyondY = r.top > b.bottom - 4 || r.bottom < b.top + 4;
              if (
                (beyondX && ["hidden", "clip"].includes(css.overflowX)) ||
                (beyondY && ["hidden", "clip"].includes(css.overflowY))
              ) {
                const label =
                  control.getAttribute("aria-label") ||
                  control.innerText ||
                  control.getAttribute("placeholder") ||
                  control.tagName;
                clipped.add(label.trim().slice(0, 22) + " / " + (parent.dataset.slot || parent.tagName));
              }
              if (
                ["auto", "scroll"].includes(css.overflowX) ||
                ["auto", "scroll"].includes(css.overflowY)
              )
                break;
            }
          }
          const visible = el.innerText.trim();
          if (
            !visible ||
            /Application error|Unhandled Runtime Error|页面加载失败|出现意外错误/.test(visible)
          )
            errors.push("内容不可用");
          return {
            url: location.pathname,
            title: visible.split("\n")[0].slice(0, 32),
            main: [box.x, box.y, box.width, box.height].map(Math.round),
            travel,
            overflow: Math.max(0, el.scrollWidth - el.clientWidth),
            controls,
            clipped: [...clipped],
            errors,
            scale: +zoom.toFixed(4),
          };
        });
        results.push({ path, screen, ...item });
      }
    }
    await writeFile(destination, JSON.stringify(results));
  } finally {
    await p.cdp("Emulation.clearDeviceMetricsOverride", {});
  }
}
if (import.meta.main) {
  const results = await runJourney(survey, { paths, screens }, undefined, space);
  if (process.argv.includes("--record"))
    writeFileSync(
      new URL("./page-layout.json", import.meta.url),
      JSON.stringify(results, null, 2) + "\n",
    );
  assert.equal(results.length, paths.length * screens.length);
  const failed = results.filter((item) => item.errors.length || item.clipped.length);
  console.log(results.length + " 组页面与分辨率组合，" + failed.length + " 组待查");
  assert.deepEqual(failed, []);
}
