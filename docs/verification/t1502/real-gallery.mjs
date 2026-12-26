// 同一 Ego Lite 任务内的配对。每次从新打开的项目索引点击，保留页面未就绪、错误和丢帧。
import assert from "node:assert/strict";
import { appendFile, readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
const round = (x) => Number(x.toFixed(3));

export async function galleryClick(p, fixture, { limit = 170000, search = false } = {}) {
  const { origin, seed, expected = 20000 } = fixture;
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(seed.assets, expected);
  const until = (fn, arg, t = limit) => p.waitForFunction(fn, arg, { timeout: t });
  const go = async (path) => {
    await p.goto(origin + path, { timeout: limit });
    assert.equal(new URL(await p.url()).origin, origin);
    await until(
      (g) =>
        localStorage.getItem("creatoros:current-group") === g &&
        location.pathname === "/projects" && !location.search && document.contentType === "text/html" &&
        document.querySelector('[data-page="projects"] [data-slot="studio-projects-list"] h2')
          ?.innerText.includes("项目稿件") &&
        !document.querySelector("[data-slot=route-loading]"),
      seed.group,
    );
    await p.evaluate(
      () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))),
    );
  };
  const name = (n) => "校验素材" + String(n).padStart(5, "0") + ".txt";
  const file = name(search ? 1 : expected),
    q = "孤峰_10%";
  if (!search) await go("/projects");
  else {
    assert.equal(new URL(await p.url()).origin, origin);
    await until(
      (g) =>
        location.pathname === "/assets" &&
        localStorage.getItem("creatoros:current-group") === g &&
        !!document.querySelector("#assets-search"),
      seed.group,
    );
  }
  const selector = search ? "#assets-search" : 'a[href="/assets"]';
  await p.snapshot();
  if (search) await p.fill(selector, q);
  // 采样均在点击窗口之外。CPU 为对应渲染器近似值，不能据此推算桌面总占用。
  const renderer = async () =>
    Object.fromEntries(
      (await p.cdp("Performance.getMetrics")).metrics.map(({ name, value }) => [name, value]),
    );
  await p.cdp("Performance.enable");
  const baseline = await renderer();
  const ready = await p.evaluate(
    ({ file, selector, q, search, limit, group }) => {
      const trigger = document.querySelector(selector);
      if (!trigger?.offsetWidth || (search && trigger.value !== q)) return false;
      const state = {
        trusted: false,
        frames: 0,
        maxGap: 0,
        gaps50: 0,
        overBudget: 0,
        supportsLongTask: PerformanceObserver.supportedEntryTypes.includes("longtask"),
        long: 0,
        longTotal: 0,
        longMax: 0,
        errors: 0,
      };
      state.earlierRouteCount = performance
        .getEntriesByType("resource")
        .filter((e) => new URL(e.name).pathname === "/assets").length;
      const w = window;
      w.__galleryMeasure = state;
      const resourceBuffer = performance.getEntriesByType("resource").length;
      performance.setResourceTimingBufferSize(Math.max(resourceBuffer + 256, 500));
      const addLong = (events) => {
        for (const e of events) {
          if (state.start && e.startTime >= state.start && (!state.finish || e.startTime <= state.finish)) {
            state.long++;
            state.longTotal += e.duration;
            state.longMax = Math.max(state.longMax, e.duration);
          }
        }
      };
      const observer = state.supportsLongTask
        ? new PerformanceObserver(list => addLong(list.getEntries()))
        : null;
      observer?.observe({ type: "longtask" });
      const stop = () => {
        addLong(observer?.takeRecords() ?? []);
        observer?.disconnect();
      };
      const signal = () => {
        if (state.start && !state.finish) state.errors++;
      };
      window.addEventListener("error", signal);
      window.addEventListener("unhandledrejection", signal);
      w.__galleryCleanup = () => {
        stop();
        window.removeEventListener("error", signal);
        window.removeEventListener("unhandledrejection", signal);
      };
      trigger.addEventListener(
        search ? "keydown" : "click",
        (e) => {
          if (!e.isTrusted || (search && e.key !== "Enter")) return;
          state.trusted = true;
          state.epoch = Date.now();
          state.start = performance.now();
          state.inputDelay = Math.max(0, state.start - e.timeStamp);
          let last = state.start, prior;
          const tick = () => {
            const t = performance.now(),
              dt = t - state.start,
              gap = t - last;
            last = t;
            state.frames++;
            state.maxGap = Math.max(state.maxGap, gap);
            if (gap >= 50) state.gaps50++;
            state.overBudget += Math.max(0, Math.round(gap / (1000 / 60)) - 1);
            if (dt > limit - 1500) {
              state.timedOut = true;
              state.done = true;
              return;
            }
            state.first ??= dt;
            if (!state.loading && document.querySelector("[data-slot=route-loading]"))
              state.loading = dt;
            if (
              location.pathname === "/assets" &&
              (!search || new URLSearchParams(location.search).get("q") === q)
            ) {
              state.url ??= dt;
              const first = document.querySelector("button[data-slot=asset-card-button]");
              if (first?.getAttribute("aria-label") === file && !first.disabled) {
                const r = first.getBoundingClientRect();
                const hit = first.contains(
                  document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2),
                );
                if (hit) state.actionable ??= dt;
                if (
                  hit &&
                  first.getAttribute("aria-pressed") === "true" &&
                  document.querySelector("[data-slot=asset-detail-heading]")?.innerText.includes(file) &&
                  localStorage.getItem("creatoros:current-group") === group &&
                  !document.querySelector("[data-slot=route-loading]")
                ) {
                  // 连续两个绘制机会均命中同一素材才算可见，最后一帧也计入卡顿窗口。
                  if (prior === undefined) {
                    prior = dt;
                    requestAnimationFrame(tick);
                    return;
                  }
                  state.finish = t;
                  state.ms = prior;
                  state.frameAfter = dt;
                  state.cardCount = document.querySelectorAll(
                    "button[data-slot=asset-card-button]",
                  ).length;
                  state.dom = document.getElementsByTagName("*").length;
                  state.epochEnd = Date.now();
                  state.done = true;
                  return;
                }
              }
            }
            prior = undefined;
            requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        },
        { capture: true, once: true },
      );
      return true;
    },
    { file, selector, q, search, limit, group: seed.group },
  );
  assert(ready, "触发控件不可用");
  if (search) await p.keyboard.press("Enter");
  else await p.click(selector);
  await until(() => window.__galleryMeasure?.done);
  const end = await renderer();
  await p.cdp("Performance.disable");
  const out = await p.evaluate(
    ({ file, group, search, q }) => {
      const state = window.__galleryMeasure;
      window.__galleryCleanup();
      const rows = performance
        .getEntriesByType("resource")
        .filter((e) => e.startTime >= state.start && e.startTime <= state.finish);
      const sameRoute = rows.filter((e) => {
        const u = new URL(e.name);
        return u.origin === location.origin && u.pathname === "/assets";
      });
      const target = sameRoute.filter((e) => {
        const params = new URL(e.name).searchParams;
        params.delete("_rsc");
        if (!search) return params.size === 0;
        return params.size === 1 && params.get("q") === q;
      });
      const bytes = (items) => items.reduce((n, row) => n + row.transferSize, 0);
      const [first] = target;
      const card = document.querySelector("button[data-slot=asset-card-button][aria-pressed=true]");
      return {
        ...state,
        verified:
          card?.ariaLabel === file &&
          document.querySelector("[data-slot=asset-detail-heading]")?.innerText.includes(file) &&
          localStorage.getItem("creatoros:current-group") === group &&
          document.visibilityState === "visible",
        visible: document.visibilityState,
        width: innerWidth,
        height: innerHeight,
        requests: rows.length,
        transferred: bytes(rows),
        dispatch: rows.filter((e) => new URL(e.name).pathname === "/api/v1/dispatch").length,
        routeCount: target.length,
        routeErrors: target.filter((r) => r.responseStatus >= 400).length,
        otherQueryCount: sameRoute.length - target.length,
        routeBytes: bytes(target),
        decoded: target.reduce((n, e) => n + e.decodedBodySize, 0),
        ...(first
          ? {
              sent: first.requestStart - state.start,
              firstByte: first.responseStart - state.start,
              routeEnd: first.responseEnd - state.start,
            }
          : {}),
        documentWidth: document.documentElement.scrollWidth,
        activePage:
          document.querySelector("[data-slot=pagination-page][aria-current=page]")?.innerText ?? null,
      };
    },
    { file, group: seed.group, search, q },
  );
  const result = Object.fromEntries(
    Object.entries(out).map(([k, v]) => [k, typeof v === "number" ? round(v) : v]),
  );
  if (!out.done || out.timedOut || !out.verified) return { ...result, valid: false };
  // 主指标含事件排队和就绪后的下一个绘制机会。真实交互作为独立的可操作性断言。
  result.visibleMs = round(result.inputDelay + result.frameAfter);
  for (const metric of [
    "LayoutDuration",
    "RecalcStyleDuration",
    "TaskDuration",
    "ScriptDuration",
    "ThreadTime",
    "ProcessTime",
  ]) {
    if (Number.isFinite(end[metric]) && end[metric] >= baseline[metric])
      result[metric + "Ms"] = round((end[metric] - baseline[metric]) * 1000);
  }
  result.heapStart = baseline.JSHeapUsedSize;
  result.heapEnd = end.JSHeapUsedSize;
  result.interactive = false;
  if (result.verified && !result.timedOut) {
    // 在同一页面继续用真实输入确认操作成功，另计从第二次输入到结果的时间。
    // 两次操作间的快照、驱动开销和用户思考时间不计入任一段。
    await p.snapshot();
    const second = name(expected - 1);
    const target = search
      ? "#assets-search"
      : 'button[data-slot=asset-card-button][aria-label="' + second + '"]';
    const armed = await p.evaluate(
      ({ target, second, search }) => {
        const node = document.querySelector(target);
        if (!node?.offsetWidth) return false;
        node.addEventListener(
          search ? "keydown" : "click",
          (e) => {
            if (!e.isTrusted || (search && e.key !== "Home")) return;
            const tick = () => {
              const delta = performance.now() - e.timeStamp;
              if (delta > 5000) return;
              const success = search
                ? document.activeElement === node && node.selectionStart === 0 && node.selectionEnd === 0
                : document
                    .querySelector("[data-slot=asset-detail-heading]")
                    ?.innerText.includes(second) &&
                  document.querySelector("button[data-slot=asset-card-button][aria-pressed=true]")
                    ?.ariaLabel === second;
              if (success) window.__galleryMeasure.actionMs = delta;
              else requestAnimationFrame(tick);
            };
            requestAnimationFrame(tick);
          },
          { capture: true, once: true },
        );
        return true;
      },
      { target, second, search },
    );
    assert(armed, "缺少操作目标");
    await p.click(target);
    if (search) await p.keyboard.press("Home");
    await until(() => window.__galleryMeasure.actionMs >= 0, null, 5500);
    result.actionMs = round(await p.evaluate(() => window.__galleryMeasure.actionMs));
    result.interactive = true;
  }
  result.valid = Boolean(
    result.interactive &&
      result.visibleMs > 0 &&
      result.trusted &&
      result.verified &&
      result.done &&
      result.ms &&
      !result.errors && !result.routeErrors &&
      result.documentWidth <= result.width + 1 &&
      result.cardCount === (search ? 1 : 24),
  );
  return result;
}

export async function galleryPairs(
  p,
  {
    fixtures,
    start = 0,
    pairs = 1,
    phase = "hot",
    launch = 0,
    out,
    withSearch = true,
    menuOut,
    memory = false,
    width = 1440,
    height = 900,
  },
) {
  assert.match(out, /\.jsonl$/);
  assert(!memory || !menuOut, "内存诊断不能混入菜单计时");
  if (menuOut) {assert.match(menuOut, /\.jsonl$/);assert.notEqual(menuOut, out);assert(withSearch);}
  assert(Number.isInteger(pairs) && pairs > 0);
  const data = {};
  for (const key of ["A", "B"]) {
    const fixture = fixtures[key];
    assert.match(fixture.origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert(fixture.build && fixture.snapshot && fixture.revision);
    const raw = await readFile(fixture.file);
    data[key] = {
      ...fixture,
      seed: JSON.parse(raw),
      seedHash: createHash("sha256").update(raw).digest("hex"),
    };
  }
  assert.notEqual(data.A.origin, data.B.origin);
  assert.notEqual(data.A.build, data.B.build);
  assert.notEqual(data.A.revision, data.B.revision);
  assert.equal(data.A.seedHash, data.B.seedHash);
  assert.equal(data.A.snapshot, data.B.snapshot);
  assert(["darwin", "win32"].includes(data.A.platform));
  assert.equal(data.A.platform, data.B.platform);
  assert([26,20000].includes(data.A.seed.assets));
  data.A.expected = data.B.expected = data.A.seed.assets;
  assert(data.A.seed.fileVerified);
  await p.cdp("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false,
  });
  try {
    for (let pair = start; pair < start + pairs; pair++) {
      const order = pair % 2 ? "BA" : "AB";
      for (const key of order) {
        for (const search of withSearch ? [false, true] : [false]) {
          const { build, revision, snapshot, seedHash, origin, platform } = data[key];
          const row = {
            key,
            pair,
            launch,
            phase,
            search,
            order,
            build,
            revision,
            snapshot,
            seedHash,
            origin,
            platform,
            renderer: process.platform,
            size: data[key].expected,
            at: new Date().toISOString(),
          };
          try {
            row.data = await galleryClick(p, data[key], { search });
            if (memory && row.data.valid) {
              const {rendererMemory} = await import("./renderer-memory.mjs");
              row.memory = await rendererMemory(p,origin,data[key].seed.group);
            }
          } catch (error) {
            row.error = String(error.message)
              .split("\n")[0]
              .replace(/(https?:|file:).*/, "")
              .slice(0, 100);
          }
          await appendFile(out, JSON.stringify(row) + "\n");
          console.log(
            phase,
            launch,
            pair,
            key,
            search ? "search" : "open",
            row.data?.ms,
            row.data?.valid,
          );
          if (row.error || !row.data?.valid) throw Error("本次点击需要核对，已保留该样本");
          if (menuOut && search) {
            const {menuRouteClicks} = await import("./menu-latency.mjs");
            await menuRouteClicks(p, data[key], async (route, metrics) => {
              const entry = {...row, id:"menu:"+route, search:false, data:metrics, at:new Date().toISOString()};
              await appendFile(menuOut, JSON.stringify(entry) + "\n");
            });
          }
        }
      }
    }
  } finally {
    await p.cdp("Performance.disable").catch(() => {});
    await p.cdp("Emulation.clearDeviceMetricsOverride");
  }
}
