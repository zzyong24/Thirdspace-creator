import { writeFileSync } from "node:fs";
import { runJourney } from "../t1497/app-harness.mjs";
import { space } from "./settings-journey.mjs";

export async function checkAppearance(name, origin, _, destination) {
  const { writeFile } = await import("node:fs/promises");
  const task = await useTaskSpace(name);
  const pages = await task.tabs();
  if (pages.length !== 1 || pages[0].label !== "p1" || pages[0].openedBy !== "agent")
    throw Error("本次测试仅操作隔离的验收页");
  const p = task.page("p1");
  const until = (fn, arg) => p.waitForFunction(fn, arg, { timeout: 90000 });
  const settle = () =>
    p.evaluate(async () => {
      await new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(() => ok(true))));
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
  const results = [];
  const size = async (width, height, deviceScaleFactor = 1) => {
    await p.cdp("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor,
      mobile: false,
    });
    await until(([w, h]) => innerWidth === w && innerHeight === h, [width, height]);
    await settle();
  };
  const appearance = async () => {
    await until(() => document.querySelector('[role="tab"]'));
    await p.click('loc=role:tab[name="外观"]');
    await until(() => document.querySelector("#sys-theme"));
    await settle();
  };
  const select = async (id, label) => {
    await p.click(id);
    await until(() => document.querySelector('[role="option"]'));
    await p.click('loc=role:option[name="' + label + '"]');
    await until(() => !document.querySelector('[role="option"]'));
    await settle();
  };
  const read = async (theme, density) => {
    await until(
      ([t, d]) =>
        document.documentElement.dataset.theme === t &&
        document.documentElement.dataset.density === d &&
        document.documentElement.classList.contains("dark") === (t === "dark"),
      [theme, density],
    );
    await p.hover("#sys-theme");
    await settle();
    const row = await p.evaluate(() => {
      const el = document.querySelector("#sys-theme");
      const rect = el.getBoundingClientRect();
      const onTop = el.contains(
        document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2),
      );
      const root = document.documentElement;
      const cs = getComputedStyle(document.body);
      return {
        width: innerWidth,
        height: innerHeight,
        dpr: devicePixelRatio,
        zoom: +document.body.currentCSSZoom.toFixed(4),
        theme: root.dataset.theme,
        density: root.dataset.density,
        label: el.innerText.trim(),
        color: cs.color,
        background: cs.backgroundColor,
        onTop,
        overflow: root.scrollWidth > innerWidth + 1,
        fits:
          rect.top >= -1 &&
          rect.left >= -1 &&
          rect.bottom <= innerHeight + 1 &&
          rect.right <= innerWidth + 1,
      };
    });
    const expected = Math.max(1, Math.min(1.5, 1 + (row.width - 1440) / 4000, row.height / 864));
    if (
      !row.onTop ||
      row.overflow ||
      !row.fits ||
      Math.abs(row.zoom - expected) > 0.001 ||
      row.label !== (theme === "dark" ? "深色" : "浅色")
    )
      throw Error(JSON.stringify(row));
    results.push(row);
  };
  try {
    await size(3440, 1370);
    await p.goto(origin + "/settings", { timeout: 120000 });
    await appearance();
    await select("#sys-theme", "深色");
    await select("#sys-density", "紧凑");
    await read("dark", "compact");
    await size(760, 480);
    await read("dark", "compact");
    await p.reload({ timeout: 120000 });
    await appearance();
    await read("dark", "compact");
    await size(1920, 1080, 1.5);
    await select("#sys-theme", "浅色");
    await select("#sys-density", "舒适");
    await read("light", "comfortable");
    await size(3840, 2160, 2);
    await read("light", "comfortable");
    await p.reload({ timeout: 120000 });
    await appearance();
    await read("light", "comfortable");
    if (results[0].color === results.at(-1).color && results[0].background === results.at(-1).background)
      throw Error("主题切换未改变颜色");
    await writeFile(destination, JSON.stringify(results));
  } finally {
    await p.cdp("Emulation.clearDeviceMetricsOverride", {});
  }
}

if (process.argv[1]?.endsWith("check-appearance.mjs")) {
  const rows = await runJourney(checkAppearance, {}, undefined, space);
  if (process.argv.includes("--record"))
    writeFileSync(new URL("appearance.json", import.meta.url), JSON.stringify(rows, null, 2) + "\n");
  console.log("浅色、深色、两档密度、刷新与跨屏通过", rows.length);
}
