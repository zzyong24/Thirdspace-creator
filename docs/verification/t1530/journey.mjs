/**
 * 仅供 T-1530 的隔离原生客户端加载。由外层负责正常激活、持久化、切换进程和
 * 受控上游。每次整页跳转后重新进入，所有修改业务数据的动作都只执行一次。
 * 只使用当前页面的产品客户端和控件，不读取握手、登录凭据或替换请求。
 */
const page = { page: 1, pageSize: 100 };
const groupName = "原生桌面流程验收组";
const model = "local-retry-fixture";
const pausedCode = "CHAT_MODEL_RETRY_PAUSED";
const assistant = "/intelligence?copilot=open";
const settings = "/settings?highlight=text-model";
const result = "48 除以 6 等于 8，每组分到 8 条素材。";
const question = (n) => `第${n}轮。把 48 条素材平均分给 6 组，每组分到几条？`;
const prompt = "[data-slot=prompt-input]";
const send = "[data-slot=submit-button]";
const user = "[data-slot=copilot-message][data-role=user]";
const reply = "[data-role=assistant] [data-slot=copilot-markdown] p";
const alert = "[data-slot=copilot-error]";
const busy = "[data-slot=route-loading],[data-slot=prompt-stop],[data-slot=copilot-error-auto-recovery]";
const find = (selector) => document.querySelector(selector);
const all = (selector) => [...document.querySelectorAll(selector)];
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const currentGroup = () => localStorage.getItem("creatoros:current-group");
const ms = (value) => Math.round(value * 10) / 10;

function check(condition, why) {
  if (!condition) throw new Error(why);
}

async function until(read, why, limitMs = 60_000) {
  const deadline = performance.now() + limitMs;
  do {
    const value = read();
    if (value) return value;
    await wait(50);
  } while (performance.now() < deadline);
  throw new Error(why);
}

// 失败只带固定操作名和 HTTP 状态，避免把服务端错误里的输入或文件路径传回。
async function call(ctx, method, input = {}) {
  try {
    return await ctx.client[method](input);
  } catch (error) {
    const code = Number.isInteger(error?.status) ? ` HTTP ${error.status}` : "";
    throw new Error(`验收接口 ${method} 未完成${code}`);
  }
}

async function identity(...ids) {
  check(
    ids.every((id) => typeof id === "string" && id),
    "缺少验收对象标识",
  );
  const bytes = new TextEncoder().encode(JSON.stringify(ids));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (x) => x.toString(16).padStart(2, "0")).join("");
}

async function stage(ctx, name) {
  ctx.state.journey.stage = name;
  await ctx.save();
  await ctx.record("journey-stage", { phase: ctx.phase, stage: name });
}

async function go(ctx, path) {
  const j = ctx.state.journey;
  check(j.destination !== path, "验收页面重定向后没有到达目标");
  j.destination = path;
  await ctx.save();
  location.assign(path);
}

function reachable(node) {
  if (!node?.isConnected || node.disabled) return false;
  const r = node.getBoundingClientRect();
  return (
    r.width > 0 &&
    r.height > 0 &&
    node.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
  );
}

async function control(read, label) {
  const node = await until(() => {
    const el = read();
    return el && !el.disabled && el.getClientRects().length && el;
  }, `${label}不可用`);
  if (!reachable(node)) node.scrollIntoView({ block: "center", inline: "nearest" });
  return until(
    () => {
      const el = read();
      return reachable(el) && el;
    },
    `${label}被遮挡`,
    10_000,
  );
}

function button(label, scope = "") {
  return all(`${scope} button`).find(
    (el) => el.innerText.trim() === label && el.getClientRects().length && !el.disabled,
  );
}

// 使用 WebView 原生表单 setter，让受控输入经过 React 的 input/change 处理。
function fill(el, value) {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value").set.call(el, value);
  el.dispatchEvent(new Event(el.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
}

async function counts(ctx, pi, codex) {
  const observed = await ctx.probe();
  check(observed.pi === pi && observed.codex === codex, "实际模型请求数与本轮预期不符");
  return { pi: observed.pi, codex: observed.codex };
}

async function group(ctx, create) {
  const j = ctx.state.journey;
  const list = () => call(ctx, "listAccountGroups", { query: { ...page, includeArchived: true } });
  if (create) {
    check(!(await list()).length && !currentGroup(), "不是空的验收工作区");
    const models = await call(ctx, "listModels");
    const routing = await call(ctx, "getModelRouting");
    check(
      models.every(
        (row) =>
          !row.provider &&
          !row.modelName &&
          !row.baseUrl &&
          !row.hasSecret &&
          !row.secretReference &&
          !row.decryptFailed &&
          row.capability !== "default",
      ) &&
        routing.revision === 0 &&
        routing.choices === null,
      "存在已有模型设置，停止写入",
    );
    await counts(ctx, 0, 0);
    await stage(ctx, "creating");
    fill(await control(() => find("#new-group-name"), "账号组名称"), groupName);
    (await control(() => button("创建账号组"), "创建账号组")).click();
    await until(currentGroup, "创建首个账号组后未自动进入工作区");
  }
  const groups = await list();
  const first = groups[0];
  check(
    groups.length === 1 && first.name === groupName && first.status === "active" && !first.members.length,
    "账号组不属于本次空库验收",
  );
  const digest = await identity(first.id);
  if (create) j.group = digest;
  check(digest === j.group, "重启后账号组发生变化");
  // 侧车端口可能变化。让产品的账号选择器恢复唯一账号组，必要时通过页面进入。
  if (currentGroup() !== first.id) {
    await until(() => currentGroup() === first.id || button("进入此账号组"), "工作区未恢复");
    if (currentGroup() !== first.id) {
      (await control(() => button("进入此账号组"), "进入此账号组")).click();
    }
  }
  await until(() => currentGroup() === first.id, "账号组选择未生效");
  await ctx.record("journey-group", {
    phase: ctx.phase,
    created: create,
    sameGroup: true,
    witness: digest.slice(0, 12),
  });
}

// 仅保留时序、固定枚举和任务组合摘要。不消费响应体，不改请求、Promise 或取消信号。
function observeRequests(started) {
  const original = window.fetch,
    rows = [],
    pending = [];
  function observe(input, init) {
    const address = typeof input === "string" ? input : (input.url ?? input.href);
    const url = address && new URL(address, location.href);
    const path = url && url.origin === location.origin && url.pathname;
    const operation =
      path === "/api/chat"
        ? "chat"
        : path === "/api/v1/dispatch" && typeof init?.body === "string"
          ? init.body
              .slice(0, 100)
              .match(
                /^\{"id":"(settings\.modelRouting\.(?:get|put)|ai\.conversations\.create|ai\.tasks\.create|execution\.tasks\.command)"/,
              )?.[1]
          : null;
    const row = operation && { operation, startMs: ms(performance.now() - started) };
    const result = original.apply(this, arguments);
    if (row) {
      rows.push(row);
      row.post = init?.method === "POST";
      if (operation === "chat" || operation === "execution.tasks.command") {
        try {
          const body = JSON.parse(init.body);
          if (operation === "chat") {
            row.intent = !body.originalTask
              ? "send"
              : body.originalTask.intent === "observe"
                ? "observe"
                : "other";
          } else {
            const command = body.input?.body;
            row.resume = command?.command === "resume" && command.taskIds?.length === 1;
          }
        } catch {
          row.malformed = true;
        }
      }
      pending.push(
        result
          .then(async (res) => {
            row.status = res.status;
            row.headersMs = ms(performance.now() - started);
            row.direct =
              !res.redirected &&
              new URL(res.url).origin === location.origin &&
              new URL(res.url).pathname === path;
            if (operation === "chat") {
              row.stream = res.headers.get("content-type")?.split(";")[0] === "text/event-stream";
              const ids = ["x-ai-task-id", "x-execution-task-id", "x-conversation-id", "x-source-message-id"];
              const digest = await identity(currentGroup(), ...ids.map((key) => res.headers.get(key)));
              row.task = digest.slice(0, 16);
            }
          })
          .catch(() => {
            row.failed = true;
          }),
      );
    }
    return result;
  }
  window.fetch = observe;
  return async () => {
    if (window.fetch === observe) window.fetch = original;
    await Promise.all(pending);
    return rows;
  };
}

async function setupPi(ctx) {
  check(!(await call(ctx, "listConversations", { query: page })).length, "验收组已有对话");
  const saved = await call(ctx, "putModel", {
    params: { capability: "default" },
    body: {
      provider: "openai",
      modelName: model,
      apiFormat: "openai_chat",
      baseUrl: ctx.modelUrl,
      secret: crypto.randomUUID(),
    },
  });
  check(
    saved.hasSecret && saved.baseUrl === ctx.modelUrl && saved.modelName === model,
    "受控模型配置未完整保存",
  );
  const routing = await call(ctx, "putModelRouting", {
    body: {
      schemaVersion: 1,
      expectedRevision: 0,
      choices: { text: "self", vision: "self", image: "self", video: "self", audio: "local", embed: "self" },
    },
  });
  ctx.state.journey.revision = routing.revision;
}

async function verifyRoute(ctx, engine) {
  const j = ctx.state.journey;
  check((await identity(currentGroup())) === j.group, "离开了本次验收组");
  const route = await call(ctx, "getModelRouting");
  const source = engine === "pi" ? "self" : "codex";
  const capability = route.capabilities.find((c) => c.capability === "copilot.assist" && c.mode === "text");
  check(route.choices?.text === source && capability?.source === source, "文本来源回读不一致");
  if (engine === "pi") {
    check(route.revision === j.revision && capability.status === "ready", "Pi 模型路由未就绪");
    const row = (await call(ctx, "listModels")).find((row) => row.capability === "default");
    check(
      row?.baseUrl === ctx.modelUrl && row.modelName === model && row.hasSecret && !row.decryptFailed,
      "Pi 受控模型身份未恢复",
    );
  } else {
    check(route.revision > j.revision && capability.status === "ready", "Codex 来源未保存或未就绪");
  }
  await ctx.record("journey-routing", { phase: ctx.phase, engine, status: capability.status });
}

async function chooseCodex(ctx) {
  await verifyRoute(ctx, "pi");
  const select = await control(() => {
    const el = find("[data-model-family=text] select");
    return el?.value === "self" && el;
  }, "文本来源");
  fill(select, "codex");
  const scope = "[data-slot=model-capability-source]";
  const save = await control(() => button("保存模型来源", scope), "保存模型来源");
  const started = performance.now();
  const stop = observeRequests(started);
  let http, ended;
  try {
    save.click();
    await until(
      () => all(`${scope} [role=status]`).some((el) => el.innerText.includes("已保存")),
      "Codex 来源没有保存回执",
    );
  } finally {
    ended = performance.now();
    http = await stop();
  }
  const elapsedMs = ms(ended - started);
  const binding = find('[data-slot="douyin-binding-status"][data-account-required="true"]');
  await ctx.record("journey-source", {
    elapsedMs,
    http,
    bindingGuide: !!binding?.textContent.includes("还没绑定账号"),
  });
  await verifyRoute(ctx, "codex");
}

// 逐轮重新从正式接口读取业务任务、执行任务和会话。仅摘要留在隔离进程间状态中。
async function inspect(ctx, n, paused = false) {
  const j = ctx.state.journey;
  const tasks = (await call(ctx, "listAITasks", { query: { ...page, taskType: "copilot.assist" } })).filter(
    (t) => t.inputData?.kind === "chat.run",
  );
  check(tasks.length === n, "对话执行任务重复或丢失");
  const refs = await Promise.all(
    tasks.map(async (task) => {
      const { sourceMessageId, conversationId } = task.inputData;
      const digest = await identity(
        currentGroup(),
        task.id,
        task.executionTaskId,
        conversationId,
        sourceMessageId,
      );
      return { task, digest, conversationId, sourceMessageId };
    }),
  );
  check(
    new Set(refs.map((r) => r.conversationId)).size === n &&
      new Set(refs.map((r) => r.sourceMessageId)).size === n &&
      new Set(refs.map((r) => r.task.executionTaskId)).size === n &&
      j.turns.every((digest) => refs.some((r) => r.digest === digest)),
    "历史任务、对话或源消息身份发生变化",
  );
  const item = refs.find((r) => !j.turns.includes(r.digest));
  check(item && (n !== 1 || !j.pi || j.pi === item.digest), "重启或继续后未找到原任务");
  const { task, digest, conversationId, sourceMessageId } = item;
  const [execution, messages] = await Promise.all([
    call(ctx, "getExecutionTask", { params: { taskId: task.executionTaskId } }),
    call(ctx, "listMessages", { params: { conversationId } }),
  ]);
  check(
    execution.id === task.executionTaskId &&
      execution.ownerId === task.id &&
      execution.groupId === currentGroup(),
    "任务所属工作区不一致",
  );
  check(
    messages.length === (paused ? 1 : 2) &&
      messages[0].role === "user" &&
      messages[0].id === sourceMessageId &&
      messages[0].content === question(n) &&
      messages[0].modelMetadata?.chatTaskId === task.id,
    "原问题或任务回执不一致",
  );
  if (paused) {
    const due = Date.parse(execution.retryAt);
    check(
      task.runtimeStatus === "waiting_user" &&
        execution.runtimeStatus === "waiting_user" &&
        task.errorCode === pausedCode &&
        execution.errorCode === pausedCode &&
        Number.isFinite(due) &&
        Number.isInteger(execution.attempt),
      "三轮暂停未持久化",
    );
    if (j.pi) {
      check(j.attempt === execution.attempt && j.due === due, "重启改变了轮次或冷却期限");
    } else {
      j.pi = digest;
      j.due = due;
      j.attempt = execution.attempt;
    }
  } else {
    check(
      execution.status === "succeeded" &&
        messages[1].role === "assistant" &&
        messages[1].content.trim() === result,
      "持久化结果与本轮有效回复不符",
    );
    j.turns.push(digest);
  }
  return conversationId;
}

async function openAssistant() {
  if (!find(prompt) && new URLSearchParams(location.search).get("copilot") !== "open") {
    (await control(() => find('[aria-label="打开 AI 助手"]'), "打开助手")).click();
  }
  await until(() => find(prompt) && !find("[data-slot=route-loading]"), "助手未加载");
}

async function prepare(n) {
  if (n > 1) {
    (await control(() => find("[data-slot=ai-copilot-new]"), "新对话")).click();
  }
  await until(
    () => !find("[data-slot=copilot-message]") && !find(busy) && find(prompt + ":enabled")?.value === "",
    "新对话仍有上一轮内容",
  );
  fill(await control(() => find(prompt), "助手输入框"), question(n));
  return control(() => find(send), "发送");
}

async function pauseButton() {
  return control(() => {
    const notice = find(alert)?.innerText;
    return (
      all(user).length === 1 &&
      find(user).innerText.includes(question(1)) &&
      !find(reply) &&
      !find(busy) &&
      notice?.includes("连续 3 轮") &&
      notice.includes("已暂停自动重试") &&
      !/CHAT_MODEL_RETRY_PAUSED|local-rate-probe/.test(notice) &&
      button("继续原任务", alert)
    );
  }, "同一步三轮暂停后的继续按钮");
}

function visibleParagraph(n) {
  if (document.hidden || all(user).length !== 1 || !find(user).innerText.includes(question(n))) return false;
  const text = find(reply);
  if (text?.innerText.trim() !== result) return false;
  const r = text.getBoundingClientRect();
  const box = find("[data-slot=copilot-message-scroll]")?.getBoundingClientRect();
  return (
    box &&
    r.width > 0 &&
    r.height > 0 &&
    r.top >= box.top - 1 &&
    r.bottom <= box.bottom + 1 &&
    text.contains(document.elementFromPoint(r.left + 8, r.top + r.height / 2))
  );
}

async function measure(ctx, n, action) {
  check(!find(reply) && reachable(action), "发送前存在旧回复或控件不可见");
  let first = -1,
    frame = -1,
    frameId;
  const read = () => {
    if (first >= 0 || !visibleParagraph(n)) return;
    first = performance.now();
    frameId = requestAnimationFrame(() => {
      if (visibleParagraph(n)) frame = performance.now();
      else first = -1;
    });
  };
  const observer = new MutationObserver(read);
  observer.observe(find("[data-slot=ai-copilot-dialog]"), {
    subtree: true,
    childList: true,
    characterData: true,
  });
  const clickedAt = Date.now(),
    start = performance.now();
  const stop = observeRequests(start);
  let http, ended;
  try {
    action.click();
    await until(
      () => {
        read();
        return frame >= 0 && !find(busy) && !find(alert) && find(send) && visibleParagraph(n);
      },
      "未取得可见有效正文或会话未结束",
      120_000,
    );
  } finally {
    ended = performance.now();
    observer.disconnect();
    if (frameId !== undefined) cancelAnimationFrame(frameId);
    http = await stop();
  }
  const timing = { firstMs: ms(first - start), frameMs: ms(frame - start), doneMs: ms(ended - start) };
  await inspect(ctx, n);
  const requests = await counts(ctx, Math.min(n + 3, 7), Math.max(n - 4, 0));
  await ctx.record("journey-turn", {
    engine: n <= 4 ? "pi" : "codex",
    action: n === 1 ? "resume" : "send",
    round: n <= 4 ? n - 1 : n - 4,
    clickedAt,
    ...timing,
    http,
    requests,
    task: ctx.state.journey.turns[n - 1].slice(0, 16),
    visible: true,
    sameTask: true,
    messages: 2,
    trusted: false,
  });
}

// 继续原任务单独计时。两个引擎各测三次正常发送，每轮都新建对话。
async function freshTurns(ctx, engine, offset) {
  for (let round = 1; round <= 3; round++) {
    const n = offset + round;
    await counts(ctx, Math.min(n + 2, 7), Math.max(n - 5, 0));
    const submit = await prepare(n);
    await stage(ctx, engine + "-" + round);
    await measure(ctx, n, submit);
  }
}

async function firstProcess(ctx) {
  const j = ctx.state.journey;
  if (j.stage === "accounts") {
    if (location.pathname !== "/accounts") return go(ctx, "/accounts");
    await group(ctx, true);
    await setupPi(ctx);
    await verifyRoute(ctx, "pi");
    await stage(ctx, "layout");
  }
  check(j.stage === "layout", "第一进程不能重放已发出的操作");
  if (!(await ctx.layout(ctx))) return;
  await verifyRoute(ctx, "pi");
  await openAssistant();
  await counts(ctx, 0, 0);
  const submit = await prepare(1);
  await stage(ctx, "pi-send");
  check(reachable(submit), "Pi 发送按钮被遮挡");
  const start = performance.now();
  const stop = observeRequests(start);
  let http, ended;
  try {
    submit.click();
    await pauseButton();
  } finally {
    ended = performance.now();
    http = await stop();
  }
  const pauseMs = ms(ended - start);
  await inspect(ctx, 1, true);
  const requests = await counts(ctx, 3, 0);
  await ctx.record("journey-paused", {
    requests,
    attempt: j.attempt,
    waitingUser: true,
    messages: 1,
    sameTask: true,
    pauseMs,
    http,
    task: j.pi.slice(0, 16),
  });
  await stage(ctx, "paused");
  return ctx.stop("paused");
}

async function secondProcess(ctx) {
  const j = ctx.state.journey;
  if (j.stage === "paused") {
    if (location.pathname !== "/accounts") return go(ctx, "/accounts");
    await group(ctx, false);
    await verifyRoute(ctx, "pi");
    await inspect(ctx, 1, true);
    await counts(ctx, 3, 0);
    await stage(ctx, "history");
    return go(ctx, assistant);
  }
  if (j.stage === "history") {
    await openAssistant();
    const conversation = await inspect(ctx, 1, true);
    (await control(() => find("[data-slot=ai-copilot-history]"), "历史记录")).click();
    const row = await control(
      () => all("[data-slot=copilot-history-item]").find((el) => el.dataset.conversationId === conversation),
      "重启前的历史会话",
    );
    row.click();
    await pauseButton();
    // 即使应用启动得很快，也跨过第三轮 Retry-After 再观察，排除后台偷偷续跑。
    check(j.due <= Date.now() + 60_000, "受控上游冷却时间异常");
    await wait(Math.max(1000, j.due + 1000 - Date.now()));
    await inspect(ctx, 1, true);
    const requests = await counts(ctx, 3, 0);
    await ctx.record("journey-restored", {
      requests,
      attempt: j.attempt,
      waitingUser: true,
      messages: 1,
      sameTask: true,
      pastDueMs: Date.now() - j.due,
      task: j.pi.slice(0, 16),
    });
    const resume = await pauseButton();
    await stage(ctx, "resume");
    await measure(ctx, 1, resume);
    await freshTurns(ctx, "pi", 1);
    await stage(ctx, "settings");
    return go(ctx, settings);
  }
  if (j.stage === "settings") {
    await stage(ctx, "choosing");
    await chooseCodex(ctx);
    await ctx.layout(ctx, "settings");
    await counts(ctx, 7, 0);
    await stage(ctx, "codex");
    return go(ctx, assistant);
  }
  check(j.stage === "codex" && j.turns.length === 4, "第二进程不能重放已发出的操作");
  await verifyRoute(ctx, "codex");
  await openAssistant();
  await freshTurns(ctx, "codex", 4);
  const requests = await counts(ctx, 7, 3);
  await ctx.record("journey-done", { requests, distinctTurns: j.turns.length, resumed: true });
  await stage(ctx, "complete");
  return ctx.stop("complete");
}

export async function journey(ctx) {
  check(
    /^http:\/\/127\.0\.0\.1:\d+$/.test(location.origin) &&
      /^http:\/\/127\.0\.0\.1:\d+\/v1$/.test(ctx.modelUrl) &&
      new URL(ctx.modelUrl).origin !== location.origin,
    "仅允许独立的本机验收服务",
  );
  check(ctx.phase === 1 || ctx.phase === 2, "未知验收进程");
  if (!ctx.state.journey && ctx.phase === 1) ctx.state.journey = { stage: "accounts", turns: [] };
  const j = ctx.state.journey;
  check(j && Array.isArray(j.turns), "缺少前一进程的验收回执");
  // 新端口上，产品会先回读默认账号组并刷新首页。等首页真正放行再跳转，
  // 避免自测导航与工作区初始化竞争。保留 go 的重复导航保护。
  if (location.pathname === "/") {
    await until(
      () =>
        find('[data-slot="account-switcher"][data-state="ready"]') &&
        find('[data-page="dashboard"]')?.getClientRects().length,
      "桌面首页未完成工作区初始化",
    );
    await ctx.record("journey-home", { phase: ctx.phase, dashboard: true, group: !!currentGroup() });
  }
  if (j.destination && location.pathname === new URL(j.destination, location.origin).pathname) {
    delete j.destination;
  }
  return ctx.phase === 1 ? firstProcess(ctx) : secondProcess(ctx);
}
