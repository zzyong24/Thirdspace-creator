// 由 Ego Lite 打开同一授权任务页。页面交互均使用可见控件，仅读回 DOM 与请求事件。
import assert from "node:assert/strict";
import { prepareWorkflow } from "./seed-workflow.mjs";

export async function checkWorkflow(
  p,
  origin,
  { id, viewports, seed: existing, retryHost, mixed = false, quietMs = 5800, trace = false },
) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  const groupOnly = ["T-1506","T-1507","T-1508"].includes(id);
  const seed = existing ?? (await prepareWorkflow(origin, { createGroup: true, subset: groupOnly ? "group" : "all" }));
  assert.equal(seed.groupName, "流程验收甲组");
  if (!groupOnly) assert.equal(seed.assets, 26);
  const captures = [];
  const until = (fn, arg, timeout = 25000) => p.waitForFunction(fn, arg, { timeout });
  const settle = () =>
    p.evaluate(
      () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))),
    );
  const snap = () => p.snapshot({ scope: "full_page" });
  const ensure = async (group = seed.group) => {
    assert.equal(new URL(await p.url()).origin, origin);
    await until(
      (g) =>
        localStorage.getItem("creatoros:current-group") === g &&
        document.querySelector('[data-slot="account-switcher-trigger"]') &&
        !document.querySelector("[data-slot=route-loading]"),
      group,
      60000,
    );
    await settle();
  };
  const go = async (path) => {
    await p.goto(origin + path, { timeout: 120000 });
    await ensure();
  };
  const click = async (target) => {
    await snap();
    await p.click(target);
  };
  const configure = async (viewport) => {
    await p.cdp("Emulation.setDeviceMetricsOverride", {
      ...viewport,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await until((s) => innerWidth === s.width && innerHeight === s.height, viewport);
    await settle();
  };
  let size;
  // 只留与断言有关的真实显示文本，不采集页面链接、票据或账号 ID。
  async function capture(check, checkpoint, text) {
    await settle();
    const row = await p.evaluate(() => {
      const mask = document.querySelector("[data-slot=route-loading]");
      return {
        viewport: { width: innerWidth, height: innerHeight },
        width: document.documentElement.scrollWidth,
        busy: !!mask,
        zoom: Math.round(document.body.currentCSSZoom * 1000) / 1000,
      };
    });
    assert.deepEqual(row.viewport, size);
    assert(!row.busy, checkpoint + " 路由仍在加载");
    assert(row.width <= size.width + 1, checkpoint + " 横向溢出 " + row.width);
    assert(
      text.every((t) => typeof t === "string" && t.trim().length),
      checkpoint + " 没有读到可见文字",
    );
    captures.push({
      checkpoint: checkpoint + " " + size.width,
      check_ids: [check],
      viewport: row.viewport,
      zoom: row.zoom,
      text: text.join("\n").trim(),
    });
    if (trace) console.log(checkpoint, size.width);
  }
  async function chooseGroup(group, name) {
    // Radix 的旧菜单可能已关闭但仍在退场。确认触发器实际可点，后续只认本次已展开的菜单。
    await until(() => {
      const button = document.querySelector('[data-slot="account-switcher-trigger"]');
      const rect = button?.getBoundingClientRect();
      return button && !button.disabled && rect?.width && !document.querySelector('[role="menu"]') &&
        button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
    });
    await click('[data-slot="account-switcher-trigger"]');
    await until(() => document.querySelector('[role=menu][data-state="open"] [role=menuitem]'));
    await click('loc=role:menuitem[name="' + name + '"]');
    await ensure(group);
    await until(
      (text) =>
        document.querySelector("[data-slot=account-switcher-trigger]")?.ariaLabel?.includes(text),
      name,
    );
  }
  const card = async (index) => {
    const name = "校验素材" + String(index).padStart(5, "0") + ".txt";
    await until(
      (n) =>
        document.querySelector("[data-slot=asset-card-button][aria-pressed=true]")?.ariaLabel === n &&
        document.querySelector("[data-slot=asset-detail-heading]")?.innerText.includes(n),
      name,
      60000,
    );
    await ensure();
  };
  const detail = () =>
    p.evaluate(() => document.querySelector("[data-slot=asset-detail-heading]")?.innerText);
  async function library() {
    await go("/projects");
    await until(() =>
      document
        .querySelector("[data-slot=project-row] [data-slot=project-title]")
        ?.innerText.includes("青山纪行修订"),
    );
    const first = await p.evaluate(() => {
      const row = document.querySelector("[data-slot=project-row]");
      return [
        row.querySelector("[data-slot=project-title]")?.innerText,
        row.querySelector("[data-slot=platform-icon]")?.ariaLabel,
      ];
    });
    assert.deepEqual(first, ["青山纪行修订", "抖音"]);
    await go("/projects/absent-legacy-title");
    await until(() => document.querySelector("main")?.innerText.includes("未找到该项目"));
    const absent = await p.evaluate(() =>
      document
        .querySelector("main")
        .innerText.split("\n")
        .find((t) => t.includes("未找到该项目")),
    );
    await capture("projects", "当前项目和失效历史链接", [...first, absent]);
    await go("/assets");
    await card(26);
    await click('button[aria-label="下一页"]');
    await card(2);
    await click('button[aria-label="校验素材00001.txt"]');
    await card(1);
    await until((id) => new URL(location.href).searchParams.get("item") === id, seed.asset);
    const deep = new URL(await p.url());
    assert.equal(deep.searchParams.get("page"), "2");
    await go(deep.pathname + deep.search);
    await card(1);
    const selected = await detail();
    await go("/assets?item="+encodeURIComponent(seed.asset));
    await card(1);
    await until(() => new URL(location.href).searchParams.get("page") === "2");
    const same = await p.url();
    await click("[data-slot=assets-view-all]");
    await click("[data-slot=pagination-page][aria-current=page]");
    await click('[data-slot="asset-type-row"][data-asset-type="all"]');
    await settle();
    assert.equal(await p.url(),same);
    assert.equal(await detail(),selected);
    await snap();
    await p.fill("#assets-search", "尚未提交的检索");
    await click("[data-slot=assets-view-byProject]");
    await until(() => document.querySelectorAll("[data-slot=assets-folder]").length === 3);
    const folders = await p.evaluate(() =>
      Array.from(document.querySelectorAll("[data-slot=assets-folder]"), (e) => e.innerText),
    );
    assert(
      folders.some((t) => /无素材的项目\s*0 件/.test(t)) &&
        folders.some((t) => /青山纪行修订\s*1 件/.test(t)),
    );
    await click('[data-slot=assets-folder][data-project-id="' + seed.project + '"]');
    await card(1);
    assert.equal(
      await p.evaluate(() => document.querySelectorAll("[data-slot=asset-card-button]").length),
      1,
    );
    await click("[data-slot=assets-folder-back]");
    await until(() => document.querySelectorAll("[data-slot=assets-folder]").length === 3);
    await click("[data-slot=assets-view-all]");
    await card(1);
    assert.equal(await detail(),selected);
    assert.equal(await p.evaluate(() => document.querySelector("#assets-search")?.value), "尚未提交的检索");
    await click("[data-slot=assets-view-trash]");
    await until(() => document.querySelector("[data-slot=assets-trash-empty]")?.innerText.includes("回收站是空的"));
    await click("[data-slot=assets-view-all]");
    await card(1);
    assert.equal(await detail(),selected);
    const page = await p.evaluate(
      () => document.querySelector("[data-slot=pagination-page][aria-current=page]")?.innerText,
    );
    assert.equal(page, "2");
    await capture("pages", "多页选择、刷新、限定项目、返回原页", [selected, ...folders.sort(), page]);
    await snap();
    await p.fill("#assets-search", "孤峰_10%");
    await p.keyboard.press("Enter");
    await card(1);
    await until(
      () =>
        document.querySelectorAll("[data-slot=asset-card-button]").length === 1 &&
        document.querySelector("[data-slot=asset-tags]")?.innerText.includes("孤峰_10%"),
    );
    const labels = await p.evaluate(() => [
      document.querySelector("main h1").innerText,
      document.querySelector("[data-slot=asset-tags]").innerText,
      document
        .querySelector("[data-slot=asset-usage-history]")
        .innerText.split("\n")
        .find((t) => t.includes("青山纪行修订")),
    ]);
    await capture("gallery", "含特殊字符的标签检索和详情", [...labels, await detail()]);
    // 只延迟本次独立页面的列表请求，确保清空的回执在下一次输入之后返回。
    if (size.width === 1440) {
      const delay = (ms) => p.cdp("Network.emulateNetworkConditionsByRule", {
        offline: false,
        matchedNetworkConditions: ms ? [{
          urlPattern: origin + "/assets*", latency:ms, downloadThroughput:-1, uploadThroughput:-1,
        }] : [],
      });
      try {
        await snap();
        await delay(1600);
        await p.fill("#assets-search","");
        await p.fill("#assets-search","下一条未提交草稿");
        assert.equal(await p.evaluate(() => document.querySelectorAll("[data-slot=asset-card-button]").length), 1);
        await card(26);
        await settle();
        assert.equal(new URL(await p.url()).searchParams.get("q"),null);
        assert.equal(await p.evaluate(() => document.querySelector("#assets-search")?.value), "下一条未提交草稿");
      } finally {
        await delay(0);
      }
    }
  }
  async function authoring() {
    const project = "/projects/" + seed.project;
    const editor = "[data-slot=script-prosemirror]";
    const body = "[data-slot=script-section-body]";
    const save = "[data-slot=editor-save-button]";
    const selected = () =>
      p.evaluate(
        () =>
          document
            .querySelector("[data-slot=script-version-select]")
            ?.selectedOptions[0]?.textContent?.split(" · ")[0],
      );
    await go(project);
    await until(() =>
      document.querySelector("[data-slot=script-prosemirror],[data-slot=script-section-body]"),
    );
    if (await p.evaluate(() => !!document.querySelector("[data-slot=script-prosemirror]"))) {
      if (
        !(await p.evaluate(() =>
          document.querySelector("[data-slot=script-prosemirror]")?.innerText.trim(),
        ))
      ) {
        await click(editor);
        await p.keyboard.type("## ");
        await p.keyboard.insertText("开篇");
        await p.keyboard.press("Enter");
        await p.keyboard.insertText("沿河走到第一座桥。");
        await until(
          () =>
            document.querySelector("[data-slot=script-prosemirror] h2") &&
            document.querySelector("[data-slot=editor-status-save-status]")?.dataset.saveStatus ===
              "dirty",
        );
        await click(save);
        await until(
          () =>
            document.querySelector("[data-slot=editor-status-save-status]")?.dataset.saveStatus ===
              "saved" && !!document.querySelector("[data-slot=script-version-select]"),
        );
        await settle();
      }
      await click("[data-slot=script-view-structure]");
    }
    await until(() =>
      document.querySelector("[data-slot=script-section-body]")?.value.includes("沿河走到第一座桥。"),
    );
    const old = await selected();
    const marker = "沿河走到第一座桥。分镜新增路标向东。" + size.width + " 米。";
    assert.notEqual(await p.evaluate((s) => document.querySelector(s).value, body), marker);
    await snap();
    await p.fill(body, marker);
    await until((m) => document.querySelector("[data-slot=script-section-body]")?.value === m, marker);
    const ask = async () => {
      await click("[data-slot=script-view-edit]");
      await until(() =>
        document.querySelector("[data-slot=script-switch-choice]")?.innerText.includes("保存并切换"),
      );
    };
    await ask();
    const question = await p.evaluate(
      () => document.querySelector("[data-slot=script-switch-choice]").innerText,
    );
    await click('loc=role:button[name="继续编辑"]');
    await until(
      (m) =>
        !document.querySelector("[data-slot=script-switch-choice]") &&
        document.querySelector("[data-slot=script-section-body]")?.value === m,
      marker,
    );
    await capture("keep", "切换视图前可取消，输入仍在", [
      question,
      await p.evaluate((s) => document.querySelector(s).value, body),
    ]);
    await ask();
    await click('loc=role:button[name="保存并切换"]');
    await until(
      (m) =>
        document.querySelector("[data-slot=script-prosemirror]")?.innerText.includes(m) &&
        document.querySelector("[data-slot=editor-status-save-status]")?.dataset.saveStatus === "saved",
      marker,
      60000,
    );
    await settle();
    const current = await selected();
    assert.notEqual(old, current);
    await go(project);
    await until(
      (m) =>
        document.querySelector("[data-slot=script-section-body]")?.value === m ||
        document.querySelector("[data-slot=script-prosemirror]")?.innerText.includes(m),
      marker,
    );
    await until(
      () =>
        document.querySelector("[data-slot=structure-save-status],[data-slot=editor-status-save-status]")
          ?.dataset.saveStatus === "saved",
    );
    assert.equal(current, await selected());
    const read = await p.evaluate(() => [
      document.querySelector("[data-slot=script-section-body]")?.value ||
        document.querySelector("[data-slot=script-prosemirror]")?.innerText,
      document.querySelector("[data-slot=structure-save-status],[data-slot=editor-status-save-status]")
        .innerText,
    ]);
    await capture("save", "刷新稿件后正文与版本一致", read);
    const second = seed.articles[1];
    const path = project + "/article?outputId=" + encodeURIComponent(second);
    await go(path);
    const onArticle = () =>
      until(
        ({ path, second }) => {
          const link = document.querySelector("[data-slot=header-stage-link][aria-current=page]");
          const select = [...document.querySelectorAll("main select")].find((x) => x.value === second);
          return (
            link?.getAttribute("href") === path &&
            link.innerText.trim() === "文章" &&
            select?.selectedOptions[0]?.innerText === "旅行手记乙" &&
            select.options.length === 2
          );
        },
        { path, second },
      );
    await onArticle();
    await click("[data-slot=header-stage-link][aria-current=page]");
    await settle();
    await onArticle();
    assert.equal(new URL(await p.url()).searchParams.get("outputId"), second);
    const titles = await p.evaluate(
      (id) => [
        document.querySelector("[data-slot=header-stage-link][aria-current=page]").innerText,
        [...document.querySelectorAll("main select")].find((s) => s.value === id)?.selectedOptions[0]
          .innerText,
      ],
      second,
    );
    await capture("target", "多篇文章中重按导航保留第二篇", titles);
  }
  const operations = async () => {
    const calls = [];
    for (const e of await p.events()) {
      const request = e.params?.request;
      if (
        e.method !== "Network.requestWillBeSent" ||
        request?.url !== origin + "/api/v1/dispatch" ||
        !request.postData
      )
        continue;
      const x = JSON.parse(request.postData);
      calls.push({ op: x.id, sort: x.input?.query?.sort, q: x.input?.query?.query });
    }
    return calls;
  };
  const readLines = (words) =>
    p.evaluate((words) => {
      const lines = document.querySelector("main").innerText.split("\n");
      return words.map((word) => lines.find((s) => s.includes(word))?.trim());
    }, words);
  async function discovery() {
    await go("/search?q=" + encodeURIComponent("极地冰花"));
    await until(() =>
      document.querySelector("[data-slot=knowledge-result-row]")?.innerText.includes("独角鲸样本"),
    );
    await click("[data-slot=knowledge-result-row]");
    await until(
      (id) =>
        location.pathname === "/knowledge" &&
        new URL(location.href).searchParams.get("item") === id &&
        document.querySelector("[data-slot=knowledge-detail-content]")?.innerText.includes("极地冰花") &&
        [...document.querySelectorAll("main button[aria-pressed=true]")].some((b) =>
          b.innerText.includes("独角鲸样本"),
        ),
      seed.item,
    );
    await ensure();
    await capture("query", "正文命中直达对应资料", await readLines(["独角鲸样本", "极地冰花", "2 / 2"]));
    await click('loc=role:button[name="甲组资料夹 1"]');
    await until(
      (id) =>
        new URL(location.href).searchParams.get("folder") === id &&
        document.querySelector("main")?.innerText.includes("1 份"),
      seed.folder,
    );
    await chooseGroup(seed.other, "流程验收乙组");
    await until(
      () =>
        document.querySelector("main")?.innerText.includes("备用资料黄鹂") &&
        !new URL(location.href).searchParams.has("folder"),
    );
    assert(
      await p.evaluate(
        () =>
          !/[甲]组资料夹|独角鲸|极地冰花|蓝鲸/.test(document.querySelector("main").innerText) &&
          !new URL(location.href).searchParams.has("item"),
      ),
    );
    await capture(
      "scope",
      "切组后清理原文件夹和选中项",
      await readLines(["备用资料黄鹂", "1 份", "还没有文件夹"]),
    );
    await chooseGroup(seed.group, seed.groupName);
    await until(() => document.querySelector("main")?.innerText.includes("甲组资料夹"));
    await go("/intelligence");
    const q = 'input[aria-label="搜索雷达内容"]',
      s = 'select[aria-label="内容排序"]';
    await until((s) => !!document.querySelector(s + ":enabled"), s);
    await snap();
    await p.cdp("Network.enable", { maxPostDataSize: 65536 });
    await p.events();
    const mark = await p.evaluate(() => performance.now());
    await p.fill(q, "白鹭");
    await p.selectOption(s, "like_desc");
    await until(
      ({ s, mark }) => {
        const event = performance
          .getEntriesByType("resource")
          .filter((r) => r.startTime > mark && r.name.endsWith("/api/v1/dispatch"))
          .at(-1);
        return (
          event?.responseEnd > mark &&
          performance.now() - event.responseEnd > 420 &&
          !document.querySelector(s).disabled
        );
      },
      { s, mark },
    );
    const calls = (await operations()).filter((x) => x.op === "intelligence.items.list");
    assert.equal(calls.at(-1)?.sort, "like_desc");
    assert.equal(calls.at(-1)?.q, "白鹭");
    const latest = await p.evaluate(
      ({ q, s }) => [
        document.querySelector(q).value,
        document.querySelector(s).selectedOptions[0].innerText,
      ],
      { q, s },
    );
    assert.deepEqual(latest, ["白鹭", "点赞最多"]);
    await capture("latest", "输入后快速选择排序", latest);
  }
  async function delivery() {
    await go("/publishing");
    await until(
      () =>
        document.querySelector("[data-slot=content-calendar]")?.innerText.includes("青山纪行修订") &&
        document.querySelector("main")?.innerText.includes("按发布记录"),
    );
    await click('loc=role:button[name="按发布记录"]');
    await until(
      () =>
        [...document.querySelectorAll("main button")].some(
          (b) => b.innerText.trim() === "按发布记录" && b.getAttribute("aria-pressed") === "true",
        ) && document.querySelector("main")?.innerText.includes("尚未采集"),
    );
    await capture(
      "publish",
      "非空排期与发布记录",
      await readLines(["发布中心", "计划 · 青山纪行修订", "按发布记录", "本地未绑定样本", "尚未采集"]),
    );
    await go("/daily-report");
    await until(() => document.querySelector("main")?.innerText.includes("本地未绑定样本"));
    await capture(
      "daily",
      "运营分析区分未采集和真实零值",
      await readLines(["运营分析", "条已发布作品", "暂无指标快照", "无素材的项目 · 复盘"]),
    );
    await go("/canvases");
    await until(() => document.querySelector("main")?.innerText.includes("精选模板"));
    await click('main a[href="/canvases?tab=canvases"]');
    await until(() =>
      document.querySelector("[data-page=canvas-library]")?.innerText.includes("沿河画布"),
    );
    await p.cdp("Network.enable", { maxPostDataSize: 65536 });
    await p.events();
    await click('main a[href^="/canvases/"]');
    await until(
      () =>
        document.querySelector("[data-page=canvas-editor]")?.innerText.includes("沿河画布") &&
        document.querySelector("[data-page=canvas-editor]")?.innerText.includes("已保存"),
    );
    await ensure();
    const labels = await readLines(["沿河画布", "画布库", "已保存"]);
    // 先确认真正读了任务，再独立观察一个完整轮询周期。
    const taskReads = async () => (await operations()).filter((x) => x.op === "canvas.node.tasks").length;
    const initial = await taskReads();
    assert.equal(initial, 1, "空画布首次任务读取次数 " + initial);
    const stamp = await p.evaluate(() => performance.now());
    await until(
      ({ stamp, quietMs }) => performance.now() - stamp >= quietMs,
      { stamp, quietMs },
      quietMs + 10000,
    );
    const polls = await taskReads();
    assert.equal(polls, 0, "空画布出现多余任务轮询 " + polls);
    await click('loc=role:button[name="画布库"]');
    await until(() =>
      document.querySelector("[data-page=canvas-library]")?.innerText.includes("沿河画布"),
    );
    await capture(
      "canvas",
      "创作空间空闲停查并返回",
      labels.concat(await readLines(["创作空间", "创作画布"])),
    );
  }
  const checks = { "T-1502": library, "T-1503": authoring, "T-1504": discovery, "T-1505": delivery };
  let probe;
  if (id === "T-1508") {
    const { startProbe, verify } = await import("../t1508/assistant-retry-journey.mjs");
    probe = retryHost ?? await startProbe({ origin, group: seed.group, mixed });
    checks[id] = () => verify({ p, origin, size, until, go, click, capture, settle, probe });
  } else if (groupOnly) {
    const { verify } = id === "T-1506"
      ? await import("../t1506/vault-journey.mjs")
      : await import("../t1507/assistant-journey.mjs");
    checks[id] = () => verify({ p, origin, size, viewports, until, go, click, capture, settle });
  }
  assert(checks[id]);
  try {
    for (size of viewports) {
      await configure(size);
      await checks[id]();
    }
    return { captures, group: seed.group, retry: probe?.results, runtime: await p.evaluate(() => navigator.userAgent) };
  } finally {
    try { await probe?.close(); }
    finally { await p.cdp("Emulation.clearDeviceMetricsOverride"); }
  }
}
