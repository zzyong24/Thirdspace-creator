/** 仅重算隔离对照实验，不触发模型调用。 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const results = JSON.parse(
  readFileSync(
    process.argv[2] ?? new URL("./measurements.json", import.meta.url),
    "utf8",
  ),
);
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const round = (v, n = 3) => Number(v.toFixed(n));
function quantile(values, ratio = 0.5) {
  const x = [...values].sort((a, b) => a - b);
  assert(x.length && x.every(Number.isFinite));
  return ratio === 0.5
    ? (x[(x.length - 1) >> 1] + x[x.length >> 1]) / 2
    : x[Math.ceil(x.length * ratio) - 1];
}
const stats = (xs) => [0.5, 0.95].map((p) => round(quantile(xs, p), 6));
const groups = (data, keys) =>
  Object.fromEntries(keys.map((k) => [k, stats(data.map((r) => r[k]))]));
const rows = (doc) =>
  doc.rows.map((values) => {
    assert.equal(doc.columns.length, values.length);
    return Object.fromEntries(doc.columns.map((key, i) => [key, values[i]]));
  });
const out = {};
for (const phase of ["before", "after"]) {
  const sample = results[phase];
  const summary = (out[phase] = {});
  for (const key of [
    "formal",
    "positioning",
    ...(sample.frames ? ["frames"] : []),
  ]) {
    const positioning = key === "positioning",
      frames = key === "frames",
      blocks = sample[key];
    assert.equal(blocks.length, 10);
    const visits = blocks.flatMap((block) => {
      assert.equal(block.timings.length, 11);
      if (positioning) assert.equal(block.distinct, 11);
      assert.equal(block.requests, block.verified);
      assert.equal(block.verified, 11);
      assert(
        block.timings.every(
          (t) =>
            t.trusted &&
            t.posts === 1 &&
            t.frame >= t.first &&
            t.first > t.headers &&
            t.headers > 0,
        ),
      );
      return block.timings.slice(1);
    });
    summary[key] = {
      warm: groups(visits, [
        "headers",
        "first",
        "frame",
        "streamEnd",
        "pageTaskMs",
        "bytes",
        "toUpstream",
        "upstreamMs",
        "afterUpstream",
        ...(positioning || frames
          ? ["pageScriptMs", "pageLayoutMs", "pageStyleMs", "longMaxMs"]
          : []),
        ...(frames ? ["clickFrameMs", "maxIntervalMs"] : []),
      ]),
      cold: stats(blocks.map((b) => b.timings[0].first)),
      warmPerBlock: blocks.map(
        (b) => stats(b.timings.slice(1).map((t) => t.first))[0],
      ),
      overTwoSeconds: visits.filter((t) => t.first > 2000).length,
      warmCount: visits.length,
      ...(positioning || frames
        ? { withLongTasks: visits.filter((t) => t.longCount > 0).length }
        : {}),
      verified: sum(blocks.map((b) => b.verified)),
    };
    if (frames) {
      assert(
        visits.every(
          (t) =>
            t.intervals > 0 && t.gapsOver50 >= 0 && t.gapsOver50 <= t.intervals,
        ),
      );
      summary[key].frames = {
        total: sum(visits.map((t) => t.intervals)),
        over50: sum(visits.map((t) => t.gapsOver50)),
        count: visits.filter((t) => t.gapsOver50 > 0).length,
        worstMs: Math.max(...visits.map((t) => t.maxIntervalMs)),
        largestPageTask: visits
          .slice()
          .sort((x, y) => y.pageTaskMs - x.pageTaskMs)[0],
      };
    }
  }
  const newVersion = phase === "after";
  summary.authorization = sample.authorization.map(({ status, run }) => {
    assert.equal(run.requests, 1);
    assert(run.trusted && run.stopped.posts === 1 && run.reloaded.posts === 0);
    for (const frame of [run.stopped, run.reloaded]) {
      assert(
        frame.stopped &&
          !frame.retry &&
          !frame.automatic &&
          !frame.hasAnswer &&
          frame.prompts === 1,
      );
      if (newVersion)
        assert(
          frame.settings && frame.task && frame.text.includes(String(status)),
        );
      assert(!frame.text?.includes("local-auth-probe-denied"));
    }
    return {
      status,
      requests: run.requests,
      retainedSettings: run.reloaded.settings,
      retainedReason: !!run.reloaded.text?.includes(String(status)),
    };
  });
  const pages = [
    ...sample.formal,
    ...sample.positioning,
    ...(sample.frames ?? []),
    ...sample.authorization.map((x) => x.run),
    sample.fault,
    sample.reload,
    sample.stop,
    ...(newVersion ? [results.reloadStop] : []),
  ];
  for (const page of pages) {
    const codes = page.setupResponses;
    assert.deepEqual(codes, codes.length === 1 ? [200] : [404, 200]);
  }
  summary.setup = {
    launches: pages.length,
    initial404: pages.filter((p) => p.setupResponses[0] === 404).length,
  };
  const { fault } = sample;
  assert(
    fault.trusted &&
      fault.stopped.posts === 1 &&
      fault.reloaded.posts === 0 &&
      fault.reloaded.prompts === 1,
  );
  const protectedRun = phase === "before";
  assert.equal(fault.requests, protectedRun ? 5 : 4);
  assert.deepEqual(
    fault.toolOutputs,
    protectedRun ? [0, 0, 0, 0, 0] : [0, 1, 2, 3],
  );
  assert.deepEqual(
    fault.clientFailures,
    protectedRun ? [0, 1, 2, 3, 4] : [0, 0, 0, 0],
  );
  if (!protectedRun)
    for (const state of [fault.stopped, fault.reloaded]) {
      assert(state.hasNotice && state.task && state.stopped && !state.retry);
    }
  summary.fault = {
    requests: fault.requests,
    invalidReceipts: fault.toolOutputs.at(-1),
    unclassified: fault.clientFailures.at(-1),
    reloadPosts: fault.reloaded.posts,
    retainedNotice: fault.reloaded.hasNotice,
  };
  for (const scenario of ["stop", "reload"]) {
    const run = sample[scenario],
      resume = scenario === "reload",
      observing = resume && phase === "after";
    assert(run.trusted && run.start.stop && run.requests === 1);
    assert.equal(run.held.stop, observing);
    assert.equal(run.ended.posts, resume && !observing ? 0 : 1);
    assert.equal(run.reopened.posts, 0);
    for (const state of [run.ended, run.reopened]) {
      const answered = resume && (observing || state === run.reopened);
      assert(state.group && state.prompts === 1 && !state.stop);
      assert.equal(state.replies, answered ? 1 : 0);
      assert.equal(state.correct, answered);
    }
    if (!resume) assert(run.closed);
    summary[scenario] = {
      requests: run.requests,
      reattached: run.held.stop,
      after: run.ended.replies,
      reopened: run.reopened.replies,
    };
  }
  summary.feed = {};
  for (const count of [1, 6, 24]) {
    const data = rows(sample.feed).filter((r) => r.count === count);
    assert.equal(data.length, 40);
    summary.feed[count] = {
      payloadBytes: data[0].payloadBytes,
      ms: stats(data.map((r) => r.ms)),
    };
  }
  const a = sample.access;
  assert(
    a.items === 500 &&
      a.inOrder === 500 &&
      a.count === 500 &&
      a.search &&
      a.rows === 500 &&
      a.match === "第243条",
  );
  assert.equal(Object.keys(a.markdown).length, 5);
  assert.deepEqual(a.markdown, results.before.access.markdown);
  const { memory, ...access } = a;
  assert.equal(memory.length, 5);
  const same = memory.filter(
    ({ start, open, closed }) =>
      start.documents === open.documents &&
      start.documents === closed.documents,
  );
  assert(same.length >= 3);
  summary.access = {
    ...access,
    sameDocument: same.length,
    growMiB: stats(
      same.map(({ start, open }) => (open.usedSize - start.usedSize) / 2 ** 20),
    ),
    afterCloseMiB: stats(
      same.map(
        ({ start, closed }) => (closed.usedSize - start.usedSize) / 2 ** 20,
      ),
    ),
    elements: stats(same.map(({ start, open }) => open.nodes - start.nodes)),
    onClose: stats(same.map(({ start, closed }) => closed.nodes - start.nodes)),
  };
  const leases = rows(sample.lease);
  summary.lease = {};
  for (const c of [1, 128, 640])
    for (const mode of ["admission", "settlement"])
      for (const check of [true, false]) {
        const values = leases.filter(
          (s) => s.count === c && s.mode === mode && s.checkOnly === check,
        );
        assert.equal(values.length, 40);
        summary.lease[
          [values[0].bytes, mode, check ? "check" : "withTask"].join("-")
        ] = stats(values.map((s) => s.ms));
      }
  for (const engine of ["pi", "codex"]) {
    const sets = sample[engine];
    assert.equal(sets.length, 4);
    const all = sets.flatMap((run) => {
      assert.equal(run.verified, 26);
      const data = run.samples.flatMap(rows);
      assert.equal(data.length, run.verified);
      return data;
    });
    assert(
      all.every(
        (r) =>
          r.first >= r.dom &&
          r.raf >= r.first &&
          r.raf2 >= r.raf &&
          r.maxLong >= 0,
      ),
    );
    assert.deepEqual(
      all.map((r) => r.offset),
      results.before[engine]
        .flatMap((run) => run.samples.flatMap(rows))
        .map((r) => r.offset),
    );
    const warm = all.filter((r) => r.offset >= 0);
    assert.equal(warm.length, 100);
    const service = rows(sample.service[engine]).filter((r) => r.offset >= 0);
    assert.equal(service.length, 30);
    assert(
      service.every(
        (r) => r.requests === 1 && r.ledger === 1 && r.messages === 2,
      ),
    );
    summary[engine] = {
      warm: groups(warm, ["sent", "headers", "first", "raf2", "done"]),
      cold: all.filter((r) => r.offset < 0).map((r) => r.first),
      slow: warm.filter((r) => r.maxLong > 0).length,
      service: groups(service, [
        "submitMs",
        "claimMs",
        "toProviderMs",
        "bodyDeliveryMs",
        "firstTextMs",
        "doneMs",
        "transactions",
        "parentCpuMs",
        "parentRssMiB",
      ]),
    };
  }
  function atFixedRate(record, engine, count) {
    const { period, snapshots } = record;
    assert.equal(record.engine, engine);
    const requests = rows(record);
    assert.equal(requests.length, count + 1);
    assert.equal(snapshots.length, count + 2);
    assert(
      requests.every(
        (r) => r.requests === 1 && r.ledger === 1 && r.messages === 2,
      ),
    );
    const drift = requests
      .slice(1)
      .map((r, i) => Math.abs(r.submittedAtMs - i * period));
    assert(Math.max(...drift) < 150);
    const first = snapshots.at(0),
      last = snapshots.at(-1),
      observed = snapshots.slice(1, -1);
    assert(first.stage === "start" && last.stage === "final");
    assert(Math.abs(last.elapsed - count * period) < 250);
    assert(
      observed.every(
        (s, i) =>
          s.stage === i + 1 && Math.abs(s.elapsed - (i + 1) * period) < 150,
      ),
    );
    return {
      duration: last.elapsed,
      drift: Math.max(...drift),
      firstMs: stats(requests.slice(1).map((r) => r.firstTextMs)),
      cpuMs: round(last.userMs + last.systemMs),
      samples: groups(observed, ["rssMiB", "heapMiB", "externalMiB", "timers"]),
      collected: [first.rssMiB, last.rssMiB],
      heap: [first.heapMiB, last.heapMiB],
      peakMiB: last.maxMiB,
      reads: last.fsRead - first.fsRead,
      writes: last.fsWrite - first.fsWrite,
    };
  }
  summary.steady = sample.steady.map((record) =>
    atFixedRate(record, "codex", 30),
  );
  if (sample.soak) {
    summary.soak = {};
    for (const engine of ["pi", "codex"]) {
      const d = sample.soak[engine];
      assert.equal(d.timing.period, 4000);
      assert.deepEqual(d.treeColumns, ["elapsedMs", "processes", "sumRssMiB"]);
      const snapshots = d.tree;
      assert(
        snapshots.length > 1000 &&
          snapshots.every(
            ([time, n, size], i) =>
              (!i || snapshots[i - 1][0] < time) && n >= 1 && size >= 0,
          ),
      );
      const peakProcesses = Math.max(...snapshots.map((r) => r[1]));
      assert(peakProcesses >= (engine === "codex" ? 3 : 2));
      const cpu = d.userSeconds + d.systemSeconds;
      const rss = snapshots.map((r) => r[2]);
      const first = rows(d.timing)
        .slice(1)
        .map((r) => r.firstTextMs);
      summary.soak[engine] = {
        ...atFixedRate(d.timing, engine, 180),
        time: d.elapsedSeconds,
        totalCpuSeconds: round(cpu),
        msPerSuccessIncludingStartup: round(
          (1000 * cpu) / d.timing.rows.length,
        ),
        readings: rss.length,
        treeMiB: stats(rss),
        peakTreeMiB: Math.max(...rss),
        peakProcesses,
        blocks: [d.fsBlockIn, d.fsBlockOut],
        first30: stats(first.slice(0, 30)),
        last30: stats(first.slice(-30)),
      };
    }
  }
  assert.equal(sample.queue.rows.length, 13);
  summary.queue = groups(rows(sample.queue), ["waitMs"]);
  summary.read = Object.fromEntries(
    [2130, 354306, 2072682].map((bytes) => {
      const values = rows(sample.stream)
        .filter((s) => s.bytes === bytes)
        .map((s) => s.readMs);
      assert.equal(values.length, 102);
      return [bytes, stats(values)];
    }),
  );
  const schema = sample.schema;
  summary.local = Object.fromEntries(
    Object.entries(schema.local).map(([k, v]) => [k, stats(v)]),
  );
  for (const mode of ["format", "empty"]) {
    const all = schema.network.filter((x) => x.mode === mode);
    assert.equal(all.length, 6);
    assert(
      all.every(
        (x) =>
          x.requests === x.settled &&
          x.saved === 0 &&
          x.reason ===
            (phase === "before" ? "probe_limit" : "STRUCTURED_OUTPUT_INVALID"),
      ),
    );
    const measured = all.filter((x) => !x.warmup);
    assert.equal(measured.length, 5);
    assert(
      all.every(
        (x) =>
          x.requests === (phase === "before" ? 10 : mode === "format" ? 3 : 2),
      ),
    );
    summary[mode] = {
      ...groups(measured, ["requests", "ms", "bytes"]),
      total: sum(measured.map((x) => x.requests)),
    };
  }
  assert.equal(sample.richwork.length, 5);
  assert(
    sample.richwork.every(
      (round) =>
        round.ime > 0 &&
        round.keyboard.keys.length === 32 &&
        round.drag.length === 2 &&
        (phase === "before" || round.scroll.keptTop),
    ),
  );
  summary.richwork = {
    workMs: groups(
      sample.richwork.map((trial) => trial.workMs),
      ["open", "type", "scroll", "resize", "total"],
    ),
    keyboardMs: stats(sample.richwork.flatMap((trial) => trial.keyboard.keys)),
    keyFrame: stats(sample.richwork.flatMap((trial) => trial.keyboard.raf)),
    kept: sample.richwork.filter((row) => row.scroll.keptTop).length,
    dragSlow: sample.richwork
      .flatMap((r) => r.drag)
      .filter((r) => r.long.length > 0).length,
  };
  const rich = sample.rich.flatMap(rows).filter((r) => r.messages === 500);
  assert.equal(rich.length, 30);
  assert(rich.every((r) => Math.abs(r.bottom) <= 3));
  summary.rich = {
    ...groups(rich, [
      "interactive",
      "latest",
      "nextFrame",
      "allReadyFrame",
      "longMax",
    ]),
    slow: rich.filter((r) => r.longCount).length,
    tasksMs: round(
      sum(sample.rich.map((s) => s.end.TaskDuration - s.start.TaskDuration)) *
        1000,
    ),
  };
  for (const width of [1728, 3440]) {
    const captures = sample.ui.filter((v) => v.width === width && v.rows);
    const ui = captures.flatMap(rows);
    const viewport = (summary[width] = {});
    for (const n of [10, 100, 500]) {
      const opens = ui.filter((v) => v.messages === n);
      assert.equal(opens.length, 30);
      assert(opens.every((x) => Math.abs(x.bottom) <= 3));
      const action = sample.ui.find((v) => v.width === width && v.n === n);
      assert.equal(action.keyboard.keys.length, 32);
      assert(action.ime > 0);
      if (phase === "after") assert(action.scroll.keptTop);
      viewport[n] = {
        ...groups(opens, [
          "interactive",
          "latest",
          "nextFrame",
          "richAfterFrame",
          "allReadyFrame",
          "longMax",
          "longMs",
        ]),
        slow: opens.filter((x) => x.longCount).length,
        kept: action.scroll.keptTop,
        workMs: Object.fromEntries(
          Object.entries(action.workMs).map(([k, v]) => [k, round(v, 2)]),
        ),
        keys: stats(action.keyboard.keys),
        keyFrame: stats(action.keyboard.raf),
        dragSlow: action.drag.filter((r) => r.long.length).length,
        scrollFrames: stats(action.scroll.durations),
      };
    }
    assert.equal(captures.length, 5);
    viewport.tasksMs = round(
      sum(captures.map((s) => s.end.TaskDuration - s.start.TaskDuration)) *
        1000,
    );
    viewport.retainedMiB = stats(
      captures.map((s) => s.retained.JSHeapUsedSize / 2 ** 20),
    );
    const wheels = sample.wheel
      .filter((v) => v.width === width)
      .map((v) => v.wheel);
    assert(
      wheels.length >= 6 &&
        wheels.every(
          (v) => v.steps === 72 && v.events === 72 && v.top === 8064,
        ),
    );
    const frames = wheels.flatMap((v) => v.frames);
    viewport.wheel = {
      ms: stats(frames),
      slow: wheels.flatMap((v) => v.long).length,
      frames: frames.length,
      over16: frames.filter((ms) => ms > 1000 / 60).length,
    };
  }
  const i = phase === "before" ? 0 : 1;
  const data = results.ready
    .find((r) => r.kind === "ready-diagnostic")
    .pairs.map((pair) => pair[i]);
  assert.equal(data.length, 8);
  assert.equal(
    results.ready.find((r) => r.kind === "ready-ms").pairs.length,
    24,
  );
  if (phase === "after") assert(data.every((x) => !x.browserLoaded));
  summary.worker = {
    browserLoaded: data.filter((x) => x.browserLoaded).length,
    ready: stats(
      results.ready
        .find((r) => r.kind === "ready-ms")
        .pairs.map((pair) => pair[i]),
    ),
    ...groups(data, ["cpuMs", "rssMiB", "modules"]),
  };
}
const stopAgain = results.reloadStop;
assert(
  stopAgain.trusted &&
    stopAgain.closed &&
    stopAgain.requests === 1 &&
    !stopAgain.held.stop,
);
assert(
  [stopAgain.ended, stopAgain.reopened].every(
    (r) => r.group && r.prompts === 1 && !r.replies && !r.stop,
  ),
);
assert.equal(stopAgain.ended.posts, 1);
assert.equal(stopAgain.reopened.posts, 0);
out.reloadStop = {
  requests: stopAgain.requests,
  closed: stopAgain.closed,
  replies: stopAgain.reopened.replies,
};
assert.equal(results.strict.length, 2);
const [{ templates }, { wire }] = results.strict;
assert.equal(wire.length, 2);
assert(wire[0].format === null && wire[0].repeated);
assert(
  wire[1].format?.type === "json_schema" &&
    wire[1].format.strict &&
    !wire[1].repeated,
);
out.strict = {
  eligible: templates.native.length,
  frozen: templates.frozen.length,
  total: templates.all,
  without: templates.other,
};
// 配对重采样以独立启动的进程为单位，保留同一进程内的时序和对应的测试输入。
// 每个条目为 [改前/改后, 单侧 95% 下界]。仅描述本机、固定上游下的波动。
function pairedSpeed(name) {
  const blocks = (phase) =>
    results[phase][name].map((s) =>
      (name === "formal" || name === "positioning"
        ? s.timings.slice(1)
        : s.samples.flatMap(rows).filter((r) => r.offset >= 0)
      ).map((r) => r.first),
    );
  const before = blocks("before"),
    after = blocks("after");
  const ids = before.map((_, i) => i);
  assert.deepEqual(
    before.map((b) => b.length),
    after.map((b) => b.length),
  );
  const speed = (indices) => {
    const oldStats = stats(indices.flatMap((i) => before[i]));
    const newStats = stats(indices.flatMap((i) => after[i]));
    return oldStats.map((v, i) => v / newStats[i]);
  };
  let seed = 1497;
  const samples = Array.from({ length: 10000 }, () =>
    speed(
      ids.map(() => {
        seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
        return Math.floor((seed / 2 ** 32) * ids.length);
      }),
    ),
  );
  const [p50, p95] = speed(ids).map((ratio, i) => [
    round(ratio),
    round(
      quantile(
        samples.map((s) => s[i]),
        0.05,
      ),
    ),
  ]);
  return { blocks: ids.length, p50, p95 };
}
out.setupFailures = results.setupFailures;
out.paired = Object.fromEntries(
  ["formal", "positioning", "pi", "codex"].map((name) => [
    name,
    pairedSpeed(name),
  ]),
);
console.log(JSON.stringify(out, null, 2));
