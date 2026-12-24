/** 在仓库已有依赖上运行。每轮仅有一个隔离本地服务。浏览器始终使用 Ego Lite。 */
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { resolve } from "node:path";
import assert from "node:assert/strict";
async function measure(page, url, width, height, count = 30, ready = false) {
  await page.cdp("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false,
  });
  if (!ready) await page.goto(url + "/?copilot=open");
  if (!ready)
    await page.waitForFunction(
      () =>
        window.testLength?.() === 10 &&
        document.querySelector("[data-slot=prompt-input]"),
    );
  const cpu = async () =>
    Object.fromEntries(
      (await page.cdp("Performance.getMetrics")).metrics
        .filter((m) =>
          [
            "TaskDuration",
            "ScriptDuration",
            "LayoutDuration",
            "RecalcStyleDuration",
            "JSHeapUsedSize",
            "Nodes",
          ].includes(m.name),
        )
        .map((m) => [m.name, m.value]),
    );
  await page.cdp("Performance.enable");
  const start = await cpu();
  const rows = await page.evaluate(
    async ({ count, width, height }) => {
      const slot = (k) => document.querySelector('[data-slot="' + k + '"]');
      const frame = () =>
        new Promise((ok) => requestAnimationFrame(() => ok(performance.now())));
      const until = (f) =>
        new Promise((ok, no) => {
          const timer = setTimeout(() => {
            m.disconnect();
            no(new Error("目标未满足 " + f.toString().slice(0, 120)));
          }, 5000);
          const check = () => {
            if (f()) {
              m.disconnect();
              clearTimeout(timer);
              ok(performance.now());
            }
          };
          const m = new MutationObserver(check);
          m.observe(document.getElementById("app"), {
            childList: true,
            subtree: true,
            attributes: true,
          });
          check();
        });
      const long = [];
      const po = new PerformanceObserver((entries) =>
        long.push(...entries.getEntries()),
      );
      po.observe({ type: "longtask" });
      if (innerWidth !== width || innerHeight !== height)
        throw Error("视口未设置");
      const rows = [];
      const groups = [10, 100, 500];
      for (let k = -1; k < count; k++) {
        for (let j = 0; j < 3; j++) {
          const n = groups[(j + k + 3) % 3];
          window.testMount(false);
          await until(() => !slot("overlay-panel"));
          window.testHistory(n);
          await frame();
          const start = performance.now();
          window.testMount(true);
          const hit = await until(() => {
            const a = slot("prompt-input"),
              s = slot("copilot-message-scroll");
            if (
              !s ||
              !a ||
              a.disabled ||
              document.querySelectorAll("[data-slot=copilot-message]")
                .length !== n
            )
              return false;
            const r = a.getBoundingClientRect();
            return (
              s.clientHeight > 0 &&
              document.elementFromPoint(r.x + 15, r.y + 10) === a
            );
          });
          const latest = await until(() =>
            Array.from(document.querySelectorAll("[data-slot=copilot-message]"))
              .at(-1)
              ?.querySelector("strong")
              ?.textContent.includes("第" + n + "条"),
          );
          const next = await frame();
          const full = await until(
            () =>
              document.querySelectorAll("[data-slot=copilot-markdown] strong")
                .length ===
              n / 2,
          );
          const scroll = slot("copilot-message-scroll");
          const ready = await frame();
          const bottom =
            scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop;
          const all =
            document.querySelectorAll("[data-slot=copilot-markdown] li")
              .length === n;
          const visible =
            Array.from(document.querySelectorAll("[data-slot=copilot-message]"))
              .at(-1)
              .getBoundingClientRect().top <
            scroll.getBoundingClientRect().bottom;
          const end = await frame();
          if (
            window.richHistory &&
            ["table", "del", "a[href]"].some(
              (tag) =>
                document.querySelectorAll("[data-slot=copilot-markdown] " + tag)
                  .length !==
                n / 2,
            )
          )
            throw Error("长历史的 GFM 内容未交付");
          if (!all || window.err.length || !visible || Math.abs(bottom) > 3)
            throw Error(
              JSON.stringify({
                n,
                bottom,
                all,
                visible,
                err: window.err.slice(-2),
              }),
            );
          long.push(...po.takeRecords());
          const slow = long.filter(
            (e) => e.startTime >= start - 1 && e.startTime < ready,
          );
          const ms = (v) => Math.round(v * 100) / 100;
          if (k >= 0)
            rows.push([
              n,
              ms(hit - start),
              ms(latest - start),
              ms(next - start),
              ms(full - start),
              ms(ready - start),
              slow.length,
              Math.max(0, ...slow.map((e) => e.duration)),
              ms(slow.reduce((a, b) => a + b.duration, 0)),
              ms(bottom),
            ]);
        }
      }
      po.disconnect();
      return rows;
    },
    { count, width, height },
  );
  const end = await cpu();
  return {
    ts: new Date().toISOString(),
    width,
    height,
    columns: [
      "messages",
      "interactive",
      "latest",
      "nextFrame",
      "richAfterFrame",
      "allReadyFrame",
      "longCount",
      "longMax",
      "longMs",
      "bottom",
    ],
    start,
    end,
    rows,
  };
}

async function measureRound(page, url, width, height, count = 6, rich = false) {
  await page.cdp("Performance.enable");
  const gc = async () => {
    await page.cdp("HeapProfiler.collectGarbage");
    const d = await page.cdp("Memory.getDOMCounters");
    const metrics = Object.fromEntries(
      (await page.cdp("Performance.getMetrics")).metrics
        .filter((m) =>
          [
            "Nodes",
            "JSHeapUsedSize",
            "Documents",
            "Frames",
            "JSEventListeners",
          ].includes(m.name),
        )
        .map((m) => [m.name, m.value]),
    );
    return { ...d, ...metrics };
  };
  await page.cdp("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await page.goto(url + "/?copilot=open");
  await page.waitForFunction(
    () =>
      window.testLength?.() === 10 &&
      document.querySelector("[data-slot=prompt-input]"),
  );
  await page.click("[data-slot=prompt-input]");
  if (rich)
    await page.evaluate(() => {
      window.richHistory = true;
    });
  const base = await gc();
  for (let i = 0; i < count; i++) {
    const result = await measure(page, url, width, height, 6, true);
    const retained = await gc();
    console.log(JSON.stringify({ ...result, base, retained }));
  }
}

async function interactions(
  page,
  url,
  width,
  height,
  n,
  keys = 32,
  rich = false,
) {
  const until = (fn, v) => page.waitForFunction(fn, v, { timeout: 8000 });
  await page.cdp("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await page.goto(url);
  const selector = "[data-slot=prompt-input]";
  await until(
    () =>
      window.testLength?.() === 10 &&
      document.querySelector("[data-slot=prompt-input]"),
  );
  await page.cdp("Performance.enable");
  const taskMs = async () =>
    1000 *
    (await page.cdp("Performance.getMetrics")).metrics.find(
      (x) => x.name === "TaskDuration",
    ).value;
  const startTask = await taskMs();
  await page.evaluate(
    ({ n, rich }) => {
      window.richHistory = rich;
      window.testHistory(n);
    },
    { n, rich },
  );
  await until(
    (n) =>
      document.querySelectorAll("[data-slot=copilot-markdown] strong")
        .length ===
      n / 2,
    n,
  );
  await page.click(selector);
  await page.fill(selector, "");
  await page.evaluate(async () => {
    const s = (k) => document.querySelector('[data-slot="' + k + '"]');
    const frame = () =>
      new Promise((done) =>
        requestAnimationFrame(() => done(performance.now())),
      );
    await frame();
    await frame();
    const a = s("prompt-input");
    const data = (window.trial = {
      keys: [],
      time: [],
      long: [],
      resize: [],
      events: [],
      ime: [],
    });
    const eventObserver = new PerformanceObserver((b) => {
      for (const e of b.getEntries())
        if (e.name === "keydown") data.events.push(e.duration);
    });
    eventObserver.observe({ type: "event", durationThreshold: 16 });
    const observer = new PerformanceObserver((b) =>
      data.long.push(...b.getEntries().map((e) => [e.startTime, e.duration])),
    );
    observer.observe({ type: "longtask" });
    let start;
    document.addEventListener(
      "input",
      (e) => {
        if (e.target === a) start = performance.now();
      },
      true,
    );
    document.addEventListener("input", (e) => {
      if (e.target !== a || !e.isTrusted) return;
      if (e.isComposing || e.inputType === "insertCompositionText") {
        data.ime.push(e.inputType);
        return;
      }
      const width = a.offsetWidth,
        at = start;
      data.keys.push([
        a.value.length,
        +(performance.now() - at).toFixed(2),
        width,
      ]);
      requestAnimationFrame(() =>
        data.time.push(+(performance.now() - at).toFixed(2)),
      );
    });
    new ResizeObserver(() =>
      data.resize.push([performance.now(), s("overlay-panel").offsetWidth]),
    ).observe(s("overlay-panel"));
    window.ui = { s, frame };
  });
  const initial = await taskMs();
  for (let i = 0; i < keys; i++) await page.keyboard.press("a");
  await until((keys) => window.trial.time.length >= keys, keys);
  const keyboard = await page.evaluate(async (keys) => {
    const { frame, s } = window.ui;
    await frame();
    await frame();
    const data = window.trial;
    if (
      data.keys.length !== keys ||
      s("prompt-input").value !== "a".repeat(keys) ||
      !data.keys.every(([v, , w], i) => v === i + 1 && w > 0)
    )
      throw Error("输入有丢失");
    return {
      keys: data.keys.map((r) => r[1]),
      raf: data.time,
      events: data.events,
      long: data.long.slice(),
    };
  }, keys);
  await page.cdp("Input.imeSetComposition", {
    text: "zhong",
    selectionStart: 5,
    selectionEnd: 5,
  });
  await page.cdp("Input.imeSetComposition", {
    text: "中文",
    selectionStart: 2,
    selectionEnd: 2,
  });
  await page.cdp("Input.insertText", { text: "中文" });
  const ime = await page.evaluate(async (keys) => {
    const { s, frame } = window.ui;
    await frame();
    await frame();
    if (
      s("prompt-input").value !== "a".repeat(keys) + "中文" ||
      !window.trial.ime.length
    )
      throw Error("组合输入未保存");
    return window.trial.ime.length;
  }, keys);
  if (rich) {
    const ok = await page.evaluate(
      (n) =>
        ["table", "del", "a[href]"].every(
          (tag) =>
            document.querySelectorAll("[data-slot=copilot-markdown] " + tag)
              .length ===
            n / 2,
        ),
      n,
    );
    if (!ok) throw Error("键盘操作后富文本数目不一致");
  }
  const typed = await taskMs();
  const scroll = await page.evaluate(async (n) => {
    const { s, frame } = window.ui;
    const scroll = s("copilot-message-scroll"),
      list = s("copilot-messages");
    const first = list.querySelector("[data-slot=copilot-message]"),
      newest = () =>
        Array.from(list.querySelectorAll("[data-slot=copilot-message]")).at(-1),
      last = newest();
    const visible = (el) =>
      el.getBoundingClientRect().top < scroll.getBoundingClientRect().bottom &&
      el.getBoundingClientRect().bottom > scroll.getBoundingClientRect().top;
    if (!visible(last)) throw Error("首次未到底部");
    const start = performance.now();
    const durations = [];
    scroll.scrollTop = 0;
    await frame();
    await frame();
    const range = document.createRange();
    range.selectNodeContents(first);
    if (!visible(first) || !range.toString().includes("第1条"))
      throw Error("首次未到顶部");
    let prev = await frame();
    for (let i = 1; i <= 36; i++) {
      scroll.scrollTop = ((scroll.scrollHeight - scroll.clientHeight) * i) / 36;
      const now = await frame();
      durations.push(+(now - prev).toFixed(2));
      prev = now;
    }
    scroll.scrollTop = scroll.scrollHeight;
    await frame();
    await frame();
    const latest = last.querySelector("strong");
    if (!visible(last) || !latest.textContent.includes("第" + n + "条"))
      throw Error("末条不可见");
    scroll.scrollTop = 0;
    await frame();
    await frame();
    window.testAppendAssistant();
    for (
      let i = 0;
      i < 30 &&
      !newest()
        .querySelector("strong")
        ?.textContent.includes("第" + (n + 2) + "条");
      i++
    )
      await frame();
    await frame();
    await frame();
    const keptTop = visible(first);
    if (
      !newest()
        .querySelector("strong")
        ?.textContent.includes("第" + (n + 2) + "条") ||
      list.querySelectorAll("strong").length !== n / 2 + 1
    )
      throw Error("新增的正文未正常显示");
    window.testHistory(n);
    await frame();
    await frame();
    scroll.scrollTop = scroll.scrollHeight;
    await frame();
    await frame();
    return {
      keptTop,
      durations,
      long: window.trial.long.filter(([at]) => at >= start).map((r) => r[1]),
    };
  }, n);
  const scrolled = await taskMs();
  const drag = [];
  for (let i = 0; i < 2; i++) {
    const [x, y, initial, start] = await page.evaluate(async () => {
      const { s, frame } = window.ui;
      await frame();
      await frame();
      const r = s("ai-copilot-resize-handle").getBoundingClientRect();
      return [
        r.right - 12,
        r.bottom - 12,
        s("overlay-panel").offsetWidth,
        performance.now(),
      ];
    });
    const steps = 24,
      distance = width >= 3000 ? 720 : 192;
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (let j = 1; j <= steps; j++)
      await page.mouse.move(x + (distance * j) / steps, y);
    await page.mouse.up();
    await until(
      (expected) => window.ui.s("overlay-panel").offsetWidth === expected,
      initial + distance * 2,
    );
    drag.push(
      await page.evaluate(async (start) => {
        const { s, frame } = window.ui;
        await frame();
        await frame();
        const r = window.trial.resize.filter(([at]) => at >= start);
        const end = s("overlay-panel").offsetWidth;
        s("ai-copilot-resize-handle").focus();
        return {
          ms: +(performance.now() - start).toFixed(2),
          width: end,
          events: r.length,
          long: window.trial.long
            .filter(([at]) => at >= start)
            .map((r) => r[1]),
        };
      }, start),
    );
    await page.keyboard.press("Home");
    await until(
      (initial) => window.ui.s("overlay-panel").offsetWidth === initial,
      initial,
    );
  }
  const ok = await page.evaluate(
    (keys) =>
      window.err.length === 0 &&
      window.ui.s("prompt-input").value === "a".repeat(keys) + "中文",
    keys,
  );
  if (!ok) throw Error("运行异常或草稿丢失");
  const endTask = await taskMs();
  const workMs = {
    open: initial - startTask,
    type: typed - initial,
    scroll: scrolled - typed,
    resize: endTask - scrolled,
    total: endTask - startTask,
  };
  return { width, height, n, keyboard, ime, scroll, drag, workMs };
}

async function wheel(page, url, width, height, steps = 72) {
  await page.cdp("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await page.goto(url);
  await page.waitForFunction(
    () =>
      window.testLength?.() === 10 &&
      document.querySelector("[data-slot=prompt-input]"),
  );
  await page.evaluate(() => window.testHistory(500));
  await page.waitForFunction(
    () =>
      document.querySelectorAll("[data-slot=copilot-markdown] strong")
        .length === 250,
  );
  const { x, y } = await page.evaluate(async () => {
    const s = document.querySelector("[data-slot=copilot-message-scroll]");
    const frame = () =>
      new Promise((done) =>
        requestAnimationFrame(() => done(performance.now())),
      );
    s.scrollTop = 0;
    await frame();
    await frame();
    const r = s.getBoundingClientRect();
    const w = (window.wheelData = {
      start: s.scrollTop,
      events: 0,
      scrolls: [],
      frames: [],
      long: [],
      done: false,
    });
    new PerformanceObserver((b) => {
      w.long.push(...b.getEntries().map((e) => e.duration));
    }).observe({ type: "longtask" });
    s.addEventListener(
      "wheel",
      (e) => {
        if (e.isTrusted) w.events++;
      },
      { passive: true },
    );
    s.addEventListener(
      "scroll",
      () => {
        if (!w.done) w.scrolls.push(performance.now());
      },
      { passive: true },
    );
    const tick = () => {
      if (w.done) return;
      w.frames.push(performance.now());
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    return {
      x: Math.round(r.left + r.width / 2),
      y: Math.round(r.top + r.height / 2),
    };
  });
  await page.mouse.move(x, y);
  for (let i = 0; i < steps; i++)
    await page.cdp("Input.dispatchMouseEvent", {
      type: "mouseWheel",
      x,
      y,
      deltaX: 0,
      deltaY: 112,
      pointerType: "mouse",
    });
  return await page.evaluate(async (steps) => {
    const s = document.querySelector("[data-slot=copilot-message-scroll]"),
      w = window.wheelData;
    for (let i = 0; i < 12; i++)
      await new Promise((done) => requestAnimationFrame(done));
    w.done = true;
    const t = w.frames.filter(
      (v) => v >= w.scrolls[0] && v <= w.scrolls.at(-1),
    );
    if (
      w.events === 0 ||
      w.scrolls.length === 0 ||
      s.scrollTop < steps * 60 ||
      !t.length ||
      window.err.length
    )
      throw Error(
        "滚轮观测不足 " +
          JSON.stringify([w.events, w.scrolls.length, s.scrollTop, t.length]),
      );
    return {
      steps,
      events: w.events,
      scrolls: w.scrolls.length,
      top: s.scrollTop,
      frames: t.slice(1).map((v, i) => +(v - t[i]).toFixed(1)),
      long: w.long,
    };
  }, steps);
}

async function access(page, origin) {
  await page.cdp("Emulation.setDeviceMetricsOverride", {
    width: 3440,
    height: 1370,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await page.goto(origin);
  await page.waitForFunction(
    () =>
      window.testLength?.() === 10 &&
      document.querySelector("[data-slot=prompt-input]"),
  );
  // 切换前后在同一页采样，快照放在读屏树构建之前。跨文档的堆总量不作应用占用。
  const heap = async () => {
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );
    await page.cdp("HeapProfiler.collectGarbage");
    const { usedSize } = await page.cdp("Runtime.getHeapUsage");
    const { documents, nodes, jsEventListeners } = await page.cdp(
      "Memory.getDOMCounters",
    );
    return { usedSize, documents, nodes, jsEventListeners };
  };
  const history = async (n) => {
    await page.evaluate((n) => window.testHistory(n), n);
    await page.waitForFunction(
      (n) =>
        document.querySelectorAll("[data-slot=copilot-markdown] strong")
          .length ===
        n / 2,
      n,
    );
  };
  const memory = [];
  for (let i = 0; i < 6; i++) {
    if (i) {
      await page.evaluate(() => {
        window.testHistory(10);
        window.testMount(true);
      });
    }
    await history(10);
    const start = await heap();
    await history(500);
    const open = await heap();
    await page.evaluate(() => window.testMount(false));
    await page.waitForFunction(
      () => !document.querySelector("[data-slot=prompt-input]"),
    );
    // 主动关闭助手仍保留会话中的 500 条原文。只考察界面释放。
    const closed = await heap();
    if (i) memory.push({ start, open, closed });
  }
  await page.evaluate(() => window.testMount(true));
  await history(500);
  const ax = await page.cdp("Accessibility.getFullAXTree");
  const list = ax.nodes.find(
    (node) => node.name?.value === "助手活动记录" && node.role.value === "list",
  );
  if (!list) throw Error("无碍阅读列表缺失");
  const byId = new Map(ax.nodes.map((node) => [node.nodeId, node]));
  const visibleChildren = (node) =>
    (node.childIds ?? []).flatMap((id) => {
      const n = byId.get(id);
      return !n
        ? []
        : n.ignored || ["none", "generic"].includes(n.role.value)
          ? visibleChildren(n)
          : [n];
    });
  const items = visibleChildren(list);
  const texts = (node) =>
    node.role.value === "StaticText"
      ? (node.name?.value ?? "")
      : (node.childIds ?? []).map((id) => texts(byId.get(id))).join("");
  const inOrder = items.filter(
    (n, i) =>
      n.role.value === "listitem" && texts(n).includes("第" + (i + 1) + "条"),
  ).length;
  const result = await page.evaluate(async () => {
    const list = document.querySelector("[data-slot=copilot-messages]");
    const range = document.createRange(),
      selection = window.getSelection();
    range.selectNodeContents(list);
    selection.removeAllRanges();
    selection.addRange(range);
    const text = selection.toString();
    selection.removeAllRanges();
    const count = Array.from(
      { length: 500 },
      (_, i) => "第" + (i + 1) + "条",
    ).filter((label) => text.includes(label)).length;
    const search = window.find("第243条", false, false, true);
    await new Promise((r) =>
      requestAnimationFrame(() => requestAnimationFrame(r)),
    );
    const match = selection.toString();
    selection.removeAllRanges();
    const rows = Array.from(
      list.querySelectorAll("[data-slot=copilot-message]"),
    );
    const styles = getComputedStyle(list),
      parent = getComputedStyle(rows[0].parentElement);
    return {
      count,
      search,
      match,
      rows: rows.length,
      spacing: styles.rowGap,
      insideSpacing: parent.rowGap,
      markdown: Object.fromEntries(
        ["p", "strong", "ul", "li", "li + li"].map((selector) => {
          const element = list.querySelector(
            "[data-slot=copilot-markdown] " + selector,
          );
          const style = getComputedStyle(element);
          return [
            selector,
            {
              font: style.fontFamily,
              weight: style.fontWeight,
              size: style.fontSize,
              line: style.lineHeight,
              color: style.color,
              margins: style.margin,
              marker: style.listStyleType,
            },
          ];
        }),
      ),
    };
  });
  const info = { items: items.length, inOrder, ...result, memory };
  console.log(JSON.stringify(info));
  if (
    items.length !== 500 ||
    inOrder !== 500 ||
    result.rows !== 500 ||
    result.count !== 500 ||
    !result.search ||
    !result.match.includes("第243条") ||
    result.spacing !== result.insideSpacing
  )
    throw Error("长历史读屏、选区或查找不完整 " + JSON.stringify(info));
}

async function arm(page) {
  await page.evaluate(() => {
    const sel = (k) => document.querySelector("[data-slot=" + k + "]");
    const expected = "48 除以 6 等于 8，每组分到 8 条素材。";
    window.measure = { click: null };
    document.addEventListener(
      "click",
      (e) => {
        if (!e.target.closest("[data-slot=submit-button]")) return;
        const rec = (window.measure = {
          click: performance.now(),
          trusted: e.isTrusted,
          base: window.testLength(),
          maxLong: 0,
        });
        const po = new PerformanceObserver((items) => {
          for (const l of items.getEntries())
            if (l.startTime >= rec.click)
              rec.maxLong = Math.max(rec.maxLong, l.duration);
        });
        po.observe({ type: "longtask" });
        function inspect() {
          const list = sel("copilot-messages"),
            messages = list?.querySelectorAll("[data-slot=copilot-message]"),
            last = messages?.[messages.length - 1];
          if (
            !list ||
            messages.length < rec.base + 2 ||
            !last ||
            last.dataset.role !== "assistant" ||
            !last.textContent.includes(expected)
          )
            return;
          const text = last.querySelector("[data-slot=copilot-markdown] p");
          if (!text || text.innerText.trim() !== expected) return;
          rec.dom ??= performance.now() - rec.click;
          const box = text.getBoundingClientRect(),
            area = sel("copilot-message-scroll").getBoundingClientRect();
          if (
            box.bottom > area.bottom + 1 ||
            box.top < area.top - 1 ||
            !text.contains(
              document.elementFromPoint(box.x + 10, box.y + box.height / 2),
            )
          )
            return;
          if (rec.first != null) return;
          rec.first = performance.now() - rec.click;
          requestAnimationFrame(() => {
            rec.raf = performance.now() - rec.click;
            requestAnimationFrame(() => {
              rec.raf2 = performance.now() - rec.click;
            });
          });
        }
        const observer = new MutationObserver(inspect);
        observer.observe(document.querySelector("#app"), {
          subtree: true,
          childList: true,
          characterData: true,
          attributes: true,
        });
        const s = sel("copilot-message-scroll");
        s.addEventListener("scroll", inspect);
        function watch() {
          inspect();
          if (
            window.testStatus() === "error" ||
            performance.now() - rec.click > 12000
          ) {
            rec.error = window.testStatus();
          }
          if (
            (rec.raf2 != null && window.testStatus() === "ready") ||
            rec.error
          ) {
            observer.disconnect();
            po.disconnect();
            s.removeEventListener("scroll", inspect);
            rec.done = performance.now() - rec.click;
            const request = performance
              .getEntriesByType("resource")
              .find(
                (e) => e.name.endsWith("/api/chat") && e.startTime > rec.click,
              );
            rec.sent = request?.startTime - rec.click;
            rec.headers = request?.responseStart - rec.click;
            rec.finished = request?.responseEnd - rec.click;
            rec.rows = window.testLength();
            return;
          }
          requestAnimationFrame(watch);
        }
        requestAnimationFrame(watch);
      },
      true,
    );
  });
}

async function click(page) {
  await page.fill(
    "[data-slot=prompt-input]",
    "把 48 条素材平均分给 6 组，每组分到几条？",
  );
  await page.waitForFunction(
    () => document.querySelector("[data-slot=submit-button]:enabled"),
    undefined,
    { timeout: 5000 },
  );
  await page.click("[data-slot=submit-button]");
  await page.waitForFunction(() => window.measure?.done != null, undefined, {
    timeout: 15000,
  });
  return page.evaluate(() => ({
    ...window.measure,
    err: window.err.slice(-2),
    status: window.testStatus(),
    tail: document.body.innerText.slice(-135),
  }));
}

async function series(
  page,
  url,
  count = 30,
  width = 3440,
  height = 1370,
  base = 0,
  offsetStart = 0,
) {
  await page.cdp("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await page.goto(url);
  await page.waitForFunction(
    () =>
      document.querySelector("[data-slot=ai-copilot-new]") &&
      window.testLength?.() >= 0,
  );
  await arm(page);
  const offsets = [
    0, 80, 250, 540, 900, 1250, 1740, 50, 530, 1050, 1400, 1950, 70, 280, 730,
  ];
  const columns = [
    "offset",
    "sent",
    "headers",
    "dom",
    "first",
    "raf",
    "raf2",
    "finished",
    "done",
    "maxLong",
  ];
  const rows = [];
  for (let j = base; j < base + count; j++) {
    const offset = j === -1 ? -1 : offsets[(offsetStart + j) % offsets.length];
    if (offset > 0) await new Promise((done) => setTimeout(done, offset));
    await page.click("[data-slot=ai-copilot-new]");
    await page.waitForFunction(
      () =>
        window.testLength() === 0 &&
        !document.querySelector("[data-slot=copilot-message]"),
      undefined,
      { timeout: 5000 },
    );
    const r = await click(page);
    if (
      !r.trusted ||
      r.error ||
      r.rows !== 2 ||
      r.base !== 0 ||
      r.err.length ||
      r.status !== "ready" ||
      !r.first ||
      !r.headers ||
      !r.raf2
    )
      throw Error(JSON.stringify(r));
    const row = [
      offset,
      ...columns.slice(1).map((k) => Math.round(r[k] * 100) / 100),
    ];
    rows.push(row);
    if (rows.length === 5 || j === base + count - 1 || offset === -1)
      console.log(
        JSON.stringify({
          ts: new Date().toISOString(),
          width,
          height,
          columns,
          rows: rows.splice(0),
        }),
      );
  }
}

// 下面的包装仅启动本机服务并向 Ego Lite 传递测量函数。
const out = import.meta.dirname;
const mode = process.argv[2],
  index = Number(process.argv[3] ?? 0),
  count = Number(process.argv[4] ?? 25);
assert(
  ["pi", "codex", "history", "wheel", "access", "rich", "richwork"].includes(
    mode,
  ) &&
    Number.isInteger(index) &&
    index >= 0 &&
    Number.isInteger(count) &&
    count > 0 &&
    count <= 100,
);
const chat = mode === "pi" || mode === "codex";
const name = "CreatorOS 1497 优化验收";
async function ego(src) {
  // 同时读取服务端的逐轮回执。同步等待浏览器会阻塞 stdout 消费并误报缺失。
  const client = spawn("ego-browser", ["nodejs"], { timeout: 250_000 });
  let stdout = "",
    stderr = "";
  client.stdout.setEncoding("utf8").on("data", (part) => {
    stdout += part;
  });
  client.stderr.setEncoding("utf8").on("data", (part) => {
    stderr += part;
  });
  client.stdin.end(src);
  const [status] = await once(client, "close");
  if (status !== 0)
    throw Error("浏览器测试失败 " + (stdout + "\n" + stderr).slice(-1000));
  return stdout + "\n" + stderr;
}
execFileSync("ego-browser", ["skill"], { stdio: "ignore" });
const server = spawn(
  process.execPath,
  [
    "--import",
    "tsx",
    resolve(out, "ui-server.mts"),
    ...(chat ? ["--chat"] : []),
    ...(mode === "codex" ? ["--codex"] : []),
  ],
  {
    cwd: resolve(out, "../../../frontend"),
    env: { ...process.env, TSX_DISABLE_CACHE: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  },
);
const stopped = once(server, "exit");
let serverLog = "";
server.stderr.pipe(process.stderr);
try {
  const origin = await new Promise((yes, no) => {
    const timer = setTimeout(() => no(Error("测量服务启动超时")), 60_000);
    const finish = () => clearTimeout(timer);
    server.stdout.on("data", (bytes) => {
      serverLog += bytes;
      const url = serverLog.match(
        /Listening (http:\/\/127\.0\.0\.1:[0-9]+)/,
      )?.[1];
      if (url) {
        finish();
        yes(url);
      }
    });
    server.once("exit", () => {
      finish();
      no(Error("测量服务已退出"));
    });
  });
  const intro =
    "const name=" +
    JSON.stringify(name) +
    ';const task=(await listTaskSpaces()).some(s=>s.name===name)?await useTaskSpace(name):await createTaskSpace(name);const page=task.page("p1");\n';
  const body = [
    measure,
    measureRound,
    interactions,
    wheel,
    access,
    arm,
    click,
    series,
  ]
    .map((f) => f.toString())
    .join("\n");
  const options = JSON.stringify({ origin, mode, index, count });
  async function run(page, { origin, mode, index, count }) {
    if (mode === "access") await access(page, origin);
    else if (mode === "richwork") {
      for (let i = 0; i < 5; i++)
        console.log(
          JSON.stringify(
            await interactions(page, origin, 3440, 1370, 500, 32, true),
          ),
        );
    } else if (mode === "rich")
      await measureRound(page, origin, 3440, 1370, 5, true);
    else if (mode === "history") {
      for (const [w, h] of [
        [1728, 918],
        [3440, 1370],
      ]) {
        await measureRound(page, origin, w, h, 5);
        for (const n of [10, 100, 500])
          console.log(
            JSON.stringify(await interactions(page, origin, w, h, n)),
          );
      }
    } else if (mode === "wheel") {
      for (const [width, height] of [
        [1728, 918],
        [3440, 1370],
      ])
        for (let i = 0; i < 6; i++)
          console.log(
            JSON.stringify({
              width,
              height,
              wheel: await wheel(page, origin, width, height),
            }),
          );
    } else {
      await series(page, origin, count + 1, 3440, 1370, -1, index);
    }
  }
  const result = await ego(
    intro + body + "\nawait (" + run.toString() + ")(page," + options + ");",
  );
  const rows = result
    .split("\n")
    .filter((l) => l.startsWith("{"))
    .map((l) => JSON.parse(l));
  if (chat) {
    const rc = serverLog
      .split("\n")
      .filter((l) => l.startsWith('{"turns"'))
      .map((l) => JSON.parse(l));
    assert.equal(rc.length, count + 1);
    assert.equal(rows.flatMap((d) => d.rows).length, count + 1);
    assert(
      rc.every(
        (r, i) =>
          r.requests === i + 1 &&
          r.turns === r.requests &&
          r.ledger === 1 &&
          r.messages === 2 &&
          r.status === "succeeded" &&
          r.engine === mode,
      ),
    );
    console.log(JSON.stringify({ mode, index, count, verified: rc.length }));
  }
  for (const row of rows) console.log(JSON.stringify(row));
} finally {
  if (server.exitCode === null) server.kill("SIGINT");
  await stopped;
}
