// 仅编入 T-1530 的隔离候选。所有检查都在应用自己的页面内进行，不接管系统输入。
const sizes = [
  [1280, 800],
  [760, 480],
  [3440, 1440],
];
const workspaceSizes = [sizes[0], sizes[1], [1920, 1080], [3440, 900], sizes[2]];
const draft = "想拍一条 60 秒的城市散步短片，第一条怎么拍？";
const slot = (name) => document.querySelector(`[data-slot="${name}"]`);
const opener = () => document.querySelector('[aria-label="打开 AI 助手"]');
const heading = () => document.querySelector('[data-page="intelligence"] h1');
const prompt = () => slot("prompt-input");
const send = () => slot("submit-button");
const round = (n) => Math.round(100 * n) / 100;
const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));

async function within(label, run) {
  let timer,
    expired = false;
  try {
    await Promise.race([
      run(() => expired),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          expired = true;
          reject(Error(`等待${label}超时`));
        }, 30000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function ready(label, check) {
  await within(label, async (expired) => {
    while (!check()) {
      if (expired()) return;
      await frame();
    }
    await document.fonts.ready;
    await frame();
    const animations = document.getAnimations().filter((a) => {
      const time = a.effect?.getComputedTiming();
      return a.playState === "running" && time && time.endTime < 1000;
    });
    await Promise.allSettled(animations.map((a) => a.finished));
    await frame();
    await frame();
  });
  if (!check()) throw Error(`${label}在绘制后丢失`);
}

// WKWebView 的部分版本没有 currentCSSZoom，逐层读取实际生效的 CSS zoom。
function effectiveZoom(el) {
  let zoom = el.currentCSSZoom;
  if (!(zoom > 0)) {
    zoom = 1;
    for (let node = el; node; node = node.parentElement) {
      const value = getComputedStyle(node).zoom || "normal";
      zoom *= (parseFloat(value) || 1) / (value.endsWith("%") ? 100 : 1);
    }
  }
  return zoom;
}
function typography(el) {
  const css = getComputedStyle(el),
    zoom = effectiveZoom(el);
  return {
    fontSize: round(parseFloat(css.fontSize) * zoom),
    lineHeight: css.lineHeight === "normal" ? "normal" : round(parseFloat(css.lineHeight) * zoom),
    zoom: round(zoom),
  };
}

// 已在原生窗口用固定矩形验证。无 currentCSSZoom 的 WKWebView 报告布局坐标，
// elementFromPoint 却使用视口坐标。这里不乘设备像素比。
function viewportBox(el) {
  const r = el.getBoundingClientRect();
  if (el.currentCSSZoom > 0) return r;
  const z = effectiveZoom(el);
  return new DOMRect(r.left * z, r.top * z, r.width * z, r.height * z);
}

// 复用 T-1517 的祖先裁剪与五点命中判据。失败信息仅含预定义名称与几何量。
function visible(el, name) {
  if (!el || el.matches(":disabled,[aria-disabled=true]")) throw Error(`${name}不可用`);
  const rect = viewportBox(el);
  let left = 0,
    top = 0,
    right = innerWidth,
    bottom = innerHeight;
  for (let node = el; node; node = node.parentElement) {
    const css = getComputedStyle(node);
    if (css.visibility !== "visible" || Number(css.opacity) === 0) throw Error(`${name}不可见`);
    if (node !== el) {
      const box = viewportBox(node);
      if (css.overflowX !== "visible") {
        left = Math.max(left, box.left);
        right = Math.min(right, box.right);
      }
      if (css.overflowY !== "visible") {
        top = Math.max(top, box.top);
        bottom = Math.min(bottom, box.bottom);
      }
    }
    if (css.position === "fixed") break;
  }
  const clip = Math.max(0, left - rect.left, top - rect.top, rect.right - right, rect.bottom - bottom);
  if (rect.width < 1 || rect.height < 1 || clip > 1)
    throw Error(`${name}在 ${innerWidth}×${innerHeight} 裁切 ${round(clip)}px`);
  const x = rect.left + rect.width / 2,
    y = rect.top + rect.height / 2;
  const points = [
    [x, y],
    [rect.left + 2, y],
    [rect.right - 2, y],
    [x, rect.top + 2],
    [x, rect.bottom - 2],
  ];
  const hits = points.filter(([px, py]) => el.contains(document.elementFromPoint(px, py))).length;
  if (hits !== points.length) throw Error(`${name}在 ${innerWidth}×${innerHeight} 命中 ${hits}/5`);
  return { width: round(rect.width), height: round(rect.height), clip: round(clip), hits, ...typography(el) };
}

function snapshot(page) {
  if (document.documentElement.scrollWidth > innerWidth + 1) throw Error(`${page}全页横向溢出`);
  if (page === "workspace") {
    const nav = slot("sidebar-scroll-region");
    if (!heading()?.innerText.includes("内容雷达") || !nav?.clientHeight) throw Error("工作台未就绪");
    const help = heading().nextElementSibling;
    if (help?.tagName !== "P") throw Error("缺少工作台说明");
    return {
      description: typography(help),
      title: visible(heading(), "工作台标题"),
      open: visible(opener(), "助手入口"),
      text: heading().innerText.trim(),
      shellHeight: round(viewportBox(slot("app-shell")).height),
      shellWidth: round(viewportBox(slot("app-shell")).width),
      navOverflow: Math.max(0, nav.scrollHeight - nav.clientHeight),
    };
  }
  const dialog = slot("ai-copilot-dialog");
  const area = slot("copilot-message-scroll");
  if (prompt()?.value !== draft) throw Error(`${page}跨屏后草稿丢失`);
  const input = visible(prompt(), "输入框");
  if (input.width > 1300 || !(input.fontSize >= 16))
    throw Error(`${page}输入区宽 ${input.width}，字号 ${input.fontSize}`);
  const box = viewportBox(area);
  if (
    box.height < 92 ||
    area.scrollWidth > area.clientWidth + 1 ||
    (page === "position" && innerHeight <= 500 && box.width < viewportBox(dialog).width * 0.85)
  )
    throw Error(`${page}消息区不可读`);
  if (
    !slot("ai-copilot-new")?.innerText.includes("新对话") ||
    !slot("ai-copilot-history")?.innerText.includes("历史记录")
  )
    throw Error("对话操作文案缺失");
  return {
    text: [
      slot("ai-copilot-new").innerText.trim(),
      slot("ai-copilot-history").innerText.trim(),
      prompt().placeholder,
    ].join(" "),
    draftRetained: true,
    input,
    send: visible(send(), "发送"),
    history: visible(slot("ai-copilot-history"), "历史记录"),
    newChat: visible(slot("ai-copilot-new"), "新对话"),
    close: visible(slot("ai-copilot-close"), "关闭"),
    messages: { width: round(box.width), height: round(box.height) },
  };
}

// 仅在隔离测试组移动分栏，恢复后退出。实际位移以原生视口为准。
async function checkRail(ctx) {
  const node = document.querySelector('[aria-label="调整作品详情宽度"]');
  if (!node) throw Error("缺少详情分栏");
  const width = () => Number(node.getAttribute("aria-valuenow"));
  const initial = width(),
    dx = initial > 540 ? 120 : -120,
    z = effectiveZoom(node);
  const drag = async (distance) => {
    const before = viewportBox(node),
      start = width(),
      cx = Math.round(before.x + before.width / 2),
      cy = Math.round(before.y + before.height / 2);
    if (!node.contains(document.elementFromPoint(cx, cy))) throw Error("详情分栏不可操作");
    const pointer = (type, x, buttons) =>
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerId: 1,
        pointerType: "mouse",
        isPrimary: true,
        button: 0,
        buttons,
        clientX: x,
        clientY: cy,
      });
    node.dispatchEvent(pointer("pointerdown", cx, 1));
    window.dispatchEvent(pointer("pointermove", cx + distance, 1));
    window.dispatchEvent(pointer("pointerup", cx + distance, 0));
    await ready("分栏偏好", () => width() !== start);
    const after = viewportBox(node);
    return {
      requested: distance,
      pixels: round(after.x - before.x),
      logical: round(width() - start),
      saved: Number(localStorage.getItem("creatoros:intelligence:detail-width")) === width(),
    };
  };
  const moved = await drag(dx),
    back = await drag(-dx);
  await ctx.record("layout-rail", {
    trusted: false,
    zoom: round(z),
    moved,
    back,
    restored: width() === initial,
  });
}

async function measure(ctx, page) {
  const widths = new Set();
  for (const [width, height] of page === "workspace" ? workspaceSizes : sizes) {
    const start = performance.now();
    const actual = await ctx.size(width, height);
    await ready("窗口调整", () => actual.innerWidth === innerWidth && actual.innerHeight === innerHeight);
    const elapsedMs = round(performance.now() - start);
    widths.add(innerWidth);
    await ctx.record("layout", {
      page,
      requested: { width, height },
      viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio },
      elapsedMs,
      body: typography(document.body),
      ...snapshot(page),
    });
  }
  if (page === "workspace") await checkRail(ctx);
  if (widths.size < 2) throw Error(`${page}未实测到不同窗口宽度`);
  const reset = await ctx.size(...sizes[0]);
  await ready("恢复常规窗口", () => reset.innerWidth === innerWidth && reset.innerHeight === innerHeight);
}

async function changeDraft(ctx, page, value) {
  const el = prompt();
  const start = performance.now();
  // 通过输入事件走受控组件的真实 onChange，并用发送按钮的联动验证状态已提交。
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  await ready("草稿同步", () => prompt()?.value === value && send()?.disabled === !value);
  await ctx.record("layout-action", {
    page,
    action: value ? "input" : "clear",
    trusted: false,
    elapsedMs: round(performance.now() - start),
  });
}

// 在同一设置页验证实际的 Radix 弹层。调整窗口会自动收起菜单，所以先调窗，再打开。
async function checkMenu(ctx) {
  const trigger = () => document.querySelector("#sys-density");
  const menu = () => document.querySelector('[role="listbox"]');
  const wide = await ctx.size(...sizes[2]);
  await ready(
    "超宽窗口设置",
    () =>
      wide.innerWidth === innerWidth &&
      wide.innerHeight === innerHeight &&
      document.querySelector("#settings-tab-appearance"),
  );
  document.querySelector("#settings-tab-appearance").click();
  await ready("显示密度", () => trigger()?.getClientRects().length);
  trigger().scrollIntoView({ block: "center", behavior: "instant" });
  await frame();
  await frame();
  const before = trigger().innerText;
  const pos = (el) => {
    const r = viewportBox(el);
    return [r.x, r.y, r.width, r.height].map(round);
  };
  const press = (node, key) =>
    node.dispatchEvent(new KeyboardEvent("keydown", { key, code: key, bubbles: true, cancelable: true }));
  press(trigger(), "ArrowDown");
  await ready(
    "显示密度菜单",
    () => menu()?.querySelector('[role="option"]') && trigger().getAttribute("aria-expanded") === "true",
  );
  await frame();
  await frame();
  const hit = [...menu().querySelectorAll('[role="option"]')].map((el) => {
    const r = viewportBox(el);
    return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
  });
  const geometry = {
    active: pos(trigger()),
    menu: pos(menu()),
    view: [innerWidth, innerHeight],
    rectMode: document.documentElement.dataset.zoomRect,
    hit,
    trusted: false,
  };
  await ctx.record("layout-menu", geometry);
  press(menu(), "Escape");
  await ready("关闭显示密度选项", () => !menu() && trigger()?.getAttribute("aria-expanded") === "false");
  if (!before || before !== trigger().innerText) throw Error("显示密度意外变更");
  const reset = await ctx.size(...sizes[0]);
  await ready("恢复设置窗口", () => reset.innerWidth === innerWidth && reset.innerHeight === innerHeight);
}

export async function layout(ctx, scene) {
  if (scene === "settings") return checkMenu(ctx);
  const state = (ctx.state.layout ??= { step: "workspace" });
  if (state.step === "done") return true;

  async function go(step, path) {
    if (state.pending === path) throw Error(`${step}未进入预期页面`);
    state.step = step;
    state.pending = path;
    await ctx.save();
    location.assign(path);
    return false;
  }
  if (state.pending === location.pathname + location.search) delete state.pending;
  if (state.step === "workspace") {
    if (location.pathname !== "/intelligence" || location.search) return go("workspace", "/intelligence");
    await ready("工作台", () => heading() && opener() && localStorage.getItem("creatoros:current-group"));
    await measure(ctx, "workspace");
    state.step = "assistant";
    await ctx.save();
    visible(opener(), "助手入口");
    const start = performance.now();
    opener().click();
    await ready("助手打开", () => prompt() && slot("copilot-empty"));
    await ctx.record("layout-action", {
      page: "assistant",
      action: "open",
      trusted: false,
      elapsedMs: round(performance.now() - start),
    });
  }
  if (state.step === "assistant" || state.step === "position") {
    const page = state.step;
    const mode = page === "position" ? "positioning" : "chat";
    await ready(
      "对话框",
      () =>
        slot("ai-copilot-dialog")?.dataset.mode === mode &&
        slot(page === "position" ? "positioning-conversation-start" : "copilot-empty") &&
        prompt() &&
        send(),
    );
    await changeDraft(ctx, page, draft);
    await measure(ctx, page);
    await changeDraft(ctx, page, "");
    const close = slot("ai-copilot-close");
    visible(close, "关闭");
    const start = performance.now();
    close.click();
    await ready("关闭对话框", () => !slot("ai-copilot-dialog") && !slot("overlay-panel"));
    await ctx.record("layout-action", {
      page,
      action: "close",
      trusted: false,
      elapsedMs: round(performance.now() - start),
    });
    return page === "assistant"
      ? go("position", "/positioning?copilot=open&surface=positioning")
      : go("handoff", "/intelligence?copilot=open");
  }
  if (state.step !== "handoff") throw Error("布局验收步骤无效");
  await ready(
    "工作台助手",
    () =>
      location.pathname === "/intelligence" &&
      heading() &&
      slot("ai-copilot-dialog")?.dataset.mode === "chat" &&
      prompt()?.value === "" &&
      send()?.disabled,
  );
  state.step = "done";
  await ctx.save();
  return true;
}
