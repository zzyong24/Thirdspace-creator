// 仅由 real-gallery 的同一 Ego Lite 页面调用。起点为搜索后的素材中心。
// 顺序、正文地标与 T-1501 对齐。地标须在对应页面内，侧栏选中和骨架标题均不算就绪。
export const routes = [
  ["/", "待办", "dashboard", 'aside[aria-label="待办、建议与创作入口"] h2[data-slot=card-title]'],
  ["/overview", "创作者总览", "group-overview", "h1", "[data-slot=studio-overview-metrics]"],
  ["/intelligence", "内容雷达", "intelligence", "h1", '[aria-label="内容雷达分类和来源"]'],
  ["/topics", "选题中心", "topics", "h1", "[data-testid=topics-three-column]"],
  ["/projects", "全部项目", "projects", "[data-slot=studio-projects-index] a[aria-current=page] span:first-child", "[data-slot=studio-projects-list]"],
  ["/knowledge", "资料库", "knowledge-library", 'a[href="/knowledge"][aria-current=page]', "[data-slot=knowledge-workspace]"],
  ["/assets", "素材类型", "assets", "[data-slot=asset-filter-type] h2", "button[data-slot=asset-card-button]"],
  ["/canvases", "创作空间", "creative-workspace", "h1", 'aside[aria-label="案例与收藏"] button strong'],
  ["/publishing", "发布中心", "publishing-center", "h1", "[data-slot=content-calendar]"],
  ["/daily-report", "运营分析", "daily-report", "h1", '[role=tablist][aria-label="运营分析视图"]'],
  ["/automations", "自动化", "automations", "h1", "[data-slot=automations-overview]"],
];

// 在页面内执行。事件、帧、资源和长任务使用同一个 performance 时间源。
function arm({ from, origin, group, groupName, selector, file, target, timeout }) {
  const [route, label, page, landmark, content] = target;
  const rendered = (node) =>
    node?.getClientRects().length > 0 &&
    !node.closest('[hidden], [inert], [aria-hidden="true"]') &&
    node.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) !== false;
  function visible(node) {
    if (!rendered(node)) return false;
    const r = node.getBoundingClientRect();
    const x = (Math.max(r.left, 0) + Math.min(r.right, innerWidth)) / 2;
    const y = (Math.max(r.top, 0) + Math.min(r.bottom, innerHeight)) / 2;
    return node.contains(document.elementFromPoint(x, y));
  }
  function scopeMatches() {
    const account = document.querySelector("[data-slot=sidebar-workspace] [data-slot=account-switcher-trigger]");
    return localStorage.getItem("creatoros:current-group") === group &&
      rendered(account) && account.title === groupName;
  }
  if (window.__creatorMenu) return "上一条采样尚未结束";
  if (location.origin !== origin || location.pathname !== from || !scopeMatches()) return "来源页或账号组不符";
  if (innerWidth !== 1440 || innerHeight !== 900 || document.hidden) return "窗口尺寸或可见性不符";
  const links = document.querySelectorAll(selector);
  if (links.length !== 1 || !rendered(links[0]) || links[0].href !== origin + route) return "侧栏目标不可用";

  const types = PerformanceObserver.supportedEntryTypes;
  const state = {
    trusted: false, done: false, timedOut: false, errors: 0,
    frames: 0, maxGap: 0, gaps50: 0, overBudget: 0,
    supportsLongTask: types.includes("longtask"),
    long: 0, longTotal: 0, longMax: 0,
  };
  const rows = [];
  const routeKind = (entry) => {
    const u = new URL(entry.name);
    if (u.origin !== origin || u.pathname !== route) return "other";
    u.searchParams.delete("_rsc");
    return u.search ? "variant" : "target";
  };
  // 既有页面可能有历史读，不能把它们算作本轮请求或一概认定为预取。
  const prior = performance.getEntriesByType("resource").filter((row) => routeKind(row) === "target").length;
  const observer = new PerformanceObserver((list) => rows.push(...list.getEntries()));
  observer.observe({ entryTypes: ["resource", ...(state.supportsLongTask ? ["longtask"] : [])] });
  let frame, previous;
  function waitingFor(dt) {
    if ([...document.querySelectorAll("[data-slot=route-loading]")].some(rendered)) {
      state.loading ??= dt;
      return "占位退出";
    }
    if (document.hidden || location.href !== origin + route) return "目标地址";
    if (!scopeMatches()) return "账号组";
    const main = document.querySelector("#creatoros-main-content");
    const root = main && [...main.querySelectorAll('[data-page="' + page + '"]')].find(rendered);
    const title = root?.querySelector(landmark);
    if (!visible(title) || !title.innerText.includes(label)) return "正文地标";
    if (root.matches('[data-page-state="error"],[data-page-state="loading"]')) return "页面数据";
    if (!content) return null;
    const body = root.querySelector(content);
    if (!rendered(body)) return "正文数据";
    if (route === "/assets" && (!visible(body) || body.disabled ||
        body.getAttribute("aria-pressed") !== "true" || body.getAttribute("aria-label") !== file ||
        !root.querySelector("[data-slot=asset-detail-heading]")?.innerText.includes(file))) return "素材卡和详情";
    if (route === "/canvases") {
      const card = body.closest("button");
      if (!visible(card) || card.disabled || root.querySelector('[role="alert"]')) return "模板卡";
    }
    if (route === "/publishing" && body.dataset.groupId !== group) return "当前组日历";
    return null;
  }
  function finish(error) {
    if (state.done) return;
    if (error) state.error = error;
    state.finish = performance.now();
    state.epochEnd = Date.now();
    state.done = true;
    cancelAnimationFrame(frame);
  }
  function tick() {
    const now = performance.now(), dt = now - state.start, gap = now - previous;
    previous = now;
    state.first ??= dt;
    state.frames++;
    state.maxGap = Math.max(state.maxGap, gap);
    if (gap >= 50) state.gaps50++;
    state.overBudget += Math.max(0, Math.round(gap / (1000 / 60)) - 1);
    if (dt >= timeout) {
      state.timedOut = true;
      return finish("未在观察窗口内确认目标页");
    }
    if (location.href === origin + route) state.url ??= dt;
    // 目标必须连续两帧成立。记录第一帧就绪时刻和紧随其后的绘制机会。
    state.waitingFor = waitingFor(dt);
    if (!state.waitingFor) {
      if (state.ms !== undefined) {
        state.frameAfter = dt;
        state.visibleMs = state.inputDelay + dt;
        return finish();
      }
      state.ms = dt;
    } else {
      delete state.ms;
    }
    frame = requestAnimationFrame(tick);
  }
  function click(event) {
    if (!event.isTrusted || event.button !== 0 || event.target.closest("a") !== links[0] ||
        links[0].href !== origin + route || location.pathname !== from)
      return finish("未命中指定的可信点击");
    state.trusted = true;
    state.epoch = Date.now();
    state.start = previous = performance.now();
    state.inputDelay = Math.max(0, state.start - event.timeStamp);
    frame = requestAnimationFrame(tick);
  }
  const onError = () => {
    if (state.trusted && !state.done) {
      state.errors++;
      finish("测量期间发生页面错误");
    }
  };
  const onVisibility = () => { if (document.hidden) finish("测量期间页面不可见"); };
  document.addEventListener("click", click, { capture: true, once: true });
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onError);

  function collect() {
    cancelAnimationFrame(frame);
    document.removeEventListener("click", click, true);
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onError);
    rows.push(...observer.takeRecords());
    observer.disconnect();
    delete window.__creatorMenu;
    const end = state.finish ?? performance.now();
    const during = (row) => row.startTime >= state.start && row.startTime <= end;
    // 只统计本窗口发起、回读时已报告的资源。月历预取等不同查询只计入总流量。
    const resources = rows.filter((r) => r.entryType === "resource");
    const traffic = resources.filter(during);
    const targets = traffic.filter((r) => routeKind(r) === "target");
    const bytes = (list) => list.reduce((n, row) => n + row.transferSize, 0);
    for (const task of rows.filter((r) => r.entryType === "longtask" && during(r))) {
      state.long++;
      state.longTotal += task.duration;
      state.longMax = Math.max(state.longMax, task.duration);
    }
    const first = targets[0];
    state.waitingFor = waitingFor(end - state.start);
    return {
      ...state,
      verified: Boolean(state.done && !state.error && !state.waitingFor),
      visible: document.visibilityState, width: innerWidth, height: innerHeight,
      documentWidth: document.documentElement.scrollWidth,
      dom: document.querySelector("#creatoros-main-content")?.getElementsByTagName("*").length,
      earlierRouteCount: prior + resources.filter((r) => r.startTime < state.start && routeKind(r) === "target").length,
      requests: traffic.length,
      transferred: bytes(traffic),
      dispatch: traffic.filter((r) => new URL(r.name).pathname === "/api/v1/dispatch").length,
      routeCount: targets.length,
      routeBytes: bytes(targets),
      routeErrors: targets.filter((r) => r.responseStatus >= 400).length,
      otherQueryCount: traffic.filter((r) => routeKind(r) === "variant").length,
      decoded: targets.reduce((n, r) => n + r.decodedBodySize, 0),
      ...(first && {
        ...(first.requestStart > 0 && { sent: first.requestStart - state.start }),
        ...(first.responseStart > 0 && { firstByte: first.responseStart - state.start }),
        routeEnd: first.responseEnd - state.start,
      }),
    };
  }
  window.__creatorMenu = { state, collect };
  return null;
}

export async function menuRouteClicks(p, fixture, record) {
  const { origin, seed } = fixture;
  const timeout = 170000;
  let from = "/assets";
  for (const [seq, target] of routes.entries()) {
    const [route, label] = target;
    const selector = 'nav[data-slot=sidebar-primary-nav] a[data-slot=sidebar-nav-item][href="' + route + '"]';
    const data = { from, route, label, seq, valid: false, trusted: false, verified: false, done: false };
    let stage = "准备", armed = false;
    const collect = async () => {
      const result = await p.evaluate(() => window.__creatorMenu?.collect());
      armed = false;
      if (!result) throw Error("采样页面已被替换");
      Object.assign(data, result);
    };
    try {
      if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) || !seed?.group || !seed.groupName ||
          !seed.fileVerified || seed.assets !== 26) throw Error("只可使用隔离的 26 件生产测试样本");
      if (new URL(await p.url()).origin !== origin) throw Error("不在隔离服务内");
      await p.snapshot({ scope: "full_page" });
      const error = await p.evaluate(arm, {
        from, origin, group: seed.group, groupName: seed.groupName, selector, target, timeout,
        file: "校验素材" + String(seed.assets).padStart(5, "0") + ".txt",
      });
      if (error) throw Error(error);
      armed = true;
      stage = "点击";
      await p.click(selector);
      stage = "等待正文";
      await p.waitForFunction(() => {
        const sample = window.__creatorMenu?.state;
        return !sample || sample.done || !sample.trusted;
      }, undefined, { timeout: timeout + 1500 });
      stage = "回读";
      await collect();
      if (data.error) throw Error(data.error);
      if (!data.trusted || !data.done || !data.verified || data.errors || data.routeErrors ||
          !(data.ms > 0 && data.frameAfter >= data.ms) || data.visible !== "visible" ||
          data.width !== 1440 || data.height !== 900 || data.documentWidth > data.width + 1 ||
          await p.url() !== origin + route) throw Error("未确认目标页稳定显示或发生页面错误");
      data.valid = true;
    } catch (error) {
      if (armed) await collect().catch(() => { data.collectionFailed = true; });
      data.failedAt = stage;
      if (stage === "等待正文" && !data.done) data.timedOut = error?.name === "TimeoutError";
      data.error = String(error?.message || error).split("\n")[0].replace(/(https?:|file:).*/, "").slice(0, 140);
    }
    for (const [key, value] of Object.entries(data))
      if (typeof value === "number") data[key] = Number(value.toFixed(3));
    await record(route, data);
    if (!data.valid) throw Error("菜单点击 " + route + " 未通过，已留存样本：" + data.error);
    from = route;
  }
}
