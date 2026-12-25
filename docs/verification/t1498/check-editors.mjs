import { spawn, execFileSync, spawnSync } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { strict as assert } from "node:assert";
async function checkEditors(origin) {
  const task = await useTaskSpace("CreatorOS 全局适配与更新回归");
  const pages = await task.tabs();
  if (pages.length !== 1 || pages[0].label !== "p1" || pages[0].openedBy !== "agent")
    throw Error("验收页已变化");
  const p = task.page("p1"),
    result = [];
  const size = async ([width, height, deviceScaleFactor = 1]) => {
    await p.cdp("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor,
      mobile: false,
    });
    await p.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height]);
    await p.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))),
    );
  };
  try {
    for (const kind of ["startup", "startup-error"]) {
      await p.goto(origin + "/" + kind);
      await p.snapshot();
      for (const screen of [
        [760, 480],
        [1440, 900],
        [1920, 1080, 1.5],
        [2560, 1440],
        [3440, 1370],
        [3440, 850],
      ]) {
        await size(screen);
        const row = await p.evaluate(() => {
          const main = document.querySelector("main"),
            title = document.querySelector("#creatoros-splash-status");
          const spin = document.querySelector("#creatoros-splash-spinner"),
            button = document.querySelector("#creatoros-open-logs");
          const css = (el) => getComputedStyle(el);
          return {
            w: innerWidth,
            h: innerHeight,
            font: parseFloat(css(title).fontSize),
            indicator: parseFloat(css(spin).width),
            button: css(button).display !== "none" && button.getBoundingClientRect().width > 0,
            overflow:
              document.documentElement.scrollWidth > innerWidth + 1 ||
              main.getBoundingClientRect().top < -1,
          };
        });
        const zoom = Math.max(1, Math.min(1.5, 1 + (row.w - 1440) / 4000, row.h / 864));
        if (
          Math.abs(row.font - 16 * zoom) > 0.01 ||
          Math.abs(row.indicator - 38 * zoom) > 0.04 ||
          row.overflow ||
          row.button !== (kind === "startup-error")
        )
          throw Error(kind + " " + JSON.stringify(row));
        result.push({ kind, ...row });
      }
    }
    for (const kind of ["design", "video"]) {
      await size([1440, 900]);
      await p.goto(origin + "/" + kind);
      await p.waitForFunction(() => document.querySelector("output")?.value === "已载入", null, {
        timeout: 30000,
      });
      if (!(await p.snapshot()).includes("核对文档")) throw Error("编辑器未就绪");
      let base = "",
        step = 0;
      for (const screen of [
        [1440, 900],
        [3440, 1370],
        [1920, 1080, 1.5],
        [800, 600],
        [2560, 1440],
        [1440, 900],
      ]) {
        await size(screen);
        await p.click('loc=role:button[name="核对文档"]');
        await p.waitForFunction(
          (n) =>
            Number(document.querySelector("output").dataset.step) === n &&
            document.querySelector("output")?.value.startsWith("文档 "),
          ++step,
        );
        const row = await p.evaluate((kind) => {
          const root = document.querySelector("main [aria-label]").shadowRoot;
          const geometry = (selector) => {
            const el = root.querySelector(selector);
            if (!el) throw Error("缺少编辑区 " + selector);
            const r = el.getBoundingClientRect();
            return [el.currentCSSZoom, el.clientWidth, Math.round(r.width), Math.round(r.height)];
          };
          const design = kind === "design";
          const controls = geometry(design ? ".canvas-box > .box" : 'button[aria-label="素材"]');
          const areas = design
            ? [geometry(".creatoros-workspace canvas.upper-canvas")]
            : [
                geometry('[aria-label="Timeline"] > div.relative.flex-1.overflow-hidden'),
                geometry(".native-preview-panel .relative.flex.size-full.overflow-hidden"),
              ];
          return {
            width: innerWidth,
            height: innerHeight,
            dpr: devicePixelRatio,
            zoom: document.body.currentCSSZoom,
            controls,
            areas,
            hash: document.querySelector("output").value.slice(3),
          };
        }, kind);
        if (!base) base = row.hash;
        if (row.hash !== base) throw Error("切换尺寸导致文档变化 " + kind + " " + screen);
        if (
          Math.abs(row.controls[0] - row.zoom) > 0.0001 ||
          row.areas.some(
            ([scale, width, view, height]) =>
              Math.abs(scale - 1) > 0.0001 || Math.abs(width - view) > 2 || !width || !height,
          )
        )
          throw Error("控件或坐标比例错误 " + kind + " " + JSON.stringify(row));
        result.push({ kind, ...row });
      }
    }
    console.log(JSON.stringify(result));
  } finally {
    await p.cdp("Emulation.clearDeviceMetricsOverride", {});
  }
}
execFileSync("ego-browser", ["skill"], { stdio: "ignore" });
const server = spawn(process.execPath, [join(import.meta.dirname, "native-editor-fixture.mjs")], {
  stdio: ["ignore", "pipe", "inherit"],
});
const done = once(server, "exit");
try {
  const [line] = await once(server.stdout, "data");
  const port = Number(line.toString().split(" ")[0]);
  assert.ok(port > 0);
  const command = spawnSync("ego-browser", ["nodejs"], {
    input: "const run = " + checkEditors.toString() + ";await run('http://127.0.0.1:" + port + "');",
    encoding: "utf8",
    timeout: 120000,
  });
  if (command.status !== 0) throw Error(command.stderr || command.error);
  const text = command.stdout + "\n" + command.stderr;
  const rows = JSON.parse(text.split("\n").find((line) => line.startsWith("[{")));
  assert.equal(rows.length, 24);
  if (process.argv.includes("--record"))
    writeFileSync(join(import.meta.dirname, "native-layout.json"), JSON.stringify(rows, null, 2) + "\n");
  console.log("启动与故障页 12 次、两个真实编辑器跨屏 12 次，操作区、坐标和文档内容通过");
} finally {
  server.kill("SIGTERM");
  await done;
}
