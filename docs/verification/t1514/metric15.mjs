import assert from "node:assert/strict";
export function median(v) {
  if (!v.length) return null;
  assert(v.every((x) => Number.isFinite(x)));
  const a = [...v].sort((x, y) => x - y);
  return +((a[(a.length - 1) >> 1] + a[a.length >> 1]) / 2).toFixed(2);
}
export function compare(batches, os, stage) {
  const setup = [],
    change = [],
    first = [],
    all = { setup: [], candidate: [] },
    failures = [],
    lifetime = {};
  for (const b of batches) {
    assert.equal(b.os, os);
    assert.equal(b.node, "v25.9.0");
    assert.equal(b.codex, "0.159.3");
    assert(b.mode === "--local" || b.mode === "--reverse");
    assert.equal(b.bundle, stage.bundle);
    assert.equal(b.probe, stage.probe ?? "");
    assert(b.rows.length > 0 && b.rows.length <= 20);
    b.rows.forEach((x, i) => {
      assert.equal(x.round, 1 + (i >> 1));
      assert(x.starts > 0 && x.starts === x.closed && x.checks === x.checkClosed);
      assert.equal(
        x.version,
        ((x.round % 2 === 1) === (b.mode === "--local")) === (i % 2 === 0) ? "setup" : "candidate",
      );
      assert(x.direct <= x.checks && x.checks <= 1 && x.direct === x.applied);
      if (x.version === "setup" || os !== "win32" || x.round === 1) assert.equal(x.checks, 0);
      if (x.direct) assert(x.checkExit === 0 && x.starts === 2 && x.checkMs > 0);
      all[x.version].push(x);
      if (!x.ok) {
        failures.push(x);
        assert.equal(i, b.rows.length - 1);
        assert.equal(x.error, "CODEX_RPC_REJECTED");
        assert.deepEqual(
          x.failures.map((f) => [f.method, f.code]),
          [
            ["account/read", -32603],
            ["account/read", -32603],
          ],
        );
        assert.equal(x.account.length, 0);
      } else {
        assert(
          x.routed &&
            x.verified >= x.ready &&
            x.ready >= x.preAccount &&
            x.preAccount > 0 &&
            x.account.length === 1 &&
            x.thread > 0,
        );
        assert((x.failures?.length ?? 0) <= 1);
      }
    });
    assert(b.rows.length === 20 || b.rows.at(-1).ok === false);
    for (let i = 0; i < b.rows.length; i += 2) {
      const p = b.rows.slice(i, i + 2);
      if (p.length < 2 || !p.every((x) => x.ok)) continue;
      const sorted = ["setup", "candidate"].map((v) => p.find((x) => x.version === v));
      if (!i) {
        first.push(sorted.map((x) => x.verified));
        continue;
      }
      setup.push(sorted[0]);
      change.push(sorted[1]);
    }
  }
  const matrix = {};
  for (const k of ["preAccount", "account", "ready", "thread", "verified", "total"]) {
    const read = (r) => (k === "account" ? +(r.ready - r.preAccount).toFixed(2) : r[k]);
    const base = setup.map(read),
      candidate = change.map(read);
    const gain = base.map((v, i) => v - candidate[i]);
    matrix[k] = {
      old: median(base),
      new: median(candidate),
      oldMax: Math.max(...base),
      newMax: Math.max(...candidate),
      paired: median(gain),
      faster: gain.filter((x) => x > 0).length,
      base,
      candidate,
    };
  }
  for (const [k, a] of Object.entries(all)) {
    lifetime[k] = {
      attempts: a.length,
      ok: a.filter((x) => x.ok).length,
      reReads: a.filter((x) => x.failures?.length > 0).length,
      direct: a.filter((x) => x.direct > 0).length,
      closed: a.reduce((n, x) => n + x.closed, 0),
      time: median(a.map((x) => x.total)),
    };
  }
  return {
    lifetime,
    first,
    n: change.length,
    direct: change.filter((x) => x.direct).length,
    failures,
    matrix,
  };
}
function usage(memory) {
  const mib = (arr) => arr.map((b) => +(b / 1048576).toFixed(2));
  const r = memory.retained;
  return {
    rss: mib(r.map((x) => x.rss)),
    heap: mib(r.map((x) => x.heapUsed)),
    peak: +(r.at(-1).maxRSSKiB / 1024).toFixed(2),
  };
}
export function series(machine, os) {
  const data = { old: machine.old, new: machine.new };
  const view = (v, key) =>
    data[v][key].flatMap((t) => t.timings.map((x, i) => ({ ...x, group: t.id, cold: i === 0 })));
  const runs = compare(machine.paired, os, machine.staged);
  const rows = {};
  for (const v of ["old", "new"]) {
    const b = data[v],
      readRows = (group) =>
        (group?.rows ?? []).map((a) => Object.fromEntries(group.columns.map((k, i) => [k, a[i]])));
    const fixed = readRows(b.fixed),
      reverse = readRows(b.fixedReverse);
    const together = [...fixed.slice(1), ...reverse.slice(1)];
    const ui = view(v, "liveUI"),
      loop = view(v, "fixedUI");
    const ok = (b.live?.rows ?? []).filter((x) => x.ok);

    const item = b.liveUI.flatMap((q) => q.calls ?? []);
    rows[v] = {
      live: ui.map((x) => x.first),
      firstUI: ui.filter((x) => x.cold).map((x) => x.first),
      moreUI: ui.filter((x) => !x.cold).map((x) => x.first),
      models: Array.from(new Set(item.map((x) => x.model))),
      liveAttempts: item.length,
      liveOK: ui.length,
      liveFrame: ui.map((x) => x.clickFrameMs),
      liveHeaders: ui.map((x) => x.headers),
      liveGaps: ui.reduce((n, x) => n + x.gapsOver50, 0),
      liveIntervals: ui.reduce((n, x) => n + x.intervals, 0),
      liveMax: Math.max(0, ...ui.map((x) => x.maxIntervalMs)),
      fixedClick: loop.filter((x) => !x.cold).map((x) => x.first),
      fixedFirst: loop.filter((x) => x.cold).map((x) => x.first),
      fixedFrame: loop.filter((x) => !x.cold).map((x) => x.clickFrameMs),
      fixedGaps: loop.filter((x) => !x.cold).reduce((n, x) => n + x.gapsOver50, 0),
      sameModel: ok.map((x) => x.first),
      sameAttempts: b.live?.rows.length ?? 0,
      fixedHost: together.map((r) => r.first),
      fixedHostFirst: [fixed[0], reverse[0]].filter(Boolean).map((r) => r.first),
      hostCpu: together.map((r) => r.hostCpu),
      resources: [b.memory, b.memoryReverse].filter(Boolean).map(usage),
      account: runs.matrix.account[v === "old" ? "base" : "candidate"],
      init: runs.matrix.verified[v === "old" ? "base" : "candidate"],
      trace: (b.trace?.rows ?? []).map((x) => ({
        ok: x.ok,
        first: x.first,
        code: x.code,
        route: x.processes?.includes("D"),
        account: x.rpc?.filter((y) => y.method === "account/read").reduce((n, y) => n + y.ms, 0),
        thread: x.rpc?.filter((y) => y.method === "thread/start").reduce((n, y) => n + y.ms, 0),
      })),
    };
  }
  const table = {};
  for (const key of [
    "live",
    "firstUI",
    "moreUI",
    "sameModel",
    "account",
    "init",
    "fixedClick",
    "fixedFirst",
    "fixedHost",
    "fixedHostFirst",
    "hostCpu",
    "liveFrame",
    "liveHeaders",
    "fixedFrame",
  ]) {
    const [a, b] = [rows.old[key], rows.new[key]].map(median);
    table[key] = {
      old: a,
      new: b,
      percent: a !== null && b !== null ? +(((a - b) * 100) / a).toFixed(1) : null,
    };
  }
  return { runs, rows, table, tlsMs: median(machine.tls.map((x) => (x[3] - x[2]) * 1000)) };
}

/** 与点击计时分开的诊断，按本机执行进程关联 RPC 段。同一请求内使用同一台机器的时钟。 */
export function diagnostic(group) {
  const calls = group.trace.filter((e) => e.type === "execution");
  const submitted = calls.filter((e) => e.name === "turn/start" && e.code === 0);
  const status = group.trace.filter((e) => e.type === "status");
  const statusReads = status.filter((e) => e.name === "account/read");
  assert.equal(group.calls.length, group.verified);
  assert.equal(submitted.length, group.verified);
  const started = calls.filter((x) => x.name === "standard" || x.name === "direct");
  const closed = calls.filter((x) => x.name === "closed");
  assert.equal(started.length, closed.length);
  for (const x of started) assert(closed.some((y) => y.proc === x.proc));
  const rows = submitted.map((x, i) => {
    const events = calls.filter((y) => y.proc === x.proc);
    const sum = (k) =>
      +events
        .filter((y) => y.name === k)
        .reduce((a, y) => a + y.ms, 0)
        .toFixed(2);
    const direct = events.some((y) => y.name === "direct");
    const delta = events.find((y) => y.name === "firstDelta");
    const first = group.timings[i].first;
    assert(sum("account/read") > 0 && sum("thread/start") > 0 && sum("turn/start") > 0);
    assert(delta && delta.ms > 0);
    const account = sum("account/read"),
      thread = sum("thread/start");
    return {
      direct,
      account,
      thread,
      turnToDelta: delta.ms,
      first,
      other: +(first - account - thread - delta.ms).toFixed(2),
    };
  });
  return { statusAccounts: statusReads.map((x) => x.ms), rows };
}
