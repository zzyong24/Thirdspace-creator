// 在独立 PGlite 上新建真实账号组并刷新读回。只操作本次启动的本地应用，不发送模型请求。
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { strict as assert } from "node:assert";

const output = import.meta.dirname;
const root = resolve(output, "../../..");
// 合并验收时沿用调用者已经打开的空间。不存在时由 useTaskSpace 报错，不能另起空间。
const sharedSpace = process.env.CREATOROS_ASSISTANT_EGO_SPACE?.trim();
const taskName = sharedSpace || "CreatorOS 1495";
const sha = value => createHash("sha256").update(value).digest("hex");
const spec = "docs/features/t1495-model-failure.md";
const specText = readFileSync(join(root, spec), "utf8");
const contract = JSON.parse(specText.split("```frontend-journey-contract")[1].split("```")[0]);
const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
const ego = source => execFileSync("ego-browser", ["nodejs"], { input: source, encoding: "utf8", timeout: 240_000 });
execFileSync("ego-browser", ["skill"], { stdio: "ignore" });

// 此函数在 Ego Lite 内执行。只读页面真实布局，所有操作复用该任务的同一标签页。
async function journey(name, origin, viewports, destination, reuseOnly) {
  const { writeFile } = await import("node:fs/promises");
  const existing = reuseOnly || (await listTaskSpaces()).find(space => space.name === name);
  const task = existing ? await useTaskSpace(name) : await createTaskSpace(name);
  const p = task.page("p1");
  const go = path => p.goto(origin + path, { timeout: 90_000 });
  const until = (fn, arg) => p.waitForFunction(fn, arg, { timeout: 45_000 });
  const size = async ({ width, height }) => {
    await p.cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    await until(([w, h]) => innerWidth === w && innerHeight === h, [width, height]);
    await p.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))));
  };
  const captures = [];
  const capture = async (checkpoint, check, mode, expectedWidth) => {
    const data = await p.evaluate(({ mode, expectedWidth }) => {
      const slot = k => document.querySelector('[data-slot="' + k + '"]');
      const rect = k => slot(k).getBoundingClientRect();
      const panel = rect("overlay-panel"), scroll = rect("copilot-message-scroll");
      const input = rect("prompt-input"), submit = rect("submit-button"), footer = rect("sidebar-identity-footer");
      const text = slot("overlay-panel").innerText;
      const errors = [];
      if (slot("ai-copilot-dialog").dataset.mode !== mode) errors.push("入口错误");
      if (Math.round(panel.width) !== expectedWidth || panel.left < 0 || panel.top < 0 || panel.right > innerWidth || panel.bottom > innerHeight) errors.push("窗口尺寸");
      if (submit.bottom > panel.bottom || submit.right > panel.right || !submit.width || input.top < scroll.bottom - 1 || scroll.height < 90) errors.push("输入区遮挡");
      if (footer.bottom > innerHeight + 1 || slot("ai-copilot-content").scrollWidth > rect("ai-copilot-content").width + 1) errors.push("界面溢出");
      if (slot("copilot-header-title").offsetWidth || slot("ai-copilot-shortcut-hint") || !text.includes("Enter 换行")) errors.push("重复标题或快捷键错误");
      const switcher = slot("sidebar-workspace");
      const current = slot("app-sidebar").dataset.collapsed === "true"
        ? switcher.querySelector("button")?.getAttribute("aria-label") : switcher.innerText;
      if (!current?.includes("宽屏创作体验") || slot("copilot-workspace-required")) errors.push("工作区未恢复");
      const font = parseFloat(getComputedStyle(slot("prompt-input")).fontSize);
      if (font < (innerWidth >= 3000 ? 20 : 16)) errors.push("字号太小");
      return { viewport:{ width:innerWidth, height:innerHeight }, text, errors, font,
        panel:[Math.round(panel.width),Math.round(panel.height)], inputWidth:Math.round(input.width) };
    }, { mode, expectedWidth });
    if (data.errors.length) throw Error(checkpoint + " " + JSON.stringify(data.errors) + " " + data.panel);
    captures.push({ checkpoint, check_ids:[check], ...data });
  };

  const [normal, minimum, wide] = viewports;
  await go("/accounts");
  await until(() => document.querySelector("#new-group-name:enabled"));
  await p.fill("#new-group-name", "宽屏创作体验");
  await until(() => document.querySelector("#new-group-name + button:enabled"));
  await p.click("#new-group-name + button");
  await until(() => document.querySelector('[data-slot="sidebar-workspace"]')?.textContent.includes("宽屏创作体验"));
  const group = await p.evaluate(() => localStorage.getItem("creatoros:current-group"));
  if (!group) throw Error("未创建账号组");
  await size(wide);
  await go("/intelligence");
  await until(() => document.querySelector('[data-page="intelligence"]'));
  await p.click('[aria-label="打开 AI 助手"]');
  const waitPanel = width => until(w => Math.round(document.querySelector('[data-slot="overlay-panel"]')?.getBoundingClientRect().width) === w &&
    document.querySelector('[data-slot="assistant-engine-status"]')?.innerText.includes("模型设置"), width);
  await waitPanel(1560);
  await capture("内容雷达打开助手", "open", "chat", 1560);

  const point = await p.evaluate(() => {
    const box = document.querySelector('[data-slot="ai-copilot-resize-handle"]').getBoundingClientRect();
    return [box.right - 12, box.bottom - 12];
  });
  await p.mouse.move(...point);
  await p.mouse.down();
  await p.mouse.move(point[0] + 725, point[1] + 88);
  await p.mouse.up();
  await waitPanel(3010);
  await p.reload({timeout:90_000});
  await waitPanel(3010);
  if (!await p.evaluate(id => localStorage.getItem("creatoros:current-group") === id, group)) throw Error("刷新后账号组变化");
  await capture("拖宽并刷新", "resize", "chat", 3010);
  if (captures.at(-1).inputWidth > 1300) throw Error("输入区过宽");

  await p.evaluate(() => document.querySelector('[data-slot="ai-copilot-resize-handle"]').focus());
  await p.keyboard.press("Home");
  await waitPanel(1560);
  for (const viewport of [wide, normal, minimum]) {
    await size(viewport);
    const width = Math.min(viewport.width - 48, viewport === wide ? 1560 : 1080);
    await waitPanel(width);
    await capture("恢复自动大小 " + viewport.width, "reset", "chat", width);
  }
  await p.keyboard.press("Escape");
  await until(() => !document.querySelector('[data-slot="overlay-panel"]'));
  await go("/positioning?copilot=open&surface=positioning");
  await waitPanel(minimum.width - 48);
  await p.click('[data-slot="positioning-conversation-start"] [data-mode="scratch"]');
  await until(() => document.querySelector('[data-slot="prompt-input"]')?.value.includes("我想完全从零开始定位"));
  for (const viewport of [minimum, normal, wide]) {
    await size(viewport);
    const width = Math.min(viewport.width - 48, viewport === wide ? 1560 : 1080);
    await waitPanel(width);
    if (!await p.evaluate(() => document.querySelector('[data-slot="prompt-input"]').value.includes("我想完全从零开始定位"))) throw Error("调整大小后输入丢失");
    await capture("定位预填保留 " + viewport.width, "positioning", "positioning", width);
  }
  await writeFile(destination, JSON.stringify({captures, group, runtime:await p.evaluate(() => navigator.userAgent)}));
}

const socket = createServer();
socket.listen(0, "127.0.0.1");
await once(socket, "listening");
const port = socket.address().port;
await new Promise(done => socket.close(done));
const directory = mkdtempSync(join(tmpdir(), "creatoros-journey-"));
const resultPath = join(directory, "result.json");
const server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "dev", "--hostname", "127.0.0.1", "--port", String(port)], {
  cwd: join(root, "frontend"), stdio:["ignore","pipe","pipe"],
  env: { PATH:process.env.PATH, HOME:directory, TMPDIR:directory, NEXT_TELEMETRY_DISABLED:"1",
    CREATOROS_DEV_MODE:"1", CREATOROS_DISABLE_BACKGROUND_DRIVERS:"1", CREATOROS_DISABLE_SCHEDULER:"1",
    CREATOROS_APP_DATA_DIR:directory, CREATOROS_STORAGE_ROOT:join(directory,"files"),
    CREATOROS_DB_DIR:join(directory,"db"), PGLITE_DATA_DIR:join(directory,"db"), DATABASE_URL:"" }
});
const stopped = once(server, "exit");
try {
  server.stderr.resume();
  await new Promise((ready, reject) => {
    const timer = setTimeout(() => reject(Error("预览启动超时")), 90_000);
    server.stdout.on("data", data => {
      if (/Ready in|ready in/.test(data.toString())) { clearTimeout(timer); ready(); }
    });
    server.once("exit", () => { clearTimeout(timer); reject(Error("本地预览服务启动失败")); });
  });
  ego('const run = ' + journey.toString() + ';\nawait run(...' + JSON.stringify([taskName, "http://127.0.0.1:" + port, contract.viewports, resultPath, Boolean(sharedSpace)]) + ');');
  const result = JSON.parse(readFileSync(resultPath, "utf8"));
  const copy = { schema:"frontend-visible-copy/v1", task_id:"T-1495", commit_sha:head, captures:result.captures };
  const path = "docs/verification/t1495/visible-copy.json";
  const artifact = JSON.stringify(copy, null, 2) + "\n";
  const observed = new Set(result.captures.flatMap(row => row.check_ids));
  for (const {id} of contract.required_checks) assert.ok(observed.has(id), id);
  if (process.argv.includes("--record")) {
    writeFileSync(join(root, path), artifact);
    writeFileSync(join(output, "observation.json"), JSON.stringify({
      commit_sha:head, contract_sha:sha(specText).slice(0,12), observed_at:new Date().toISOString(),
      runtime:result.runtime, group:sha(result.group).slice(0,12), artifact_sha256:sha(artifact)
    },null,2)+"\n");
  } else {
    assert.deepEqual(result.captures, JSON.parse(readFileSync(join(root,path),"utf8")).captures);
  }
  console.log("正式页面回读、助手拖动和刷新、恢复尺寸、定位预填通过，共 " + result.captures.length + " 次界面核对");
  if (!sharedSpace) ego('const task=await useTaskSpace(' + JSON.stringify(taskName) + '); await task.finish({keep:[]});');
} finally {
  server.kill("SIGTERM");
  await stopped;
  await rm(directory, { recursive:true, maxRetries:4 });
}
