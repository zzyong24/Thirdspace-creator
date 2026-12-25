// 只读取已脱敏的测量记录。用本机零依赖 Node 重算，逐项断言后导出离线报告。
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";

const read = (name) => JSON.parse(readFileSync(new URL(name, import.meta.url), "utf8"));
const base = read("../t1497/measurements.json");
const data = read("measurements.json");
const select = (rows, key) => rows.map((r) => r[key]);
const med = (v) => {
  assert.ok(v.length && v.every(Number.isFinite));
  const r = [...v].sort((a, b) => a - b),
    n = r.length;
  return +((r[(n - 1) >> 1] + r[n >> 1]) / 2).toFixed(8);
};
const rollup = {
  build: data.commit.slice(0, 9),
  prior: {},
  timing: {},
  workers: {},
  schema: {},
  scale: [],
  routes: {},
  checks: {},
};
function verifyClick(t) {
  assert.ok(t.trusted && t.posts === 1 && t.first > t.headers && t.frame >= t.first);
}
for (const kind of ["assistant", "positioning"]) {
  rollup.prior[kind] = ["before", "after"].map((phase) => {
    const records = base[phase][kind === "assistant" ? "formal" : "positioning"];
    const warm = records.flatMap((r) => {
      assert.equal(r.requests, 11);
      assert.equal(r.verified, 11);
      r.timings.forEach(verifyClick);
      return r.timings.slice(1);
    });
    assert.equal(warm.length, 100);
    return {
      n: warm.length,
      first: med(select(warm, "first")),
      sub2: warm.filter((t) => t.first < 2000).length,
    };
  });
}
for (const [k, a] of Object.entries(data.clicks)) {
  assert.equal(k, [a.platform, a.build, a.kind].join("-"));
  assert.equal(a.timings.length, 11);
  assert.equal(a.verified, 11);
  if (a.kind === "positioning") assert.equal(a.distinct, 11);
  assert.equal(a.requests, 11);
  a.timings.forEach(verifyClick);
  const warm = a.timings.slice(1);
  const keys = ["headers", "first", "frame", "streamEnd", "clickFrameMs"];
  rollup.timing[k] = {
    n: warm.length,
    initial: a.timings[0].first,
    ...Object.fromEntries(keys.map((key) => [key, med(select(warm, key))])),
    max: Math.max(...select(warm, "first")),
    tail: med(warm.map((t) => t.first - t.streamEnd)),
    sub2: warm.filter((t) => t.first < 2000).length,
    gaps: a.timings.reduce((p, t) => p + t.gapsOver50, 0),
    long: a.timings.reduce((p, t) => p + t.longCount, 0),
    samples: select(warm, "first"),
  };
}
for (const platform of ["mac", "windows"]) {
  const b = data.workers[platform];
  assert.equal(b.workers.length, 9);
  assert.equal(b.value.length, 2);
  for (const e of b.value) {
    assert.equal(e.rows.length, 31);
    for (const r of e.rows) {
      assert.equal(e.columns.length, r.length);
      for (const [k, n] of Object.entries({ requests: 1, ledger: 1, messages: 2 }))
        assert.equal(r[e.columns.indexOf(k)], n);
    }
    const t = e.rows.map((r) => r[e.columns.indexOf("firstTextMs")]);
    rollup.workers[platform + "-" + e.engine] = {
      initial: t[0],
      median: med(t.slice(1)),
      p95: t.slice(1).sort((a, b) => a - b)[28],
    };
  }
  const x = data.schema[platform];
  const q = (rollup.schema[platform] = Object.fromEntries(
    Object.entries(x.local).map(([k, v]) => [k, med(v)]),
  ));
  for (const [mode, limit] of Object.entries({ format: 3, empty: 2 })) {
    const r = x.network.filter((t) => t.mode === mode);
    assert.equal(r.length, 6);
    assert.ok(
      r.every(
        (t) =>
          t.settled === limit &&
          t.requests === limit &&
          t.saved === 0 &&
          t.reason === "STRUCTURED_OUTPUT_INVALID",
      ),
    );
    q[mode] = r.length * limit;
  }
  const prefix = platform === "mac" ? "" : "windows-";
  const pages = read("../t1498/" + prefix + "page-layout.json");
  assert.equal(new Set(pages.map((r) => r.path)).size, 18);
  assert.equal(new Set(pages.map((r) => JSON.stringify(r.screen))).size, 7);
  assert.equal(new Set(pages.map((r) => JSON.stringify([r.path, r.screen]))).size, 126);
  assert.ok(
    pages.every((r) => r.url === r.path && !r.errors.length && !r.clipped.length && r.overflow <= 1),
  );
  rollup.routes[platform] = pages.length;
  const p = read("../t1498/" + prefix + "project.json");
  assert.ok(
    p.edit.length === 24 && p.reloaded && p.sameProject && p.article && p.shrink && p.reopen && p.restore,
  );
  assert.equal(p.chat.length, 12);
  assert.ok(p.chat.every((r) => r.visible && r.overlap <= 1 && r.bottom <= r.height));
  assert.deepEqual(p.drag, { expected: 150, actual: 150 });
  const appearance = read("../t1498/" + prefix + "appearance.json");
  assert.ok(appearance.length === 6 && appearance.every((t) => t.fits && t.onTop && !t.overflow));
  for (const id of [1498, 1499]) {
    const rows = read(
      "../t" + id + "/" + (platform === "mac" ? "visible-copy" : "windows-service") + ".json",
    ).captures;
    assert.ok(rows.every((r) => !r.errors.length));
    rollup.checks[platform + "-" + id] = rows.length;
    assert.equal(rows.length, id === 1498 ? 21 : 5);
    if (id !== 1498) continue;
    const samples = [
      ...new Map(
        rows
          .filter((t) => t.bodyFont)
          .map((t) => [
            JSON.stringify(t.viewport),
            {
              ...t.viewport,
              dpr: t.dpr,
              zoom: t.zoom,
              body: t.bodyFont,
              title: t.titleFont,
              input:
                rows.find(
                  (a) =>
                    a.panel &&
                    a.viewport.width === t.viewport.width &&
                    a.viewport.height === t.viewport.height,
                )?.font ?? null,
            },
          ]),
      ).values(),
    ].sort((a, b) => a.width - b.width || a.height - b.height);
    if (platform === "mac") rollup.scale = samples;
    else assert.deepEqual(samples, rollup.scale);
  }
}
// 同一运行时的错误场景与安装后探针，与开发环境的计时分开核算。
const faults = read("faults.json");
assert.equal(faults.runtime, data.commit);
const journeys = faults.macFaultJourneys;
for (const kind of ["auth-fault401", "auth-fault403", "schema-fault"]) {
  const test = journeys[kind];
  assert.equal(test.requests, kind === "schema-fault" ? 4 : 1);
  assert.ok(test.trusted && test.stopped.posts === 1 && test.reloaded.posts === 0);
  assert.equal(test.reloaded.text, test.stopped.text);
  for (const state of [test.stopped, test.reloaded]) {
    assert.ok(state.task && state.stopped && state.tasksLink && !state.retry);
    if (kind !== "schema-fault") assert.ok(!state.automatic && state.text.includes(kind.slice(-3)));
  }
}
assert.deepEqual(journeys["schema-fault"].toolOutputs, [0, 1, 2, 3]);
for (const kind of ["reload", "stop", "reload-stop"]) {
  const test = journeys[kind];
  const reply = kind === "reload";
  assert.ok(test.trusted && test.requests === 1 && test.closed === !reply);
  assert.equal(test.ended.prompts, 1);
  assert.equal(test.ended.replies, Number(reply));
  assert.ok(test.ended.group && test.ended.correct === reply && !test.ended.retry);
}
for (const platform of ["mac", "windows"]) {
  const { duringHttp, afterHttp, click } = faults.installedReadinessDuringReply[platform];
  assert.deepEqual([duringHttp, afterHttp], [409, 204]);
  assert.equal(click.verified, 1);
  verifyClick(click.timings[0]);
}
for (const platform of ["mac", "windows", "windowsFull"]) {
  const installed = faults.installedWorkers[platform];
  assert.equal(installed.workers.length, 9);
  assert.deepEqual(installed.value.map((e) => e.engine).sort(), ["codex", "pi"]);
  for (const { columns, rows } of installed.value) {
    assert.equal(rows.length, 1);
    assert.deepEqual(
      ["requests", "ledger", "messages"].map((k) => rows[0][columns.indexOf(k)]),
      [1, 1, 2],
    );
  }
}
const f = data.toolFailure;
assert.deepEqual(f.toolOutputs, [0, 1, 2, 3]);
assert.ok(f.requests === 4 && f.stopped.stopped && !f.reloaded.posts && f.reloaded.stopped);
assert.ok(Object.keys(rollup.timing).length >= 8);
const editor = read("../t1498/native-layout.json");
assert.equal(editor.length, 24);
for (const kind of ["design", "video"]) {
  const a = editor.filter((t) => t.kind === kind);
  assert.equal(a.length, 6);
  assert.equal(new Set(a.map((t) => t.hash)).size, 1);
  assert.ok(
    a.every((t) =>
      t.areas.every(
        ([zoom, width, view, height]) => zoom === 1 && Math.abs(width - view) <= 2 && height > 0,
      ),
    ),
  );
}
const source = readFileSync(new URL("results.html", import.meta.url), "utf8");
const section = /(<script type="application\/json" id="measurements">)[^]*?(<\/script>)/;
assert.ok(section.test(source));
const html = source.replace(
  section,
  (_, open, close) => open + JSON.stringify(rollup).replaceAll("<", "\\u003c") + close,
);
if (process.argv.includes("--write")) {
  writeFileSync(new URL("results.html", import.meta.url), html);
} else assert.equal(html, readFileSync(new URL("results.html", import.meta.url), "utf8"));
console.log("首段、重试、鉴权、刷新、停止、安装后任务、两端页面、主题、编导栏和编辑器核对通过");
console.table(Object.fromEntries(Object.entries(rollup.timing).map(([k, { samples, ...r }]) => [k, r])));
