/** 独立正式页面补测。仅上游模型使用固定响应，走真实设置、提交、持久任务和刷新回读。 */
import { runJourney } from "./app-harness.mjs";
import { createServer } from "node:http";
import { once } from "node:events";
import { join } from "node:path";
import { writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
import { respond } from "./loopback.mts";

async function exercise(
  name,
  origin,
  { expected, turns, fault, interrupt, positioning, authFault, probeFrames, verifyTask, probeInput },
  destination,
) {
  const { writeFile } = await import("node:fs/promises");
  const existing = (await listTaskSpaces()).find((s) => s.name === name);
  const task = existing
    ? await useTaskSpace(name)
    : await createTaskSpace(name);
  const p = task.page("p1");
  const until = (fn, v) => p.waitForFunction(fn, v, { timeout: 45_000 });
  const go = (path) => p.goto(origin + path, { timeout: 90_000 });
  await p.cdp("Emulation.setDeviceMetricsOverride", {
    width: 3440,
    height: 1370,
    deviceScaleFactor: 1,
    mobile: false,
  });
  let stage = "新建账号组";
  try {
    await go("/accounts");
    // 临时开发服务刚启动时偶发路由未就绪。仅第一个只读 GET 收到明确 404 时复核一次。
    // 每个状态都入收据。注册、发送、模型与刷新验证不重试。
    const responseStatus = () =>
      p.evaluate(
        () => performance.getEntriesByType("navigation")[0].responseStatus,
      );
    const setupResponses = [await responseStatus()];
    if (setupResponses[0] === 404) {
      await p.reload({ timeout: 90_000 });
      setupResponses.push(await responseStatus());
    }
    if (setupResponses.at(-1) !== 200)
      throw Error("账号页 HTTP " + setupResponses.join(","));
    await until(() => document.querySelector("#new-group-name:enabled"));
    await p.fill("#new-group-name", "首段回读验证");
    await until(() =>
      document.querySelector("#new-group-name + button:enabled"),
    );
    await p.click("#new-group-name + button");
    await until(() =>
      document
        .querySelector('[data-slot="sidebar-workspace"]')
        ?.textContent.includes("首段回读验证"),
    );
    const group = await p.evaluate(() =>
      localStorage.getItem("creatoros:current-group"),
    );
    if (!group) throw Error("缺少账号组");
    stage = "文本来源";
    await go("/settings?highlight=text-model");
    const sel = '[data-model-family="text"] select';
    await until((sel) => document.querySelector(sel + ":enabled"), sel);
    if (
      await p.evaluate((s) => document.querySelector(s).value !== "codex", sel)
    ) {
      await p.selectOption(sel, "codex");
      const label = "保存模型来源";
      await until(
        (label) =>
          [
            ...document.querySelectorAll(
              "[data-slot=model-capability-source] button:enabled",
            ),
          ].some((el) => el.innerText === label),
        label,
      );
      await p.evaluate((label) => {
        const el = [
          ...document.querySelectorAll(
            "[data-slot=model-capability-source] button:enabled",
          ),
        ].find((el) => el.innerText === label);
        el.focus();
        if (document.activeElement !== el) throw Error("未选中保存按钮");
      }, label);
      await p.keyboard.press("Enter");
      await until(() =>
        [
          ...document.querySelectorAll(
            "[data-slot=model-capability-source] [role=status]",
          ),
        ].some((el) => el.innerText.includes("已保存")),
      );
    }
    stage = "模型配置回读";
    await p.reload({ timeout: 90_000 });
    await until(
      (s) => document.querySelector(s + ":enabled")?.value === "codex",
      sel,
    );
    stage = "主界面打开助手";
    if (positioning) {
      await go("/positioning?copilot=open&surface=positioning");
    } else {
      await go("/intelligence");
      await until(() => document.querySelector('[aria-label="打开 AI 助手"]'));
      await p.click('[aria-label="打开 AI 助手"]');
    }
    const startFromScratch = async () => {
      const starter =
        '[data-slot="positioning-conversation-start"] [data-mode="scratch"]';
      await until((s) => document.querySelector(s + ":enabled"), starter);
      await p.click(starter);
      const prompt = "我想完全从零开始定位，先聊我的经历和优势。";
      await until(
        (text) =>
          document.querySelector("[data-slot=prompt-input]")?.value === text,
        prompt,
      );
      return prompt;
    };
    await until(() =>
      document.querySelector("[data-slot=prompt-input]:enabled"),
    );
    if (interrupt) {
      // 只在隔离目录中传递测试时点。应用并不知道测试信号，使用真实 POST、断连和恢复。
      const { existsSync } = await import("node:fs");
      const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const reload = async () => {
        await p.reload({ timeout: 90000 });
        if (
          !(await p.evaluate(() => location.search.includes("copilot=open")))
        ) {
          await until(() =>
            document.querySelector('[aria-label="打开 AI 助手"]'),
          );
          await p.click('[aria-label="打开 AI 助手"]');
        }
        await until(() => document.querySelector("[data-slot=prompt-input]"));
      };
      const check = () =>
        p.evaluate(
          ({ group, expected }) => ({
            group: localStorage.getItem("creatoros:current-group") === group,
            prompts: document.querySelectorAll(
              "[data-role=user][data-slot=copilot-message]",
            ).length,
            replies: document.querySelectorAll(
              "[data-role=assistant] [data-slot=copilot-markdown]",
            ).length,
            correct:
              document
                .querySelector(
                  "[data-role=assistant] [data-slot=copilot-markdown] p",
                )
                ?.innerText.trim() === expected,
            stop: !!document.querySelector("[data-slot=prompt-stop]"),
            retry: !!document.querySelector("[data-slot=copilot-error-retry]"),
            posts: performance
              .getEntriesByType("resource")
              .filter((r) => r.name.endsWith("/api/chat")).length,
          }),
          { group, expected },
        );
      stage = "发送后等待上游入场";
      await p.fill(
        "[data-slot=prompt-input]",
        "把 48 条素材平均分给 6 组，每组分到几条？",
      );
      await until(() =>
        document.querySelector("[data-slot=submit-button]:enabled"),
      );
      await p.evaluate(() =>
        document.addEventListener(
          "click",
          (e) => {
            window.trustedSend =
              e.isTrusted && !!e.target.closest("[data-slot=submit-button]");
          },
          { capture: true, once: true },
        ),
      );
      await p.click("[data-slot=submit-button]");
      const untilTime = Date.now() + 45000;
      while (!existsSync(destination + ".pending")) {
        if (Date.now() > untilTime) throw Error("未收到上游请求");
        await pause(50);
      }
      await until(() =>
        document.querySelector(
          '[data-slot=prompt-stop][aria-label="停止生成"]:enabled',
        ),
      );
      const start = await check(),
        trusted = await p.evaluate(() => window.trustedSend);
      stage = "原回合尚未回复时" + interrupt;
      if (interrupt !== "stop") await reload();
      if (interrupt !== "reload") {
        // 重载后必须真正拿到原任务响应头。只有停止等待按钮时不能宣称已取消任务。
        await until(() =>
          document.querySelector(
            '[data-slot=prompt-stop][aria-label="停止生成"]:enabled',
          ),
        );
        await p.evaluate(() =>
          document.addEventListener(
            "click",
            (e) => {
              window.trustedStop =
                e.isTrusted && !!e.target.closest("[data-slot=prompt-stop]");
            },
            { capture: true, once: true },
          ),
        );
        await p.click("[data-slot=prompt-stop]");
        if (!(await p.evaluate(() => window.trustedStop)))
          throw Error("取消点击没有送达");
        await until(() => !document.querySelector("[data-slot=prompt-stop]"));
      }
      await pause(1200);
      const held = await check();
      await writeFile(destination + ".release", "1");
      stage = "等待原回合结束";
      // 与 8 秒任务刷新周期错开，再给一个可回读的时间窗口，保留慢次和未恢复状态。
      await pause(interrupt === "reload" ? 12500 : 4000);
      const ended = await check();
      stage = "再次打开核对消息";
      await reload();
      await pause(4000);
      const reopened = await check();
      await writeFile(
        destination,
        JSON.stringify({
          setupResponses,
          interrupt,
          trusted,
          start,
          held,
          ended,
          reopened,
        }),
      );
      return;
    }
    if (fault || authFault) {
      stage = authFault ? "定位开场收到 " + authFault : "连续工具参数错误";
      if (authFault) await startFromScratch();
      else
        await p.fill("[data-slot=prompt-input]", "请阅读这次会话可用的方法。");
      await until(() =>
        document.querySelector("[data-slot=submit-button]:enabled"),
      );
      await p.evaluate(() => {
        document.addEventListener(
          "click",
          (e) => {
            window.faultTrusted =
              e.isTrusted && !!e.target.closest("[data-slot=submit-button]");
          },
          { capture: true, once: true },
        );
      });
      await p.click("[data-slot=submit-button]");
      await until(
        () =>
          document.querySelector("[data-slot=copilot-error]") ||
          document.querySelector("[data-slot=copilot-markdown] p"),
      );
      const read = () =>
        p.evaluate(
          (authFault) => ({
            posts: performance
              .getEntriesByType("resource")
              .filter((e) => e.name.endsWith("/api/chat")).length,
            prompts: document.querySelectorAll(
              "[data-role=user][data-slot=copilot-message]",
            ).length,
            retry: !!document.querySelector("[data-slot=copilot-error-retry]"),
            ...(authFault
              ? {
                  settings:
                    document
                      .querySelector(
                        "[data-slot=copilot-error-engine-settings-link]",
                      )
                      ?.getAttribute("href") ===
                    "/settings?highlight=assistant-engine",
                  automatic: !!document.querySelector(
                    "[data-slot=copilot-error-auto-recovery]",
                  ),
                  hasAnswer: !!document.querySelector(
                    "[data-role=assistant] [data-slot=copilot-markdown] p",
                  ),
                }
              : {}),
            hasNotice:
              document
                .querySelector("[data-slot=copilot-conversation]")
                ?.innerText.includes("已停止自动调用") ?? false,
            tasksLink: !!document.querySelector(
              '[data-slot=copilot-conversation] a[href="/automations"]',
            ),
            text: document
              .querySelector("[data-slot=copilot-error]")
              ?.innerText?.slice(0, 250),
            task: document.querySelector(
              "button[data-slot=copilot-error-task-center-link]:enabled",
            )?.textContent.trim() === "核对原任务",
            stopped: !document.querySelector("[data-slot=prompt-stop]"),
          }),
          authFault,
        );
      const trusted = await p.evaluate(() => window.faultTrusted);
      // 新版点击实验还要证明读取了原任务。只保留计数，不写出路径中的身份和请求正文。
      const readAndInspect = async () => {
        const state = await read();
        if (!verifyTask || !state.task) return state;
        const previous = await p.evaluate(() => location.href);
        await p.cdp("Network.enable", { maxPostDataSize: 4096 });
        await p.events();
        await p.click("button[data-slot=copilot-error-task-center-link]");
        await until(() => {
          const text = document.querySelector("[data-slot=copilot-error]")?.innerText ?? "";
          return /已核对原任务|原任务状态/.test(text) && !text.includes("正在核对原任务");
        });
        const inspection = {
          reads:0, commands:0, chats:0,
          samePage: (await p.evaluate(() => location.href)) === previous,
          verified: await p.evaluate(() => {
            const text = document.querySelector("[data-slot=copilot-error]")?.innerText ?? "";
            return /已核对原任务|原任务状态/.test(text) && !/无法确认|无法核对/.test(text);
          }),
        };
        for (const event of await p.events()) {
          const request = event.params?.request;
          if (event.method !== "Network.requestWillBeSent" || request?.method !== "POST") continue;
          if (request.url === origin + "/api/chat") inspection.chats++;
          if (request.url !== origin + "/api/v1/dispatch" || !request.postData) continue;
          const { id } = JSON.parse(request.postData);
          if (id === "ai.tasks.get") inspection.reads++;
          if (id === "execution.tasks.command") inspection.commands++;
        }
        return {...state, inspection};
      };
      // 超过首次自动恢复的 1s 与下一次 2s 间距。
      await new Promise((resolve) => setTimeout(resolve, 4000));
      const stopped = await readAndInspect();
      stage = "故障刷新回读";
      await p.reload({ timeout: 90000 });
      if (!(await p.evaluate(() => location.search.includes("copilot=open")))) {
        await until(() =>
          document.querySelector('[aria-label="打开 AI 助手"]'),
        );
        await p.click('[aria-label="打开 AI 助手"]');
      }
      await until(() => document.querySelector("[data-slot=prompt-input]"));
      await new Promise((resolve) => setTimeout(resolve, 4000));
      await writeFile(
        destination,
        JSON.stringify({
          setupResponses,
          trusted,
          stopped,
          reloaded: await readAndInspect(),
        }),
      );
      return;
    }
    const timings = [];
    // 定位每轮使用相同预填文字，额外核对新会话身份和读回身份，不把账号或会话 ID 记入收据。
    const seen = new Set();
    const readPositioning = () =>
      p.evaluate((id) => {
        const key = "copilot:conv:group:" + id + ":surface:positioning";
        return localStorage.getItem(key);
      }, group);
    const pageMetrics = async () => {
      const { metrics } = await p.cdp("Performance.getMetrics");
      const ms = (key) => 1000 * metrics.find((x) => x.name === key).value;
      return {
        pageTaskMs: ms("TaskDuration"),
        ...(positioning || probeFrames
          ? {
              pageScriptMs: ms("ScriptDuration"),
              pageLayoutMs: ms("LayoutDuration"),
              pageStyleMs: ms("RecalcStyleDuration"),
            }
          : {}),
      };
    };
    for (let i = 0; i < turns; i++) {
      if (i) {
        stage = "新建对话";
        await until(() =>
          document.querySelector("[data-slot=ai-copilot-new]:enabled"),
        );
        await p.click("[data-slot=ai-copilot-new]");
        await until(
          () =>
            !document.querySelector("[data-slot=copilot-message]") &&
            document.querySelector("[data-slot=prompt-input]:enabled"),
        );
        await new Promise((resolve) => setTimeout(resolve, (i * 370) % 2000));
      }
      const question = positioning
        ? await startFromScratch()
        : "第" + (i + 1) + "轮。把 48 条素材平均分给 6 组，每组分到几条？";
      stage = "点击发送";
      if (!positioning) await p.fill("[data-slot=prompt-input]", question);
      await until(() =>
        document.querySelector("[data-slot=submit-button]:enabled"),
      );
      await p.evaluate(
        ({ expected, observeLongTasks, probeFrames, probeInput }) => {
          const state = (window.testTimes = {});
          if (probeInput) {
            // 单独记录跨过点击时点的长任务，保留原先只统计点击后启动的任务这一口径。
            state.input = { visible: true, overlapMs: 0, handlerMs: null };
            state.visibility = () => { state.input.visible &&= !document.hidden; };
            document.addEventListener("visibilitychange", state.visibility);
            if (PerformanceObserver.supportedEntryTypes.includes("event")) {
              state.events = (entries) => {
                for (const event of entries) {
                  if (event.name === "click" && Math.abs(event.startTime - state.eventStart) < 1)
                    state.input.handlerMs = +(event.processingEnd - event.processingStart).toFixed(2);
                }
              };
              state.eventObserver = new PerformanceObserver((list) => state.events(list.getEntries()));
              state.eventObserver.observe({ type: "event", durationThreshold: 16 });
            }
          }
          if (observeLongTasks) {
            state.longTasks = [];
            state.record = (entries) => {
              for (const task of entries) {
                if (task.startTime >= state.sent)
                  state.longTasks.push(task.duration);
                else if (state.input && task.startTime + task.duration > state.sent)
                  state.input.overlapMs = Math.max(state.input.overlapMs, task.duration);
              }
            };
            state.observer = new PerformanceObserver((list) =>
              state.record(list.getEntries()),
            );
            state.observer.observe({ type: "longtask" });
          }
          document.addEventListener(
            "click",
            (e) => {
              if (!e.target.closest("[data-slot=submit-button]")) return;
              state.wall = Date.now();
              state.sent = performance.now();
              state.trusted = e.isTrusted;
              if (probeInput) {
                state.eventStart = e.timeStamp;
                state.visibility();
              }
              if (probeFrames) {
                // 独立诊断组持续观察帧间隔。主实验不运行该采样循环。
                state.gaps = [];
                let previous = state.sent;
                const tick = () => {
                  const now = performance.now();
                  state.gaps.push(now - previous);
                  previous = now;
                  if (!state.first) requestAnimationFrame(tick);
                };
                requestAnimationFrame(tick);
              }
              function check() {
                const t = document.querySelector(
                  "[data-role=assistant] [data-slot=copilot-markdown] p",
                );
                if (!t || t.innerText.trim() !== expected) return;
                const r = t.getBoundingClientRect(),
                  s = document
                    .querySelector("[data-slot=copilot-message-scroll]")
                    .getBoundingClientRect();
                if (
                  r.top < s.top - 1 ||
                  r.bottom > s.bottom + 1 ||
                  !t.contains(
                    document.elementFromPoint(r.left + 8, r.top + r.height / 2),
                  )
                )
                  return;
                if (!state.first) {
                  state.first = performance.now() - state.sent;
                  observer.disconnect();
                  requestAnimationFrame(() => {
                    state.frame = performance.now() - state.sent;
                  });
                }
              }
              const observer = new MutationObserver(check);
              observer.observe(document.body, {
                subtree: true,
                childList: true,
                characterData: true,
                attributes: true,
              });
            },
            { capture: true, once: true },
          );
        },
        { expected, observeLongTasks: positioning || probeFrames, probeFrames, probeInput },
      );
      await p.cdp("Performance.enable");
      const startTask = await pageMetrics();
      await p.click("[data-slot=submit-button]");
      stage = "确认正文与任务完成";
      await until(
        () =>
          window.testTimes?.frame &&
          document.querySelector("[data-slot=submit-button]") &&
          !document.querySelector("[data-slot=prompt-stop]"),
      );
      const timing = await p.evaluate(() => {
        const { first, frame, sent, trusted, observer, record, longTasks } =
          window.testTimes;
        if (observer) {
          record(observer.takeRecords());
          observer.disconnect();
        }
        const resources = performance
          .getEntriesByType("resource")
          .filter((e) => e.name.endsWith("/api/chat") && e.startTime >= sent);
        const round = (x) => Math.round(x * 100) / 100;
        const { input, visibility, events, eventObserver } = window.testTimes;
        if (input) {
          document.removeEventListener("visibilitychange", visibility);
          if (eventObserver) {
            events(eventObserver.takeRecords());
            eventObserver.disconnect();
          }
          input.initiatedMs = round(resources[0].startTime - sent);
        }
        return {
          trusted,
          ...(input ? { input } : {}),
          ...(longTasks
            ? {
                longCount: longTasks.length,
                longMaxMs: Math.max(0, ...longTasks),
              }
            : {}),
          ...(window.testTimes.gaps
            ? {
                clickFrameMs: round(window.testTimes.gaps[0]),
                intervals: window.testTimes.gaps.length - 1,
                gapsOver50: window.testTimes.gaps
                  .slice(1)
                  .filter((ms) => ms >= 50).length,
                maxIntervalMs: round(
                  Math.max(0, ...window.testTimes.gaps.slice(1)),
                ),
              }
            : {}),
          wall: window.testTimes.wall,
          first: round(first),
          frame: round(frame),
          posts: resources.length,
          headers: round(resources[0].responseStart - sent),
          streamEnd: round(resources[0].responseEnd - sent),
        };
      });
      const endTask = await pageMetrics();
      await p.cdp("Performance.disable");
      const durations = Object.fromEntries(
        Object.keys(startTask).map((k) => [
          k,
          +(endTask[k] - startTask[k]).toFixed(2),
        ]),
      );
      timings.push({ ...timing, ...durations });
      const current = positioning ? await readPositioning() : null;
      if (positioning) {
        if (!current || seen.has(current)) throw Error("定位未开启独立对话");
        seen.add(current);
      }
      stage = "重载回读";
      await p.reload({ timeout: 90_000 });
      if (
        !(await p.evaluate(() =>
          document.querySelector("[data-slot=ai-copilot-dialog]") ||
          location.search.includes("copilot=open")
            ? true
            : false,
        ))
      ) {
        await until(() =>
          document.querySelector('[aria-label="打开 AI 助手"]'),
        );
        await p.click('[aria-label="打开 AI 助手"]');
      }
      await until(
        (expected) =>
          document
            .querySelector(
              "[data-role=assistant] [data-slot=copilot-markdown] p",
            )
            ?.innerText.trim() === expected,
        expected,
      );
      await until(
        (question) =>
          document
            .querySelector("[data-slot=copilot-message][data-role=user]")
            ?.innerText.trim() === question,
        question,
      );
      const state = await p.evaluate(
        (group) => ({
          sameGroup: localStorage.getItem("creatoros:current-group") === group,
          replies: document.querySelectorAll(
            "[data-slot=copilot-message][data-role=assistant]",
          ).length,
          prompts: document.querySelectorAll(
            "[data-slot=copilot-message][data-role=user]",
          ).length,
        }),
        group,
      );
      if (positioning && current !== (await readPositioning()))
        throw Error("重载后定位会话不匹配");
      if (!state.sameGroup || state.replies !== 1 || state.prompts !== 1)
        throw Error("重载回读不唯一");
    }
    await writeFile(
      destination,
      JSON.stringify({
        setupResponses,
        timings,
        verified: timings.length,
        ...(positioning ? { distinct: seen.size } : {}),
      }),
    );
  } catch (e) {
    const diag = await p.evaluate(() => ({
      path: location.pathname,
      engine: document
        .querySelector("[data-slot=assistant-engine-status]")
        ?.innerText?.slice(0, 75),
      model: document
        .querySelector("[data-slot=model-capability-source] [role=status]")
        ?.innerText?.slice(0, 70),
      panel: document
        .querySelector("[data-slot=copilot-conversation]")
        ?.innerText?.slice(0, 125),
    }));
    throw Error(
      stage + " " + JSON.stringify(diag) + " " + String(e).slice(0, 160),
    );
  }
}

const turns = Number(
  process.argv.find((a) => a.startsWith("--turns="))?.slice(8) ?? 1,
);
const fault = process.argv.includes("--schema-fault");
const authFault = process.argv.includes("--auth-fault=403")
  ? 403
  : process.argv.includes("--auth-fault=401")
    ? 401
    : null;
const positioning = !!authFault || process.argv.includes("--positioning");
const checkLookups = process.argv.includes("--check-lookups");
if (checkLookups) assert(positioning && !authFault);
const lookupCatalogs = [];
const interrupt = process.argv.includes("--reload-stop")
  ? "reload-stop"
  : process.argv.includes("--reload")
    ? "reload"
    : process.argv.includes("--stop")
      ? "stop"
      : null;
let signalPath,
  closed = false;
if (interrupt) assert(!fault && !positioning && turns === 1);
if (positioning) assert(!fault && (!authFault || turns === 1));
const toolOutputs = [],
  clientFailures = [];
const legacy = process.argv.includes("--baseline");
if (legacy) assert(fault || authFault || interrupt === "reload");
assert(Number.isSafeInteger(turns) && turns >= 1 && turns <= 32);
let requests = 0;
const upstreamRuns = [];
const reply = positioning
  ? "过去一年，你最常因哪段工作经历被人请教？请举一个你帮别人解决具体问题的例子。"
  : "48 除以 6 等于 8，每组分到 8 条素材。";
const upstream = createServer((req, res) => {
  let bytes = 0;
  const data = [];
  req.on("data", (part) => {
    bytes += part.length;
    if (fault || checkLookups) data.push(part);
  });
  req.on("end", async () => {
    if (req.url !== "/v1/responses") {
      res.writeHead(404);
      return res.end();
    }
    requests++;
    if (authFault) {
      res.writeHead(authFault, { "Content-Type": "application/json" });
      return res.end(
        JSON.stringify({
          error: {
            type: "invalid_request_error",
            code: authFault === 401 ? "invalid_api_key" : "permission_denied",
            message: "local-auth-probe-denied",
          },
        }),
      );
    }
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const entry = { start: Date.now(), bytes };
    upstreamRuns.push(entry);
    if (interrupt && requests === 1) {
      await writeFile(signalPath + ".pending", "1");
      const deadline = Date.now() + 65000;
      while (
        !res.destroyed &&
        !existsSync(signalPath + ".release") &&
        Date.now() < deadline
      )
        await delay(50);
      if (res.destroyed) {
        closed = true;
        return;
      }
    }
    if (fault || checkLookups) {
      const body = JSON.parse(Buffer.concat(data).toString("utf8"));
      const offered =
        body.input.find((m) => m.type === "additional_tools")?.tools ??
        body.tools ??
        [];
      const functions =
        offered.find((t) => t.type === "namespace" && t.name === "functions")
          ?.tools ?? offered;
      if (checkLookups) {
        // 只留目录中的三项布尔值，不输出请求正文或环境信息。
        const has = name => functions.some(t => t.type === "function" && t.name === name);
        lookupCatalogs.push({
          positioning: has("positioning_generate"),
          publicSearch: has("material_gather"),
          paidQuery: has("everyinfra_query"),
        });
        return respond(res, reply, () => { entry.end = Date.now(); });
      }
      const tool = functions.find(
        (t) => t.type === "function" && t.name === "skill_read",
      );
      if (!tool) {
        console.error(
          "未找到冻结的 skill_read 工具。",
          offered.map((t) => Object.keys(t)).slice(0, 2),
        );
        return respond(res, reply, () => {});
      }
      const results = body.input.filter(
        (x) => x.type === "function_call_output",
      );
      clientFailures.push(
        results.filter((x) => x.output === "dynamic tool request failed")
          .length,
      );
      toolOutputs.push(
        results.filter((x) =>
          JSON.stringify(x.output).includes("invalid_input"),
        ).length,
      );
      // 第五个请求只作实验保护，旧版到这里仍未自行停止。
      if (requests > 4)
        return respond(
          res,
          "本地实验已到保护上限，本次没有读取资料。",
          () => {},
        );
      const id = "resp_" + requests,
        name = tool.name;
      const emit = (type, params) =>
        res.write(
          "event: " +
            type +
            "\ndata: " +
            JSON.stringify({ type, ...params }) +
            "\n\n",
        );
      const item = {
        type: "function_call",
        id: "fc_" + id,
        call_id: "call_" + id,
        name,
        arguments: JSON.stringify({ skillId: requests }),
      };
      emit("response.created", {
        response: { id, status: "in_progress", output: [] },
      });
      emit("response.output_item.added", {
        output_index: 0,
        item: { ...item, arguments: "" },
      });
      emit("response.output_item.done", {
        output_index: 0,
        item: { ...item, status: "completed" },
      });
      emit("response.completed", {
        response: {
          id,
          status: "completed",
          output: [item],
          usage: { input_tokens: 2, output_tokens: 3, total_tokens: 5 },
        },
      });
      return res.end();
    }
    respond(res, reply, () => {
      entry.end = Date.now();
    });
  });
});
upstream.listen(0, "127.0.0.1");
await once(upstream, "listening");
try {
  const result = await runJourney(
    exercise,
    {
      expected: reply,
      turns,
      fault,
      interrupt,
      positioning,
      authFault,
      probeFrames: process.argv.includes("--probe-frames"),
    },
    async (home) => {
      signalPath = join(home, "..", "result.json");
      return writeFile(
        join(home, "config.toml"),
        `model_provider="loopback"
model="gpt-5.4"
[model_providers.loopback]
name="Local Test"
base_url="http://127.0.0.1:${upstream.address().port}/v1"
wire_api="responses"
requires_openai_auth=false
request_max_retries=0
stream_max_retries=0
`,
      );
    },
  );
  if (interrupt) {
    console.log(JSON.stringify({ requests, closed, ...result }));
    assert.equal(requests, 1);
    assert(
      result.trusted &&
        result.start.stop &&
        result.start.prompts === 1 &&
        !result.start.replies,
    );
    const resume = interrupt === "reload";
    for (const state of [result.ended, result.reopened]) {
      assert(state.group && state.prompts === 1 && !state.stop);
      const expectedReply = resume && (!legacy || state === result.reopened);
      assert.equal(state.replies, expectedReply ? 1 : 0);
      assert.equal(state.correct, expectedReply);
    }
    assert.equal(result.reopened.posts, 0);
    if (resume) {
      // 新版刷新后用既有 /api/chat 只读观察原回合，服务端模型仍然只收到一次。
      assert.equal(result.held.stop, !legacy);
      assert.equal(result.ended.posts, legacy ? 0 : 1);
    } else {
      assert(closed);
      assert.equal(result.ended.posts, 1);
    }
  } else if (authFault) {
    console.log(JSON.stringify({ requests, ...result }));
    assert.equal(requests, 1);
    assert.equal(result.stopped.posts, 1);
    assert.equal(result.reloaded.posts, 0);
    assert(
      result.trusted &&
        result.stopped.prompts === 1 &&
        result.reloaded.prompts === 1,
    );
    assert(
      result.stopped.stopped &&
        !result.stopped.automatic &&
        !result.stopped.retry,
    );
    assert(!result.stopped.hasAnswer && !result.reloaded.hasAnswer);
    if (!legacy) {
      for (const state of [result.stopped, result.reloaded]) {
        assert(
          state.settings &&
            state.task &&
            state.stopped &&
            !state.automatic &&
            !state.retry,
        );
        assert(
          state.text.includes(authFault === 401 ? "身份验证" : "访问权限"),
        );
        assert(!state.text.includes("local-auth-probe-denied"));
      }
    }
    assert(
      result.stopped.text &&
        !result.stopped.text.includes("local-auth-probe-denied"),
    );
  } else if (fault) {
    console.log(
      JSON.stringify({ requests, toolOutputs, clientFailures, ...result }),
    );
    if (legacy) {
      assert.equal(requests, 5);
      assert.deepEqual(clientFailures, [0, 1, 2, 3, 4]);
      assert(result.trusted && result.stopped.posts === 1);
    } else {
      assert.deepEqual(clientFailures, [0, 0, 0, 0]);
      assert.equal(requests, 4);
      assert.deepEqual(toolOutputs, [0, 1, 2, 3]);
      assert(
        result.trusted &&
          result.stopped.stopped &&
          !result.stopped.retry &&
          result.stopped.task,
      );
      assert.equal(result.stopped.posts, 1);
      assert.equal(result.stopped.prompts, 1);
      assert(result.stopped.text.includes("已停止自动调用"));
      assert(result.reloaded.hasNotice && result.reloaded.task);
      assert(
        result.reloaded.stopped &&
          !result.reloaded.retry &&
          result.reloaded.posts === 0 &&
          result.reloaded.prompts === 1,
      );
    }
  } else {
    assert.equal(requests, turns);
    assert.equal(result.verified, turns);
    assert(
      result.timings.every(
        (t) =>
          t.trusted &&
          t.first > 0 &&
          t.posts === 1 &&
          t.frame >= t.first &&
          t.headers > 0,
      ),
    );
    result.timings = result.timings.map(({ wall, ...row }, i) => {
      const { start, end, bytes } = upstreamRuns[i];
      // 本机挂钟只用于分段诊断，首段始终取自页面同一 performance 时钟。
      const toUpstream = start - wall,
        upstreamMs = end - start;
      assert(
        bytes > 0 && toUpstream >= 0 && upstreamMs > 0 && row.pageTaskMs >= 0,
      );
      return {
        ...row,
        bytes,
        toUpstream,
        upstreamMs,
        afterUpstream: +(row.first - toUpstream - upstreamMs).toFixed(2),
      };
    });
    if (checkLookups) {
      assert.equal(lookupCatalogs.length, turns);
      for (const catalog of lookupCatalogs)
        assert.deepEqual(catalog, { positioning: true, publicSearch: true, paidQuery: false });
    }
    console.log(JSON.stringify({ requests, ...result, ...(checkLookups ? {lookupCatalogs} : {}) }));
  }
} finally {
  upstream.closeAllConnections();
  upstream.close();
}
