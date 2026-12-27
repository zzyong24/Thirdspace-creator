// 离线复算。真实账号、真实模型、回环回复和桌面包的分母独立校验。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { series, median, diagnostic } from "./metric15.mjs";
const data = JSON.parse(readFileSync(new URL("./installed15.json", import.meta.url), "utf8"));
const hash = (v) => assert.match(v, /^[0-9a-f]{64}$/);
if (process.argv.includes("--check-source")) {
  for (const [f, h] of Object.entries(data.production)) {
    assert.match(f, /^(?:ai-worker|backend|frontend)\/[a-zA-Z0-9_./-]+$/);
    assert(!f.includes(".."));
    assert.equal(
      createHash("sha256").update(readFileSync(f, "utf8").replaceAll("\r\n", "\n")).digest("hex"),
      h,
      f,
    );
  }
}
function perRow(a, n) {
  assert.equal(a.rows.length, n);
  for (const x of a.rows) {
    assert.equal(x.length, a.columns.length);
    const r = Object.fromEntries(a.columns.map((k, i) => [k, x[i]]));
    assert.equal(r.requests, 1);
    assert.equal(r.ledger, 1);
    assert((r.first ?? r.firstTextMs) > 0);
    if (r.messages !== undefined) assert.equal(r.messages, 2);
    if (r.selects !== undefined) assert.equal(r.selects, 1);
  }
}
function checkProbe(p, os) {
  assert.equal(p.os, os);
  assert.equal(p.node, "v25.9.0");
  hash(p.bundle);
  if (os === "darwin") assert.equal(p.probe, null);
  else {
    hash(p.probe);
    assert(p.size > 0 && p.size <= 131072 && p.direct === true);
    assert.deepEqual([p.defaultCases, p.called, p.closed], [4, 1, 1]);
  }
}
function checkSmoke(s, os) {
  assert.equal(s.os, os);
  assert.equal(s.node, "v25.9.0");
  assert.equal(s.moduleCount, os === "darwin" ? 12 : 13);
  assert.equal(new Set(s.workers).size, 9);
  assert.deepEqual(s.chat.map((x) => x.engine).sort(), ["codex", "pi"]);
  for (const c of s.chat) perRow(c, 1);
  assert(s.tools.help && s.tools.platform === os);
  assert.deepEqual(s.tools.streams, [{ codec_name: "h264", width: 640, height: 360, nb_read_frames: "12" }]);
  const p = s.preflight;
  hash(p.workerHash);
  assert.equal(p.states.length, 3);
  for (const x of p.states) {
    assert.deepEqual(x, {
      status: "waiting_user",
      publicStatus: "blocked",
      code: "CODEX_SESSION_PRECHECK_REJECTED",
      rejection: "CODEX_RPC_REJECTED",
      ledger: 1,
      requests: 0,
    });
  }
  assert.deepEqual([p.afterCancel, p.newTask, p.requests], ["cancelled", "succeeded", 1]);
}
function checkClick(group, os, real) {
  assert.equal(group.os, os);
  assert.equal(group.mode, "chat");
  assert(group.build);
  assert.deepEqual(group.codes, []);
  assert.equal(group.verified, real ? 4 : 9);
  assert.equal(group.timings.length, group.verified);
  assert.equal(group.requests.length, real ? 0 : 9);
  for (const [bytes, t] of group.requests) assert(bytes > 0 && t > 0);
  for (const x of group.timings) {
    assert(x.trusted && x.posts === 1 && x.headers > 0 && x.first >= x.headers && x.frame >= x.first);
    assert(x.clickFrameMs > 0 && x.intervals > 0 && x.gapsOver50 >= 0);
  }
  if (real) {
    assert.equal(group.calls.length, group.verified);
    for (const c of group.calls) {
      assert.deepEqual(
        [c.task, c.call, c.attempt, c.sequence, c.provider, c.code],
        ["succeeded", "settled", 1, 1, "openai", null],
      );
      assert.match(c.model, /^gpt-[a-z0-9.-]+$/);
    }
  }
}
function checkTrace(sample, os, version) {
  assert.equal(sample.os, os);
  assert.equal(sample.node, "v25.9.0");
  assert.equal(sample.model, "gpt-6.1-sol");
  assert.equal(sample.batch, 2);
  assert.equal(sample.rows.length, 4);
  const stats = sample.rows.map((t, i) => {
    assert(t.ok && t.first > 0 && t.ledger === 1);
    assert(/^[WAXDPNY]+$/.test(t.processes));
    const direct = t.processes.includes("D");
    if (version === "old" || os !== "win32" || i < 2) assert(!direct);
    if (direct) assert(t.processes.includes("P") && t.processes.includes("Y"));
    const rpc = (m) => t.rpc.filter((x) => x.method === m);
    const a = rpc("account/read"),
      b = rpc("thread/start"),
      send = rpc("turn/start");
    assert(a.length === 1 || a.length === 2);
    if (a.length === 2) assert.equal(a[0].code, -32603);
    assert.equal(a.at(-1).code, 0);
    assert.equal(b.length, 1);
    assert.equal(send.length, 1);
    assert.equal(send[0].code, 0);
    assert.equal(b[0].code, 0);
    for (const x of t.rpc) assert(x.ms >= 0);
    for (const key of ["before", "after"]) assert(b[0][key] === null || Number.isInteger(b[0][key]));
    return {
      direct,
      first: t.first,
      account: a.reduce((s, r) => s + r.ms, 0),
      thread: b[0].ms,
      ageMs: b[0].before,
    };
  });
  console.log(os, version, "同一型号诊断", stats);
}
function checkSystem(os, m) {
  const w = os === "win32",
    builds = new Set();
  const { runs, table, rows, tlsMs } = series(m, os);
  assert.equal(runs.n, w ? 19 : 18);
  assert.equal(runs.direct, w ? 13 : 0);
  assert.equal(runs.failures.length, w ? 1 : 0);
  if (w) {
    const failure = runs.failures[0];
    assert.equal(failure.version, "candidate");
    assert.equal(failure.direct, 0);
    assert.equal(failure.starts, 1);
  }
  checkProbe(m.staged, os);
  checkProbe(m.new.probe, os);
  assert.equal(m.new.probe.bundle, m.new.smoke.preflight.workerHash);
  for (const k of ["old", "new"]) {
    const value = m[k];
    checkSmoke(value.smoke, os);
    checkTrace(value.trace, os, k);
    if (value.diagnostic) {
      const group = value.diagnostic;
      checkClick(group, os, true);
      builds.add(group.build);
      const aux = diagnostic(group);
      assert.equal(aux.rows.length, 4);
      assert(aux.rows.every((x) => x.other >= 0));
      console.log(os, k, "单列诊断", group.calls[0].model, aux);
    }
    for (const x of [value.fixed, value.fixedReverse, value.memory, value.memoryReverse, value.live]) {
      assert.deepEqual([x.os, x.node, x.engine], [os, "v25.9.0", "codex"]);
    }
    for (const sample of [value.fixed, value.fixedReverse]) perRow(sample, 12);
    for (const sample of [value.memory, value.memoryReverse]) {
      perRow(sample, 45);
      assert.deepEqual(
        sample.retained.map((x) => x.turn),
        [5, 15, 25, 35, 45],
      );
      for (const r of sample.retained) assert(r.heapUsed > 0 && r.rss > 0 && r.maxRSSKiB > 0);
    }
    assert.equal(value.live.model, "gpt-6.1-sol");
    assert.equal(value.live.rows.length, 4);
    for (const x of value.live.rows) assert(x.ok && x.ledger === 1 && x.first > 0);
    assert.equal(value.liveUI.length, 2);
    assert.equal(value.fixedUI.length, 1);
    for (const group of [...value.liveUI, ...value.fixedUI]) {
      checkClick(group, os, value.liveUI.includes(group));
      builds.add(group.build);
    }
    assert.equal(rows[k].models.length, 1);
  }
  assert.equal(builds.size, 1);
  assert.deepEqual(rows.new.models, rows.old.models);
  const times = [...m.old.liveUI, ...m.new.liveUI].sort((a, b) => a.timings[0].wall - b.timings[0].wall);
  assert.deepEqual(
    times.map((x) => m.new.liveUI.includes(x)),
    [false, true, true, false],
  );
  console.log(os, rows.new.models, "TLS 毫秒", tlsMs, "成功与尝试", runs.lifetime);
  console.table(table);
  for (const k of ["old", "new"]) {
    const { resources, liveIntervals, liveGaps, liveMax, trace } = rows[k];
    console.log(k, {
      resources,
      liveIntervals,
      liveGaps,
      liveMax,
      traceN: trace.length,
      traceAccount: median(trace.map((r) => r.account)),
    });
  }
}
for (const os of ["darwin", "win32"]) checkSystem(os, data.machines[os]);
function checkProof(p, commit) {
  assert.equal(p.commit, commit);
  for (const id of ["windows-x86_64", "darwin-aarch64"]) {
    const i = p.installers[id],
      u = p.updates[id],
      a = p.attestations[id];
    for (const x of [i, u, a]) hash(x.sha256);
    assert(u.updaterSignature && u.manifestSignature && u.size > 0 && i.size > 0);
    assert(a.match && !a.publishAuthorized && !a.claimEnabled);
    assert.equal(a.validation, "not-run");
    assert.equal(a.signed, id === "darwin-aarch64");
    assert.equal(a.notarized, id === "darwin-aarch64");
    if (id === "windows-x86_64") assert.equal(i.sha256, u.sha256);
  }
  hash(p.latest.sha256);
}
checkProof(data.original, data.base);
checkProof(data.proof, data.candidate);
const w = data.windows,
  ci = data.windowsCI;
assert.equal(w.setupSha256, data.proof.installers["windows-x86_64"].sha256);
assert.equal(w.setupBytes, ci.setupBytes);
assert.equal(w.authenticode, "NotSigned");
assert.equal(w.installation, 0);
assert.equal(w.probe, data.machines.win32.new.probe.probe);
assert.equal(w.executionWorker, data.machines.win32.new.probe.bundle);
assert.deepEqual(
  [w.runtime.count, w.runtime.bytes, w.runtime.mods, w.runtime.links],
  [ci.runtimeFiles, ci.runtimeBytes, ci.nodeModulesDirectories, ci.linksOrReparsePoints],
);
assert(
  ci.runtimeFiles > 0 &&
    ci.runtimeBytes > 0 &&
    ci.nodeModulesDirectories === 0 &&
    ci.linksOrReparsePoints === 0,
);
assert(ci.mainPageLoadFinished && ci.cliHelpVerified && ci.csp === "observed" && ci.http === 200);
assert(ci.installMilliseconds > 0 && ci.firstLaunchMilliseconds > 0);
const { desktop, verify, artifacts, confirms } = data.remote;
for (const job of [desktop, verify]) {
  assert.equal(job.branch, "main");
  assert.equal(job.sha, data.candidate);
  assert.equal(job.conclusion, "success");
}
assert.deepEqual(
  desktop.jobs
    .filter((x) => x.status === "success")
    .map((x) => x.name)
    .sort(),
  [
    "assemble-updates",
    "build (macos-latest, darwin-aarch64)",
    "build (windows-latest, windows-x86_64)",
    "plan",
  ],
);
assert.equal(desktop.jobs.filter((x) => x.status === "skipped").length, 4);
for (const [id, item] of Object.entries(confirms)) {
  assert(desktop.jobs.some((x) => x.id === Number(id) && x.status === "success"));
  assert(item.marks.length >= 3 && item.errors === 0);
}
assert.equal(Object.keys(confirms).length, 2);
for (const name of ["desktop-darwin-aarch64", "desktop-windows-x86_64", "signed-auto-update"]) {
  const item = artifacts.find((a) => a.name === name);
  assert(item.size > 0);
  assert.match(item.digest, /^sha256:[0-9a-f]{64}$/);
}
assert.equal(verify.static.length, 2);
assert.equal(verify.shards.length, 27);
for (const i of [...verify.shards, ...verify.static]) assert.equal(i.status, "success");
const totals = verify.totals.map((_, i) => verify.shards.reduce((v, x) => v + x.counts[i], 0));
assert.deepEqual(totals, verify.totals);
assert.deepEqual(totals, [18820, 102, 195, 0, 102]);
assert.deepEqual(verify.shards.find((x) => x.name === "单测 ai-worker (1/1)").counts, [2616, 0, 0, 0, 0]);
console.log("打包与验证", desktop.id, verify.id, totals);

const mac = data.mac,
  files = data.macCompare;
assert.equal(mac.executionWorker, data.machines.darwin.new.probe.bundle);
assert(
  mac.signedApp &&
    mac.signedDmg &&
    mac.signedUpdate &&
    mac.notarizedDeveloperId &&
    mac.layout &&
    mac.imageIntegrity,
);
assert.deepEqual(mac.gatekeeper, ["dmg", "app", "updateApp"]);
assert.deepEqual(mac.staple, ["dmg", "updateApp"]);
assert.equal(mac.appCDHash, mac.updateCDHash);
assert.match(mac.appCDHash, /^[0-9a-f]{40}$/);
assert.equal(mac.sidecarSha256, files.files["Contents/Resources/sidecar.tar.gz"].sha256);
assert.equal(files.missing.length + files.different.length, 0);
assert(files.extra.every((x) => x === "Contents/CodeResources"));
assert.equal(files.dmgFiles, Object.keys(files.files).length);
assert.equal(files.updateFiles, files.dmgFiles + files.extra.length);
console.log("安装包、应用与更新包的核对记录通过");

assert.equal(data.macCpu.length, 4);
assert.deepEqual(
  data.macCpu.map((x) => x.label),
  ["old", "new", "new", "old"],
);
for (const batch of data.macCpu) {
  assert.equal(batch.worker, data.machines.darwin[batch.label].smoke.preflight.workerHash);
  assert(
    batch.user > 0 &&
      batch.system > 0 &&
      batch.peakFootprint > 0 &&
      batch.instructions > 0 &&
      batch.cycles > 0,
  );
  perRow(batch.result, 12);
}
hash(data.mac.sidecarBlake3);
console.log(
  "Mac 独立四批 user + sys 秒",
  data.macCpu.map((x) => +(x.user + x.system).toFixed(2)),
);

function checkWindow(group, expired) {
  const reference = data.machines.win32.staged;
  assert.equal(group.os, "win32");
  assert.equal(group.node, "v25.9.0");
  assert.equal(group.codex, "0.159.3");
  assert.equal(group.bundle, reference.bundle);
  assert.equal(group.probe, reference.probe);
  assert.equal(group.mode, "--local");
  assert.deepEqual(
    group.rows.map((r) => r.version),
    ["setup", "candidate", "candidate", "setup"],
  );
  for (const row of group.rows) {
    assert(row.ok && row.routed && row.verified >= row.ready && row.ready > row.preAccount);
    assert(row.starts === row.closed && row.checks === row.checkClosed);
    assert(row.direct === row.applied && row.direct <= row.checks);
    assert(Number.isInteger(row.cacheAgeBefore) && Number.isInteger(row.cacheAgeAfter));
    assert.equal(row.cacheAgeBefore >= 300000, expired);
    assert(Math.abs(row.cacheAgeAfter - row.cacheAgeBefore - row.thread) < 2);
    assert(row.thread > 0);
  }
  if (expired) assert(group.rows[0].cacheAgeBefore >= 300000);
  console.log(
    "Windows 模型目录更新前后",
    group.rows.map((x) => [x.version, x.cacheAgeBefore, x.thread, x.cacheAgeAfter]),
  );
}
checkWindow(data.machines.win32.fresh, false);
checkWindow(data.machines.win32.natural, true);
checkWindow(data.machines.win32.later, true);
console.log("样本、恢复、账本、制品和各项对照均已核验");
