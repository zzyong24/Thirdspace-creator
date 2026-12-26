/** 正式聊天页面、调度和持久回执。仅 Pi 上游用本机 HTTP 固定响应。 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { setTimeout as wait } from "node:timers/promises";

const query = { page: 1, pageSize: 100 };
const model = "local-retry-fixture";
const pauseCode = "CHAT_MODEL_RETRY_PAUSED";

function answer(res, text) {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
  const chunk = (delta, finish_reason, usage) => res.write("data: " + JSON.stringify({
    id: "chatcmpl-local", object: "chat.completion.chunk", created: 1, model,
    choices: [{ index: 0, delta, finish_reason }], usage,
  }) + "\n\n");
  chunk({ role: "assistant", content: text }, null);
  chunk({}, "stop", { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 });
  res.end("data: [DONE]\n\n");
}

/** 仅允许本次向导的全新隔离数据。随机标记只用于识别此次回环请求。 */
export async function startProbe({ origin, group, mixed = false }) {
  assert.equal(typeof mixed, "boolean");
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(new URL(origin).origin, origin);
  assert(group);
  async function call(id, input = {}) {
    const response = await fetch(origin + "/api/v1/dispatch", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(60_000),
      headers: {
        "content-type": "application/json",
        ...(id.startsWith("settings.") || id === "accountGroups.list" ? {} : { "x-group-id": group }),
      },
      body: JSON.stringify({ id, input }),
    });
    const result = await response.json();
    if (!response.ok || result.error) throw Error(id + " " + response.status + " " + (result.error?.code ?? ""));
    return result.data;
  }
  const groups = await call("accountGroups.list", { query });
  assert(groups.length === 1 && groups[0].id === group && groups[0].name === "流程验收甲组", "不是隔离验收组");
  assert.equal((await call("ai.conversations.list", { query })).length, 0, "需要新会话库");
  // 空数据库也会由 buildAiModelConfigs 自动写入各用途的空配置。
  assert((await call("settings.models.list")).every(row =>
    row.id === `ai-model-${row.userId}-${row.capability}` && row.capability !== "default" &&
    !row.provider && !row.modelName && !row.hasSecret && !row.secretReference && !row.baseUrl &&
    !row.decryptFailed), "不能覆盖已有模型");
  const original = await call("settings.modelRouting.get");
  assert(original.revision === 0 && original.choices === null, "不能覆盖已有模型来源");

  const marker = randomUUID();
  const results = [];
  let turn, failed = false, count = 0;
  const server = createServer(async (req, res) => {
    const current = turn;
    if (req.method !== "POST" || req.url !== "/v1/chat/completions" ||
        req.headers.authorization !== "Bearer " + marker) {
      req.resume();
      return res.writeHead(403).end();
    }
    try {
      assert(current && !failed);
      const n = current.times.push(Date.now());
      assert(n <= 3 || (n === 4 && current.released), "额外模型请求");
      let body = "";
      req.setEncoding("utf8");
      for await (const part of req) {
        body += part;
        assert(body.length <= 2_000_000);
      }
      const data = JSON.parse(body);
      assert(data.model === model && data.stream === true);
      assert(data.messages.some(m => m.role === "user" && JSON.stringify(m.content).includes(current.question)));
      if (n === 4) {
        if (mixed) current.failures.push("answer");
        return answer(res, current.reply);
      }
      // 一组在冷却期间点继续，另两组跨过冷却后再点。前两轮要能看见等待。
      const delay = n === 1 ? 3 : n === 3 && current.early ? 15 : 1;
      if (mixed) {
        if (n === 2) {
          current.failures.push("reset");
          return res.destroy();
        }
        if (n === 3) {
          current.failures.push("503");
          res.writeHead(503, { "content-type": "application/json", "retry-after": String(delay) });
          return res.end(JSON.stringify({ error: { type: "server_error", message: "local-503-probe" } }));
        }
        current.failures.push("429");
      }
      res.writeHead(429, { "content-type": "application/json", "retry-after": String(delay) });
      res.end(JSON.stringify({ error: { type: "rate_limit_error", code: "rate_limit_exceeded", message: "local-rate-probe" } }));
    } catch {
      failed = true;
      if (!res.headersSent) res.writeHead(400);
      res.end();
    }
  });
  async function close() {
    if (!server.listening) return;
    const stopped = once(server, "close");
    server.close();
    server.closeAllConnections();
    await stopped;
  }
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const baseUrl = "http://127.0.0.1:" + server.address().port + "/v1";
    const saved = await call("settings.models.put", {
      params: { capability: "default" },
      body: { provider: "openai", modelName: model, apiFormat: "openai_chat", baseUrl, secret: marker },
    });
    assert(saved.hasSecret && saved.baseUrl === baseUrl && saved.modelName === model);
    const routing = await call("settings.modelRouting.put", { body: {
      schemaVersion: 1, expectedRevision: 0,
      choices: { text: "self", vision: "self", image: "self", video: "self", audio: "local", embed: "self" },
    } });
    assert(routing.capabilities.some(c => c.capability === "copilot.assist" &&
      c.mode === "text" && c.source === "self" && c.status === "ready"), "回环文本模型未就绪");
  } catch (error) {
    await close();
    throw error;
  }

  // 每次从公开读接口重新取出执行、业务任务和真实历史。只保留本轮核对身份，不写入验收工件。
  async function inspect(done = false) {
    const rows = await call("ai.tasks.list", { query: { ...query, taskType: "copilot.assist" } });
    const tasks = rows.filter(row => row.inputData?.kind === "chat.run");
    assert.equal(tasks.length, count, "生成了额外任务或丢失原任务");
    const task = turn.id ? tasks.find(row => row.executionTaskId === turn.id)
      : tasks.find(row => row.runtimeStatus === "waiting_user");
    assert(task?.executionTaskId && task.inputData.conversationId && task.inputData.sourceMessageId);
    const { conversationId, sourceMessageId } = task.inputData;
    const messages = await call("ai.conversations.messages.list", { params: { conversationId } });
    const state = await call("execution.tasks.get", { params: { taskId: task.executionTaskId } });
    assert(state.id === task.executionTaskId && state.ownerId === task.id && state.groupId === group);
    assert.equal(messages.length, done ? 2 : 1, "原会话消息数量不符");
    assert(messages[0].id === sourceMessageId && messages[0].role === "user" &&
      messages[0].content === turn.question && messages[0].modelMetadata.chatTaskId === task.id);
    if (!turn.id) {
      turn.id = state.id;
      turn.source = sourceMessageId;
      turn.conversation = conversationId;
      turn.attempt = state.attempt;
      turn.due = Date.parse(state.retryAt);
    }
    assert(turn.id === state.id && turn.source === sourceMessageId && turn.conversation === conversationId);
    if (!done) {
      assert(task.errorCode === pauseCode && state.errorCode === pauseCode && state.runtimeStatus === "waiting_user");
      assert(state.attempt === turn.attempt && Date.parse(state.retryAt) === turn.due);
      assert(turn.due >= turn.times[2] + (turn.early ? 15000 : 1000), "未保留服务端冷却");
    } else {
      assert.equal(state.status, "succeeded");
      assert(messages[1].role === "assistant" && messages[1].content.trim() === turn.reply);
      assert(turn.times[3] >= turn.due, "未过冷却即发出请求");
    }
    assert(!failed, "本机收到了意外请求");
    assert.equal(turn.times.length, done ? 4 : 3, "实际 Pi 请求次数不符");
    assert(turn.times[1] - turn.times[0] >= 3000 && turn.times[2] - turn.times[1] >= 1000);
    turn.checkedAt = Date.now();
  }
  return {
    begin(early) {
      assert(!failed && (!turn || turn.times.length === 4));
      count++;
      const each = 7 + count;
      turn = {
        question: "把 " + each * 6 + " 条笔记平均分给 6 组，每组分到几条？",
        reply: "每组分到 " + each + " 条笔记。",
        times: [], released: false, early, ...(mixed ? { failures: [] } : {}),
      };
      return turn;
    },
    inspect, close, results,
  };
}

export async function verify({ p, origin, size, until, go, click, capture, settle, probe }) {
  const turn = await probe.begin(size.width === 3440);
  const prompt = "[data-slot=prompt-input]";
  const submit = "[data-slot=submit-button]";
  const resume = "[data-slot=copilot-error] button:first-of-type";
  const user = '[data-role="user"][data-slot="copilot-message"]';
  const reply = '[data-role="assistant"] [data-slot="copilot-markdown"] p';
  const read = selector => p.evaluate(s => document.querySelector(s)?.innerText.trim(), selector);
  let resumeStart = Infinity;
  const events = async () => {
    const actions = [];
    for (const e of await p.events()) {
      const req = e.params?.request;
      if (e.method !== "Network.requestWillBeSent" || req?.method !== "POST") continue;
      if (req.url === origin + "/api/chat") {
        const { originalTask } = JSON.parse(req.postData);
        if (!originalTask) actions.push("send");
        else {
          assert(originalTask.intent === "observe" && originalTask.executionTaskId === turn.id &&
            originalTask.conversationId === turn.conversation && originalTask.sourceMessageId === turn.source);
          actions.push("observe");
        }
      } else if (req.url === origin + "/api/v1/dispatch" && req.postData) {
        const { id, input } = JSON.parse(req.postData);
        if (id !== "execution.tasks.command") continue;
        assert(input.body.command === "resume" && input.body.taskIds.length === 1 && input.body.taskIds[0] === turn.id);
        // 浏览器与服务可能在两台机器。各自只使用自己的时钟。
        assert(Math.floor(e.params.wallTime * 1000) >= resumeStart, "点击继续前已发出控制命令");
        assert(turn.times[3] >= turn.allowedAt, "模型请求早于本轮放行");
        if (!probe.paired) assert(Math.floor(e.params.wallTime * 1000) <= turn.times[3]);
        actions.push("resume");
      }
    }
    return actions;
  };
  async function paused(check) {
    await until(({ user, question, resume }) => {
      const buttons = document.querySelectorAll(resume);
      const alert = document.querySelector("[data-slot=copilot-error]");
      return document.querySelectorAll(user).length === 1 && document.querySelector(user).innerText.includes(question) &&
        alert?.innerText.includes("连续 3 轮") && alert.innerText.includes("已暂停自动重试") &&
        !document.querySelector("[data-slot=route-loading],[data-slot=prompt-stop],[data-slot=copilot-error-auto-recovery]") &&
        buttons.length === 1 && buttons[0].innerText.trim() === "继续原任务" &&
        !buttons[0].disabled && buttons[0].offsetWidth > 0;
    }, { user, question: turn.question, resume }, 60_000);
    if (check === "reload" && !turn.early) {
      // 等到后台本可再发一次的时刻之后，排除刷新偷偷续跑。
      await wait(Math.max(500, turn.due + 1000 - turn.checkedAt));
    }
    await probe.inspect();
    assert(!(await read(reply)), "暂停阶段不应已收到回答");
    const notice = await read("[data-slot=copilot-error]");
    assert(notice.includes("已暂停自动重试") && !/local-rate-probe|CHAT_MODEL_RETRY_PAUSED/.test(notice));
    await capture(check, check === "hold" ? "同一步第三轮失败后暂停" : "刷新仍保留暂停和原问题",
      [await read(user), notice]);
  }
  await p.cdp("Network.enable", { maxPostDataSize: 65_536 });
  await go("/intelligence?copilot=open");
  await until(s => document.querySelector(s + ":enabled"), prompt);
  if (probe.results.length) {
    await until(s => document.querySelector(s), reply);
    await click("[data-slot=ai-copilot-new]");
    await until(() => !document.querySelector("[data-slot=copilot-message]"));
  }
  await p.events();
  await p.snapshot({ scope: "full_page" });
  await p.fill(prompt, turn.question);
  await until(s => document.querySelector(s + ":enabled"), submit);
  await click(submit);
  const waiting = text =>
    document.querySelector("[data-slot=copilot-thinking]")?.innerText.includes(text) &&
    document.querySelector("[data-slot=prompt-stop]:enabled");
  await until(waiting, "正在等待重试");
  const retryNotice = await read("[data-slot=copilot-thinking]");
  await paused("hold");
  const hold = turn.times.length, sent = await events();
  assert.deepEqual(sent, ["send"]);
  await p.reload({ timeout: 90_000 });
  assert.equal(new URL(await p.url()).origin, origin);
  if (!new URL(await p.url()).searchParams.has("copilot")) {
    await until(() => document.querySelector('[aria-label="打开 AI 助手"]'));
    await click('[aria-label="打开 AI 助手"]');
  }
  await paused("reload");
  const reload = turn.times.length;
  assert.deepEqual(await events(), [], "刷新不应发起聊天请求或控制命令");
  const remainingMs = turn.due - turn.checkedAt;
  assert.equal(remainingMs > 0, turn.early, "手动继续需覆盖冷却内和冷却后");
  resumeStart = Date.now();
  if (!probe.paired) {
    turn.allowedAt = Date.now();
    turn.released = true;
  }
  await click(resume);
  let queuedNotice;
  if (turn.early) {
    await until(waiting, "任务已排队");
    queuedNotice = await read("[data-slot=copilot-thinking]");
    assert.equal(turn.times.length, 3, "继续操作不能跳过等待时间");
  }
  await until(({ reply, text }) =>
    document.querySelector(reply)?.innerText.trim() === text &&
    !document.querySelector("[data-slot=copilot-error],[data-slot=prompt-stop]"), { reply, text: turn.reply }, 60_000);
  await settle();
  await probe.inspect(true);
  const resumed = await events();
  assert.deepEqual(resumed, ["resume", "observe"]);
  await capture("resume", "手动继续后原对话收到有效回答", [await read(user), await read(reply)]);
  probe.results.push({
    viewport: size,
    requests: { hold, reload, resume: turn.times.length },
    ...(turn.failures ? { responses: turn.failures } : {}),
    intervalsMs: turn.times.slice(1).map((at, i) => at - turn.times[i]),
    pauseCooldownMs: turn.due - turn.times[2],
    remainingMs, retryNotice, queuedNotice,
    actions: sent.concat(resumed),
  });
  await p.keyboard.press("Escape");
  await until(() => !document.querySelector("[data-slot=overlay-panel]"));
}
