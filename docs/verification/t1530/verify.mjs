// T-1530 双端回执离线校验。只接受两台桌面机的完整数据，不启动任何程序或外部服务。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { nativeScript } from "./script.mjs";
import { checkSurface } from "../t1531/verify.mjs";

const load = (path) => readFileSync(new URL(path, import.meta.url));
const hash = (data) => createHash("sha256").update(data).digest("hex");
const baseline = "7acf8dd08f08b91252aba1ad2ed9cd60366c504d58dec6423228b122d2a46518";
const source = "6a9c55dcdb5d06af617494081435273ad20a6b1b7a20747168f799df6ca2d5a7";
const lock = "29ec31a271aabcb95fd3f9a0562d830210cbbf663ac98c573d04113ff53b16b5";
const positive = (n) => Number.isFinite(n) && n > 0;
const near = (x, y) => assert(Math.abs(x - y) <= 1.5, x + " 与 " + y + " 不一致");
const ofKind = (events, kind) => events.filter((e) => e.kind === kind);
function only(events, kind) {
  const rows = ofKind(events, kind);
  assert.equal(rows.length, 1, kind + " 回执数量不符");
  return rows[0];
}

function checkHost(d, windows, business, layered, archive) {
  const { host, runtime, events } = d;
  assert.equal(host.os, windows ? "win32" : "darwin");
  assert.equal(host.arch, windows ? "x64" : "arm64");
  assert.equal(host.node, "v25.9.0");
  assert.match(host.id, /^dev\.creatoros\.t1530\.q[a-f0-9]{10}$/);
  assert(host.cpu && host.build);
  assert.equal(host.mode, business ? "business" : "release");
  assert.equal(host.source, archive);
  if (archive === source) assert.equal(host.script, hash(nativeScript()));
  assert.equal(host.lock, lock);
  for (const digest of [
    host.script,
    host.exe.sha,
    host.sidecar.sha,
    host.sidecar.signature,
    runtime.entrySha,
    runtime.serverSha,
  ])
    assert.match(digest, /^[0-9a-f]{64}$/);
  assert(positive(host.exe.bytes) && positive(host.sidecar.bytes));
  assert.equal(runtime.stamp, host.sidecar.sha);
  assert.equal(runtime.layout, layered ? "layered" : "full");
  assert(runtime.launcher && runtime.cliRevoked && !runtime.deploymentRuntime);
  if (!business || !windows) assert.equal(runtime.kind, windows ? "runtime-images" : "runtime");
  assert(["runtime-images", "runtime"].includes(runtime.kind));
  const launches = host.launches;
  assert.deepEqual(
    launches.map((l) => l.phase),
    business ? [9, 1, 2] : windows ? [-1, 0, 0] : [0, 0],
  );
  const ids = new Set(launches.map((l) => l.pid));
  assert.equal(ids.size, launches.length);
  assert(events.every((e) => ids.has(e.pid) && e.kind !== "failure"));
  let previous = 0;
  for (const l of launches) {
    assert(positive(l.pid) && l.started >= previous && l.exited > l.started);
    assert.equal(l.durationMs, l.exited - l.started);
    previous = l.exited;
    assert(!l.signal && !l.timedOut && l.code === 0 && l.portClosed && l.remaining.length === 0);
    assert.equal(
      l.reason,
      { "-1": "install", 0: "activation", 9: "initialized", 1: "paused", 2: "complete" }[l.phase],
    );
    const rows = events.filter((e) => e.pid === l.pid);
    assert(
      !l.signals.some((s) =>
        /SIDECAR_EXIT|T1530_NATIVE_TEST_FAILURE|SIGABRT|panicked|VIOLATION|TERMINATED/.test(s.name),
      ),
    );
    if (l.phase === -1) {
      assert.equal(rows.length, 0);
      assert(!l.signals.some((s) => s.name.endsWith("_FAILED")));
      continue;
    }
    assert(l.signals.some((s) => s.name === "MAIN_PAGE_LOAD_FINISHED"));
    assert(positive(l.port) && l.readyMs > 0);
    assert(l.children.some((c) => c.pid === l.pid && /^CreatorOS-QA1530(\.exe)?$/i.test(c.name)));
    assert(
      l.children.some(
        (c) =>
          c.ppid === l.pid &&
          (windows ? /^creatoros-server\.exe$/i : /^next-server \(v[\d.]+\)$/).test(c.name),
      ),
    );
    if (windows) assert(l.children.some((c) => /^msedgewebview2\.exe$/i.test(c.name)));
    assert(rows.every((e) => e.phase === l.phase && e.at >= l.started && e.at <= l.exited));
    assert.equal(only(rows, "exit").data.reason, l.reason);
    assert.equal(rows.at(-1).kind, "exit");
    const windowsOpened = ofKind(rows, "window");
    const hydrated = ofKind(rows, "hydrated");
    const ready = ofKind(rows, "ready");
    assert(ready.length && ready.length === windowsOpened.length);
    assert.deepEqual(
      hydrated.map((e) => e.data.path),
      ready.map((e) => e.data.path),
    );
    assert.equal(ready[0].at - l.started, l.readyMs);
    for (const [i, { data: w }] of windowsOpened.entries()) {
      const page = ready[i].data;
      assert(windowsOpened[i].at <= hydrated[i].at && hydrated[i].at <= ready[i].at);
      assert(w.id === host.id && w.port === l.port && w.isolated && w.debug === business);
      assert.equal(w.os, windows ? "windows" : "macos");
      assert.equal(w.arch, windows ? "x86_64" : "aarch64");
      assert.equal(w.version, "1.2.0");
      assert.match(w.webview, /^\d+(\.\d+)+$/);
      assert(w.window.visible && w.window.width && w.window.height && !w.window.focused);
      assert(page.desktop && page.path === w.page && page.width && page.height);
      assert.match(page.engine, windows ? /Windows NT .* Edg\// : /Macintosh.*AppleWebKit\//);
      if (l.phase !== 9) assert.equal(page.visibility, "visible");
    }
    if (l.phase === 0 || l.phase === 9) {
      const a = only(rows, "activation").data;
      assert.equal(ready[0].data.path, "/activate");
      assert(a.hit && a.heading && a.form && parseFloat(a.fontSize) >= 14);
    }
    // 隔离账号组刻意未绑定抖音。只允许设置页这个引导态，并且必须有界面回执。
    const failures = l.signals.filter((s) => s.name.endsWith("_FAILED"));
    assert.equal(failures.length, (l.dispatch ?? []).length);
    for (const s of failures) assert.equal(s.name, "DISPATCH_FAILED");
    for (const op of l.dispatch ?? []) {
      assert.equal(l.phase, 2);
      assert.deepEqual(
        [op.operation, op.errorCode, op.errorName],
        ["ingestion.douyin.status", "AccountRequiredError", "AccountRequiredError"],
      );
      assert(only(rows, "journey-source").data.bindingGuide);
    }
  }
}

function checkLayouts(events) {
  const layouts = ofKind(events, "layout").map((r) => r.data);
  const sizes = ofKind(events, "native-size").map((r) => r.data);
  const pages = ["workspace", "assistant", "position"];
  const requested = [
    [1280, 800],
    [760, 480],
    [3440, 1440],
  ];
  const byPage = (page) =>
    page === "workspace" ? [requested[0], requested[1], [1920, 1080], [3440, 900], requested[2]] : requested;
  assert.deepEqual(
    layouts.map((r) => [r.page, r.requested.width, r.requested.height]),
    pages.flatMap((page) => byPage(page).map(([w, h]) => [page, w, h])),
  );
  assert.deepEqual(
    sizes.map((s) => [s.w, s.h]),
    pages.flatMap((page) => [...byPage(page), requested[0]]),
  );
  for (const s of sizes) {
    assert(s.visible && positive(s.scale) && !s.focused);
    near(s.width / s.scale, s.innerWidth);
    near(s.height / s.scale, s.innerHeight + s.chromeHeight);
    near(s.innerWidth, s.w);
    near(s.innerHeight, s.h);
  }
  for (const [i, r] of layouts.entries()) {
    const geom = sizes[i + pages.indexOf(r.page)];
    near(r.viewport.width, geom.innerWidth);
    near(r.viewport.height, geom.innerHeight);
    assert(positive(r.elapsedMs) && positive(r.viewport.dpr));
    const workspace = r.page === "workspace";
    assert(r.text.trim().length > 0);
    if (workspace) {
      near(r.shellWidth, geom.innerWidth);
      near(r.shellHeight, geom.innerHeight);
      const scale = Math.max(1, Math.min(1.5, 1 + (geom.innerWidth - 1440) / 4000, geom.innerHeight / 864));
      assert(Math.abs(r.body.zoom - scale) < 0.006);
      near(r.open.height, 44 * scale);
      near(r.title.fontSize, 18 * scale);
    }
    for (const control of workspace ? ["open", "title"] : ["input", "close", "history", "send", "newChat"]) {
      const c = r[control];
      assert(c.hits === 5 && c.clip >= 0 && c.clip <= 1 && c.width > 0 && c.height > 0 && c.fontSize > 0);
    }
    if (!workspace) {
      assert(r.draftRetained && r.input.width <= 1300 && r.messages.height >= 92);
      assert(r.input.fontSize >= 16);
    }
  }
  for (const page of pages.slice(1)) {
    const r = layouts.filter((l) => l.page === page);
    assert(r[2].input.fontSize > r[0].input.fontSize);
  }
  const actions = ofKind(events, "layout-action").map((e) => e.data);
  assert.deepEqual(
    actions.map((a) => a.action),
    ["open", "input", "clear", "close", "input", "clear", "close"],
  );
  assert.deepEqual(
    actions.map((a) => a.page),
    [...Array(4).fill("assistant"), ...Array(3).fill("position")],
  );
  assert(actions.every((a) => a.trusted === false && positive(a.elapsedMs)));
}

function checkRequests(rows, expected, elapsed) {
  assert.deepEqual(
    rows.map((r) => r.operation),
    expected,
  );
  let last = 0;
  for (const r of rows) {
    assert(!r.failed && !r.malformed && r.direct && r.post && r.status === 200);
    assert(Number.isFinite(r.startMs) && Number.isFinite(r.headersMs));
    assert(r.startMs >= last && r.startMs <= r.headersMs && r.headersMs <= elapsed);
    last = r.headersMs;
  }
}

function checkChat({ http, task }, resumed, limit) {
  checkRequests(http, resumed ? ["execution.tasks.command", "chat"] : ["chat"], limit);
  if (resumed) assert(http[0].resume);
  const chat = http.at(-1);
  assert(chat.stream && chat.intent === (resumed ? "observe" : "send"));
  assert.match(task, /^[0-9a-f]{16}$/);
  assert.equal(chat.task, task);
}

function checkBusiness(d, previous = false) {
  const { host, events, model, late } = d;
  const [init, first, last] = host.launches;
  assert.equal(only(events, "dev-fixture").pid, init.pid);
  assert.deepEqual(only(events, "dev-fixture").data, {
    licensed: true,
    signatureVerified: true,
    strictVerify: true,
  });
  assert.deepEqual(
    ofKind(events, "journey-home").map((e) => e.data.dashboard),
    [true, true],
  );
  assert.deepEqual(
    ofKind(events, "journey-group").map((e) => [e.pid, e.data.created, e.data.sameGroup]),
    [
      [first.pid, true, true],
      [last.pid, false, true],
    ],
  );
  const steps = ofKind(events, "journey-stage");
  assert.deepEqual(
    steps.map((e) => e.data.stage),
    [
      "creating",
      "layout",
      "pi-send",
      "paused",
      "history",
      "resume",
      "pi-1",
      "pi-2",
      "pi-3",
      "settings",
      "choosing",
      "codex",
      "codex-1",
      "codex-2",
      "codex-3",
      "complete",
    ],
  );
  const routing = ofKind(events, "journey-routing");
  assert.deepEqual(
    routing.map((e) => e.data.engine),
    ["pi", "pi", "pi", "pi", "codex", "codex"],
  );
  assert(routing.every((e) => e.data.status === "ready"));
  assert(positive(only(events, "journey-source").data.elapsedMs));
  const groups = ofKind(events, "journey-group");
  if (!previous) {
    assert.match(groups[0].data.witness, /^[0-9a-f]{12}$/);
    assert.equal(groups[0].data.witness, groups[1].data.witness);
    assert.deepEqual(d.transport, { requests: 10, finishedStreams: 7 });
    const sourceEvent = only(events, "journey-source").data;
    checkRequests(
      sourceEvent.http,
      ["settings.modelRouting.put", "settings.modelRouting.get"],
      sourceEvent.elapsedMs,
    );
    const changes = ofKind(events, "native-size")
      .filter((s) => s.phase === 2)
      .map((s) => s.data);
    assert.deepEqual(
      changes.map((s) => [s.w, s.h]),
      [
        [3440, 1440],
        [1280, 800],
      ],
    );
    for (const s of changes) {
      assert(s.visible && !s.focused && positive(s.scale));
      near(s.width / s.scale, s.innerWidth);
      near(s.height / s.scale, s.innerHeight + s.chromeHeight);
      near(s.innerWidth, s.w);
      near(s.innerHeight, s.h);
    }
    assert.equal(only(events, "layout-rail").pid, first.pid);
    assert.equal(only(events, "layout-menu").pid, last.pid);
    checkSurface(d);
  }
  const paused = only(events, "journey-paused"),
    restored = only(events, "journey-restored");
  const send = steps.find((e) => e.data.stage === "pi-send");
  // 跨进程的挂钟和性能时钟精度不同，预留不到两帧的取整差。
  const clockToleranceMs = 20;
  assert(send.pid === first.pid && positive(paused.data.pauseMs));
  assert(paused.data.pauseMs <= paused.at - send.at + clockToleranceMs);
  assert.equal(paused.pid, first.pid);
  assert.equal(restored.pid, last.pid);
  for (const { data } of [paused, restored]) {
    assert(data.sameTask && data.waitingUser && data.messages === 1 && data.attempt === 3);
    assert.deepEqual(data.requests, { pi: 3, codex: 0 });
  }
  const resume = steps.find((e) => e.data.stage === "resume");
  assert(restored.data.pastDueMs >= 1000 && restored.at <= resume.at);
  assert.deepEqual(model.errors, []);
  assert.equal(model.background, 0);
  assert.deepEqual([model.pi, model.codex], [7, 3]);
  assert.deepEqual(
    model.rows.map((r) => r.round),
    [1, 1, 1, 1, 2, 3, 4, 5, 6, 7],
  );
  assert.deepEqual(
    model.rows.map((r) => r.status),
    [429, 429, 429, 200, 200, 200, 200, 200, 200, 200],
  );
  for (const [i, r] of model.rows.entries()) {
    assert.equal(r.engine, i < 7 ? "pi" : "codex");
    assert.equal(r.attempt, i < 7 ? i + 1 : i - 6);
    assert.equal(r.model, i < 7 ? "local-retry-fixture" : "gpt-6.1-sol");
    assert(r.receivedAt <= r.firstAt && r.firstAt <= r.doneAt);
    assert.equal(r.retryAfter, [3, 1, 1][i] ?? 0);
    if (i < 3) {
      assert(send.at <= r.receivedAt && r.doneAt <= paused.at);
      assert(model.rows[i + 1].receivedAt >= r.firstAt + r.retryAfter * 1000);
    }
  }
  assert(model.rows[2].doneAt <= paused.at && resume.at <= model.rows[3].receivedAt);
  const turns = ofKind(events, "journey-turn");
  assert.equal(turns.length, 7);
  if (!previous) {
    checkChat(paused.data, false, paused.data.pauseMs);
    assert.equal(paused.data.task, restored.data.task);
    assert.equal(restored.data.task, turns[0].data.task);
    assert.equal(new Set(turns.map((t) => t.data.task)).size, 7);
  }
  for (const [i, e] of turns.entries()) {
    const t = e.data,
      r = model.rows[i + 3];
    assert.equal(e.pid, last.pid);
    assert.equal(t.engine, r.engine);
    assert.equal(t.action, i === 0 ? "resume" : "send");
    assert.equal(t.round, i < 4 ? i : i - 3);
    assert.deepEqual(t.requests, { pi: Math.min(i + 4, 7), codex: Math.max(0, i - 3) });
    assert(t.visible && t.sameTask && t.trusted === false && t.messages === 2);
    assert(positive(t.firstMs) && t.firstMs <= t.frameMs && t.frameMs <= t.doneMs);
    assert(t.clickedAt >= (i ? turns[i - 1].at : resume.at));
    assert(t.clickedAt <= r.receivedAt && r.doneAt <= e.at);
    assert(t.clickedAt + t.firstMs + clockToleranceMs >= r.firstAt);
    assert(t.clickedAt + t.doneMs + clockToleranceMs >= r.doneAt);
    assert(t.clickedAt + t.doneMs <= e.at + clockToleranceMs);
    if (!previous) {
      checkChat(t, i === 0, t.firstMs + clockToleranceMs);
      if (i) assert(t.clickedAt + t.http[0].startMs <= r.receivedAt + clockToleranceMs);
    }
  }
  assert.deepEqual(only(events, "journey-done").data, {
    distinctTurns: 7,
    requests: { pi: 7, codex: 3 },
    resumed: true,
  });
  assert(late.pid === last.pid && late.samples > 0);
  assert(late.children.some((c) => c.pid === last.pid));
  assert.deepEqual(late.remaining, []);
  if (!previous) {
    // 低频采样可能错过短进程。每轮至少一次要在实际发送期间追溯到这次启动的服务，
    // 排除设置页的版本查询和其他程序同时运行的 Codex。
    const workers = new Map(late.children.map((c) => [c.pid, c]));
    const witnessed = late.children.some((proc) => {
      if (!/^codex(?:\.exe)?$/i.test(proc.name)) return false;
      const worker = workers.get(proc.ppid);
      if (!worker || !/^creatoros-server(?:\.exe)?$/i.test(worker.name)) return false;
      const service = last.children.find((c) => c.pid === worker.ppid && c.ppid === last.pid);
      if (!service || !/^(?:creatoros-server\.exe|next-server \(v[\d.]+\))$/i.test(service.name)) return false;
      return turns.some(({ data: t }) =>
        t.engine === "codex" && proc.firstScan <= proc.lastScan &&
        proc.lastScan >= t.clickedAt && proc.firstScan <= t.clickedAt + t.doneMs + clockToleranceMs,
      );
    });
    assert(witnessed, "未在提交期间观察到来自当前客户端的 Codex 执行进程");
    checkLayouts(events.filter((e) => e.phase === 1));
  }
}

// 旧版没有网络阶段回执。沿用相同的时序、状态机与上游计数校验，保留观测差异。
export function checkBefore(d) {
  assert.equal(d.host.source, baseline);
  assert.equal(d.host.script, "2f66608cab172c2b0c84528e44adbf4ec99bcf0d117151dba5dcf7ca8ae1e237");
  assert(d.host.launches.every((l) => l.code === 0 && l.portClosed && l.remaining.length === 0));
  assert(!d.events.some((e) => e.kind === "failure"));
  checkBusiness(d, true);
}

export function checkReceipt(tag, d) {
  assert(
    [
      "mac-release",
      "mac-business",
      "windows-full",
      "windows-layered",
      "windows-release",
      "windows-business",
    ].includes(tag),
  );
  const windows = tag.startsWith("windows-"),
    business = tag.endsWith("-business");
  checkHost(
    d,
    windows,
    business,
    windows && tag !== "windows-full",
    ["windows-full", "windows-layered"].includes(tag) ? baseline : source,
  );
  if (business) checkBusiness(d);
  else assert.deepEqual(d.model, { pi: 0, codex: 0, errors: [], background: 0, rows: [] });
}

export function checkRepeat(first, repeat) {
  const platform = first.host.os === "win32" ? "windows" : "mac";
  checkReceipt(platform + "-business", first);
  checkReceipt(platform + "-business", repeat);
  assert(!first.host.reusedRuntime && repeat.host.reusedRuntime === true);
  for (const field of ["cpu", "build", "id", "exe", "sidecar", "script", "source", "lock"])
    assert.deepEqual(first.host[field], repeat.host[field], field);
  assert.deepEqual(first.runtime, repeat.runtime);
  assert(first.host.launches.at(-1).exited < repeat.host.launches[0].started);
  const group = (d) => ofKind(d.events, "journey-group")[0].data.witness;
  assert.notEqual(group(first), group(repeat));
  assert.notEqual(only(first.events, "journey-paused").data.task, only(repeat.events, "journey-paused").data.task);
}

function measure(d) {
  return ofKind(d.events, "journey-turn").map(({ data: t }, i) => {
    const row = d.model.rows[i + 3];
    return [t.engine, t.action, t.round, t.firstMs, t.frameMs, t.doneMs, row.receivedAt - t.clickedAt];
  });
}

function checkStatus(record, business, variant) {
  assert.equal(record.os, business.host.os);
  assert.equal(record.stamp, business.host.sidecar.sha);
  assert.equal(record.variant, variant);
  assert.equal(record.requests, 0);
  assert.deepEqual(
    record.rows.map((r) => r.index),
    [1, 2, 3],
  );
  for (const row of record.rows) {
    assert(row.ok && positive(row.readyMs) && row.readyMs <= row.resultMs);
    assert.deepEqual(
      row.timings.map((t) => t.method),
      [
        "version",
        "initialize",
        "config/read",
        "account/read",
        "model/list",
        "modelProvider/capabilities/read",
      ],
    );
    assert(row.timings.every((t) => Number.isFinite(t.ms) && t.ms >= 0 && t.ms <= row.resultMs));
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const data = {};
  for (const tag of [
    "mac-release",
    "mac-business",
    "windows-full",
    "windows-layered",
    "windows-release",
    "windows-business",
  ]) {
    const raw = load("data/" + tag + ".json");
    assert(
      !/(?:bearer |password|[\\/]Users[\\/]|(?:https?|file):\/\/|[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12})/i.test(
        raw.toString(),
      ),
    );
    const d = (data[tag] = JSON.parse(raw));
    checkReceipt(tag, d);
    console.log(
      tag,
      "启动毫秒",
      d.host.launches.map((l) => (l.phase === -1 ? l.durationMs : l.readyMs)),
    );
    if (tag.endsWith("-business"))
      console.log("引擎、动作、轮次、首段、帧确认、完成、上游到达毫秒", measure(d));
  }
  for (const platform of ["mac", "windows"]) {
    const r = data[platform + "-release"],
      b = data[platform + "-business"];
    const old = JSON.parse(load("before/" + platform + "-business.json"));
    checkBefore(old);
    assert.equal(old.host.cpu, b.host.cpu);
    assert.equal(old.host.build, b.host.build);
    assert.equal(old.host.lock, b.host.lock);
    assert.deepEqual(
      old.model.rows.map((e) => [e.engine, e.status, e.round]),
      b.model.rows.map((e) => [e.engine, e.status, e.round]),
    );
    for (const [dir, receipt] of [
      ["before", old],
      ["data", b],
    ]) {
      checkStatus(JSON.parse(load(dir + "/" + platform + "-status.json")), receipt, "installed");
      if (platform === "mac") checkStatus(JSON.parse(load(dir + "/mac-fresh.json")), receipt, "fresh");
    }
    assert.deepEqual(r.host.sidecar, b.host.sidecar);
    for (const field of ["cpu", "build", "id"]) assert.equal(r.host[field], b.host[field]);
    for (const field of ["entrySha", "serverSha", "stamp"]) assert.equal(r.runtime[field], b.runtime[field]);
    assert.equal(r.events[0].data.webview, b.events[0].data.webview);
    assert.notEqual(r.host.exe.sha, b.host.exe.sha);
    const repeat = JSON.parse(load("data/" + platform + "-repeat.json"));
    checkRepeat(b, repeat);
    console.log(platform, "复用安装，独立账号组复测", measure(repeat));
  }
  assert.equal(data["mac-business"].host.script, data["windows-business"].host.script);
  const original = JSON.parse(load("before/mac-release.json"));
  checkHost(original, false, false, false, baseline);
  assert.deepEqual(original.host.sidecar, JSON.parse(load("before/mac-business.json")).host.sidecar);
  const mf = JSON.parse(load("data/checksums.json"));
  for (const [path, sha] of Object.entries(mf)) {
    assert(/^(?:images|before|data)\/[a-z-]+\.(?:jpg|png|json)$/.test(path));
    assert.equal(hash(load(path)), sha, path);
  }
  for (const name of [...Object.keys(data), "mac-status", "windows-status", "mac-fresh", "mac-repeat", "windows-repeat"])
    assert(mf["data/" + name + ".json"]);
  for (const name of [
    "mac-status",
    "windows-status",
    "mac-fresh",
    "mac-business",
    "windows-business",
    "mac-release",
  ])
    assert(mf["before/" + name + ".json"]);
  for (const os of ["mac", "windows"])
    for (const scene of ["activation", "workspace", "assistant", "position", "menu", "reply"])
      assert(mf["images/" + os + "-" + scene + (os === "mac" ? ".jpg" : ".png")]);
  console.log("双端桌面两轮共 44 组窗口检查、4 次暂停及恢复、24 轮常规发送和退出回执一致。");
}
