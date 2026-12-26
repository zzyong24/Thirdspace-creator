// 仅对 seed-workflow 创建的隔离验收组运行。每次成功创建后重新读项目索引。
import assert from "node:assert/strict";
import { appendFile } from "node:fs/promises";
export async function checkNavigation(
  p,
  origin,
  seed,
  output,
  cases = ["repeat", "interrupt", "checked", "unchecked", "different", "aba", "dialog", "keyboard"],
) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(seed.groupName, "流程验收甲组");
  assert(seed.fileVerified && seed.assets === 26);
  const until = (fn, arg, t = 25000) => p.waitForFunction(fn, arg, { timeout: t });
  const frame = async () =>
    p.evaluate(
      () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))),
    );
  const sidebar = '[data-slot="sidebar-primary-nav"] ';
  const link = sidebar + 'a[href="/assets"]',
    submit = "[data-slot=new-project-submit]";
  const delays = async (list) =>
    p.cdp("Network.emulateNetworkConditionsByRule", {
      offline: false,
      matchedNetworkConditions: list.map(([url, latency]) => ({
        urlPattern: origin + url,
        latency,
        downloadThroughput: -1,
        uploadThroughput: -1,
      })),
    });
  const start = async (create, checked) => {
    await p.goto(origin + (create ? "/projects/create" : "/projects"), { timeout: 60000 });
    assert.equal(new URL(await p.url()).origin, origin);
    await until(
      ({ g, link, submit, create }) =>
        localStorage.getItem("creatoros:current-group") === g &&
        document.querySelector(link)?.offsetWidth &&
        !document.querySelector("[data-slot=route-loading]") &&
        (create
          ? !!document.querySelector(submit)
          : document.querySelector("main")?.innerText.includes("全部项目")),
      { g: seed.group, link, submit, create },
    );
    await frame();
    await p.snapshot({ scope: "full_page" });
    if (!create) return;
    const title = "晚到创建回执" + Date.now().toString().slice(-10);
    await p.fill("input[name=name]", title);
    const box = "#new-project-enter-after-create";
    const state = () =>
      p.evaluate((s) => document.querySelector(s)?.getAttribute("aria-checked"), box);
    if ((await state()) !== String(checked)) await p.click(box);
    assert.equal(await state(), String(checked));
    await until((s) => document.querySelector(s)?.disabled === false, submit);
    await p.snapshot({ scope: "full_page" });
    return title;
  };
  const observe = async () =>
    p.evaluate((link) => {
      const n = (window.__nv = { zero: performance.now(), clicked: [], uri: [] });
      const time = () => Math.round(performance.now() - n.zero);
      document.addEventListener(
        "click",
        (ev) => {
          if (!ev.isTrusted) return;
          if (ev.target.closest(link)) n.clicked.push(time());
          if (ev.target.closest("[data-slot=new-project-submit]")) n.created = time();
        },
        true,
      );
      const tick = () => {
        const delta = time(),
          nav = document.querySelector("nav[data-slot=sidebar-primary-nav]");
        if (nav?.innerText.includes("正在打开")) n.pending ??= delta;
        if (nav?.innerText.includes("页面打开较慢")) n.slow ??= delta;
        if (nav?.querySelector("[role=alert]")) n.alert ??= delta;
        if (document.querySelector("[data-slot=route-loading]")) n.loading ??= delta;
        if (
          location.pathname === "/assets" &&
          document.querySelector("button[data-slot=asset-card-button][aria-pressed=true]")
        )
          n.card ??= delta;
        const receipt = document.querySelector('section[aria-label="快速创作"] [role=status] a');
        if (
          receipt?.innerText === "打开项目" &&
          receipt.parentNode.innerText.includes("已创建作品")
        )
          n.receipt ??= delta;
        const path = location.pathname.replace(/\/projects\/(?!create)[^/]+/, "/projects/detail");
        if (n.uri.at(-1)?.[1] !== path) n.uri.push([delta, path]);
        if (delta < 29000 && !n.done) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }, link);
  const finish = async () =>
    p.evaluate((g) => {
      const t = window.__nv;
      t.done = true;
      const trace = (path) =>
        performance
          .getEntriesByType("resource")
          .filter((e) => e.startTime > t.zero && new URL(e.name).pathname === path)
          .map((e) => [
            e.responseStatus,
            Math.round(e.startTime - t.zero),
            Math.round(e.responseEnd - t.zero),
          ]);
      return {
        ...t,
        final: location.pathname.replace(/\/projects\/(?!create)[^/]+/, "/projects/detail"),
        group: localStorage.getItem("creatoros:current-group") === g,
        alerts: !!document.querySelector("nav [role=alert]"),
        active: document.querySelector("nav [aria-current=page]")?.getAttribute("href"),
        r: trace("/assets"),
        writes: trace("/api/v1/dispatch"),
      };
    }, seed.group);
  await p.cdp("Network.enable");
  try {
    for (const task of cases) {
      const create = task === "checked" || task === "unchecked" || task === "keyboard";
      const title = await start(create, task !== "unchecked");
      const target =
        task === "dialog"
          ? "/projects"
          : task === "keyboard"
            ? "/projects/detail"
            : task === "interrupt"
              ? "/search"
              : task === "different"
                ? "/knowledge"
                : "/assets";
      const row = { task, target, at: new Date().toISOString() };
      try {
        if (task === "dialog") {
          const opened = '[role=dialog][aria-label="AI 助手"]';
          await p.click('a[aria-label="打开 AI 助手"]');
          await until(
            (s) =>
              document.querySelector(s)?.clientWidth > 0 &&
              location.search.includes("copilot=open"),
            opened,
          );
          await p.snapshot();
          await p.keyboard.press("Escape");
          await until(
            (s) => !document.querySelector(s) && !location.search.includes("copilot=open"),
            opened,
          );
          await frame();
          row.final = new URL(await p.url()).pathname;
          assert.equal(row.final, target);
          row.valid = true;
          continue;
        }
        if (task === "keyboard") {
          await p.keyboard.press("Enter");
          await until(
            (t) =>
              location.pathname.startsWith("/projects/") &&
              location.pathname !== "/projects/create" &&
              !document.querySelector("[data-slot=route-loading]") &&
              document.querySelector("main")?.innerText.includes(t),
            title,
          );
          await frame();
          row.final = "/projects/detail";
          await start(false);
          row.found = await p.evaluate(
            (t) => document.querySelector("main")?.innerText.split(t).length - 1,
            title,
          );
          assert.equal(row.found, 1);
          row.valid = true;
          continue;
        }
        await delays(
          create
            ? [
                ["/assets*", 3100],
                ["/api/v1/dispatch*", 350],
              ]
            : [["/assets*", task === "repeat" ? 3750 : 1300]],
        );
        await observe();
        if (create) {
          await p.click(submit);
          await until(
            (s) => document.querySelector(s)?.getAttribute("aria-busy") === "true",
            submit,
            2600,
          );
        }
        await p.click(link);
        if (!create) {
          await until(
            () => document.querySelector("nav")?.innerText.includes("正在打开"),
            null,
            1300,
          );
          if (task === "interrupt") await p.keyboard.press("Control+k");
          if (task === "different") await p.click(sidebar + 'a[href="/knowledge"]');
          if (task === "aba") {
            await p.click(sidebar + 'a[href="/knowledge"]');
            await p.click(link);
          }
          if (task === "repeat") {
            for (let i = 1; i < 5; i++) {
              await until(
                (j) => performance.now() - window.__nv.zero > window.__nv.clicked[0] + j * 115,
                i,
                1800,
              );
              await p.click(link);
            }
          }
        }
        // 覆盖晚到请求和恢复提示的完整窗口，不能在暂时正确的 URL 提前宣告通过。
        await until(
          (min) =>
            performance.now() - window.__nv.zero >= min &&
            !document.querySelector("[data-slot=route-loading]"),
          create ? 8700 : task === "repeat" ? 5800 : 4700,
        );
        await frame();
        Object.assign(row, await finish());
        await delays([]);
        if (create) {
          await p.goto(origin + "/projects", { timeout: 50000 });
          await until((t) => document.querySelector("main")?.innerText.includes(t), title, 12000);
          row.found = await p.evaluate(
            (t) => document.querySelector("main")?.innerText.split(t).length - 1,
            title,
          );
          assert.equal(row.found, 1);
          assert(row.created >= 0 && row.clicked[0] > row.created);
          assert(row.receipt > 0 && row.receipt < row.card, "回执应可以手动打开");
          assert(!row.uri.some(([, path]) => path === "/projects/detail"));
        }
        assert(row.group && !row.alerts && !row.alert);
        assert.equal(row.final, target);
        if (target === "/assets") assert(row.card > 0 && row.active === target);
        assert.equal(row.clicked.length, task === "repeat" ? 5 : task === "aba" ? 2 : 1);
        if (task === "repeat") {
          assert(row.pending > 0 && row.slow > row.pending && row.card > row.slow);
          assert.equal(row.r.length, 1);
        }
        row.valid = true;
      } catch (e) {
        row.valid = false;
        row.error = String(e.message).split("\n")[0].slice(0, 110);
        if (!row.done) Object.assign(row, await finish().catch(() => ({})));
        throw e;
      } finally {
        await delays([]);
        await appendFile(output, JSON.stringify(row) + "\n");
        console.log(task, row.final, row.valid, row.r?.length, row.receipt, row.found);
      }
    }
  } finally {
    await delays([]);
    await p.cdp("Network.disable");
  }
}
