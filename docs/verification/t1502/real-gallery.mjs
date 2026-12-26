// 同一 Ego Lite 任务内的配对。每次从新打开的项目索引点击，保留页面未就绪、错误和丢帧。
import assert from "node:assert/strict";
import { appendFile, readFile } from "node:fs/promises";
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
        !!document.querySelector("main") &&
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
        long: 0,
        longTotal: 0,
        longMax: 0,
        errors: 0,
      };
      const w = window;
      w.__galleryMeasure = state;
      const resourceBuffer = performance.getEntriesByType("resource").length;
      performance.setResourceTimingBufferSize(Math.max(resourceBuffer + 256, 500));
      const observer = PerformanceObserver.supportedEntryTypes.includes("longtask")
        ? new PerformanceObserver((list) => {
            for (const e of list.getEntries())
              if (
                state.start &&
                e.startTime >= state.start &&
                (!state.finish || e.startTime <= state.finish)
              ) {
                state.long++;
                state.longTotal += e.duration;
                state.longMax = Math.max(state.longMax, e.duration);
              }
          })
        : null;
      observer?.observe({ type: "longtask" });
      const stop = () => observer?.disconnect();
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
          let last = state.start;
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
                  state.finish = t;
                  state.ms = dt;
                  state.cardCount = document.querySelectorAll(
                    "button[data-slot=asset-card-button]",
                  ).length;
                  state.dom = document.getElementsByTagName("*").length;
                  state.epochEnd = Date.now();
                  requestAnimationFrame(() => {
                    state.frameAfter = performance.now() - state.start;
                    state.done = true;
                  });
                  return;
                }
              }
            }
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
  const out = await p.evaluate(
    ({ file, group }) => {
      const state = window.__galleryMeasure;
      window.__galleryCleanup();
      const rows = performance.getEntriesByType("resource").filter((e) => e.startTime >= state.start);
      const target = rows.filter((e) => new URL(e.name).pathname === "/assets");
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
    { file, group: seed.group },
  );
  const result = Object.fromEntries(
    Object.entries(out).map(([k, v]) => [k, typeof v === "number" ? round(v) : v]),
  );
  result.valid = Boolean(
    result.trusted &&
      result.verified &&
      result.done &&
      result.ms &&
      !result.errors &&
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
    width = 1440,
    height = 900,
  },
) {
  assert.match(out, /\.jsonl$/);
  assert(Number.isInteger(pairs) && pairs > 0);
  const data = {};
  for (const [key, fixture] of Object.entries(fixtures))
    data[key] = { ...fixture, seed: JSON.parse(await readFile(fixture.file, "utf8")) };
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
          const row = { key, pair, launch, phase, search, order, at: new Date().toISOString() };
          try {
            row.data = await galleryClick(p, data[key], { search });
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
          if (!row.data?.valid) throw Error("本次点击需要核对，已保留该样本");
        }
      }
    }
  } finally {
    await p.cdp("Emulation.clearDeviceMetricsOverride");
  }
}
