// 只读复核已保存的验收记录。可选参数是已解包的交付目录，全程离线。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createHash, createPublicKey } from "node:crypto";
import {
  fingerprint, officialIdentity, verifyUpdate,
} from "../../../frontend/scripts/desktop/desktop-update.mjs";

const load = path => JSON.parse(readFileSync(path, "utf8"));
const { initial, afterTests, afterSigning, candidate, baseline, browser, focused } =
  load(new URL("measurements.json", import.meta.url));

function verifyRun(run, expectedNew) {
  assert.equal(run.head_branch, "main");
  assert.equal(run.status, "completed");
  assert.equal(run.conclusion, expectedNew ? "failure" : "success");
  assert.equal(run.shards.length, 27);
  assert.equal(new Set(run.shards.map(s => s.name)).size, 27);
  assert.equal(run.static.length, 2);
  assert(run.static.every(j => j.conclusion === "success"));
  const totals = [0, 0, 0, 0, 0];
  for (const { counts, status } of run.shards) {
    assert.equal(counts.length, totals.length);
    assert.equal(counts[1], counts[3] + counts[4]);
    assert.equal(status, counts[3] ? "failure" : "success");
    counts.forEach((n, i) => { totals[i] += n; });
  }
  assert.deepEqual(totals, run.totals);
  assert.equal(totals[3], expectedNew);
  console.log(run.id, "通过、失败、跳过、新增、已知", ...totals);
}

verifyRun(initial.verify, 3);
verifyRun(afterTests, 0);
verifyRun(afterSigning.verify, 0);
assert.equal(afterSigning.desktop.head_sha, afterSigning.verify.head_sha);
assert.equal(afterSigning.desktop.conclusion, "failure");
assert.match(afterSigning.windowsError, /混用历史目标/);
assert.match(afterSigning.macosError, /混用历史目标/);
assert(afterSigning.rustCache.darwin && afterSigning.rustCache.win32);
verifyRun(candidate.verify, 0);
assert.equal(baseline.commit, initial.verify.head_sha);
for (const release of [initial, candidate]) {
  assert.equal(release.desktop.head_sha, release.verify.head_sha);
  assert.equal(release.desktop.head_branch, "main");
  assert.equal(release.desktop.conclusion, "success");
  assert.equal(release.desktop.jobs.filter(j => j.conclusion === "success").length, 4);
  assert.equal(release.installerSteps.windows.cspStatus, 200);
  const win = release.installers.win32;
  const payload = release.update.payloads["windows-x86_64"];
  assert.equal(win.sha256, payload.sha256);
  assert.equal(win.length, payload.size);
  assert.equal(release.windowsCI.setupBytes, payload.size);
  assert.equal(release.windowsCI.mainPageLoadFinished, true);
  assert.equal(release.windowsCI.cliHelpVerified, true);
  assert.equal(release.windowsCI.runtimeFiles, release.windows.files);
  assert.equal(release.windowsCI.runtimeBytes, release.windows.bytes);
  assert.equal(release.windows.reparsePoints, 0);
  assert(release.darwin.appAccepted && release.darwin.dmgAccepted);
}
assert.equal(candidate.installerSteps.windows.launchWarning, candidate.windowsCI.firstLaunchMilliseconds > 45000);
assert.equal(candidate.extra.win32.rejected.rows[0].code, "CODEX_SESSION_PRECHECK_REJECTED");
assert.equal(candidate.extra.win32.rejected.rows[0].ok, false);
assert.equal(candidate.extra.win32.status.turns, 0);
assert.equal(candidate.extra.win32.status.ok, true);
assert.equal(candidate.windows.authenticode, "NotSigned");
assert.equal(candidate.windows.workerHash, candidate.machines.win32.workerHash);
assert.equal(candidate.extra.win32.tlsForcedExit.hits.length, 2);
assert(candidate.extra.win32.tlsForcedExit.hits.every(t => t.status === "200" && t.exit !== 0));
assert.equal(candidate.extra.darwin.isolatedStartup, "CLIENT_CONFIG_LICENSE_UNAVAILABLE");
assert.equal(initial.darwin.updateAccepted, false);
assert.notEqual(initial.darwin.dmgCDHash, initial.darwin.updateCDHash);
assert.equal(initial.darwin.compare.different.length, 3);
assert.equal(candidate.extra.win32.installWithoutArchive.code, 41);
assert(candidate.extra.win32.installWithoutArchive.unchanged);
const mac = candidate.darwin;
assert(mac.updateAccepted && candidate.windows.manifestMatched);
assert.equal(mac.dmgCDHash, mac.updateCDHash);
assert.deepEqual(mac.compare.different, []);
assert.deepEqual(mac.compare.extra, []);
assert.equal(mac.compare.tarFiles, mac.compare.dmgFiles + 1);
assert.deepEqual(mac.transactions.map(t => t.rollback), [true, false]);
assert(mac.transactions.every(t => t.cleaned && t.signed && t.verified));
const median = rows => {
  const a = rows.toSorted((x, y) => x - y);
  const i = Math.floor(a.length / 2);
  return +((a[i] + a[a.length - i - 1]) / 2).toFixed(2);
};

for (const os of ["darwin", "win32"]) {
  const tests = focused[os === "win32" ? "windows" : os];
  assert.equal(tests.red.tests, "3 failed | 32 passed (35)");
  assert.equal(tests.final.tests, "40 passed (40)");
  assert.equal(tests.packaging.tests, "112 passed (112)");
  assert.equal(tests.withStaging.tests, "123 passed (123)");
  const { tls, external, chromium } = candidate.extra[os];
  assert.equal(candidate.extra[os].precheck.passed, 112);
  const build = candidate.extra[os].build;
  assert.equal(build.validation, "not-run");
  assert.equal(build.signed, os === "darwin");
  assert.equal(build.notarized, os === "darwin");
  assert.equal(build.publishAuthorized, false);
  assert.equal(build.attestedSha256, "sha256:" + candidate.installers[os].sha256);
  assert.equal(build.bytes, candidate.installers[os].length);
  assert.equal(tls.os, os);
  assert.equal(tls.hits.at(-1).exit, 0);
  assert.match(tls.hits.at(-1).status, /^2\d\d$/);
  // Windows 通过分层解析器额外加载 sharp。Mac 由两个使用者各自解析私有版本。
  assert(chromium);
  assert.equal(external.length, os === "win32" ? 13 : 12);
  if (os === "win32") {
    assert(external.includes("sharp"));
  } else {
    const img = candidate.extra.darwin.sharp;
    assert.deepEqual(img.fromDependency.map(x => x.parent), ["next", "transformers"]);
    assert(img.fromDependency.every(x => x.pngBytes > 0));
    assert(img.duplicateClassWhenCombined && !img.duplicateClassWhenSeparate);
  }
  assert.equal(new Set(external).size, external.length);
  const ui = baseline.ui[os];
  const before = baseline.machines[os];
  const after = candidate.machines[os];
  for (const mode of ["chat", "positioning"]) {
    const t = ui.turns[mode];
    assert.equal(t.rows.length, 9);
    assert.equal(t.verified, 9);
    assert.equal(t.posts, 9);
    assert(t.rows.every(([first, frame, click]) => first > 0 && frame >= first && click >= 0));
    assert.equal(median(t.rows.slice(1).map(r => r[0])), t.warm.p50);
    assert.equal(median(t.rows.map(r => r[2])), t.clickFrame.p50);
    console.log(os, mode, "连续发送首段中位数、点击反馈中位数（毫秒）", t.warm.p50, t.clickFrame.p50);
  }
  assert.equal(ui.views.length, 8);
  assert.equal(new Set(ui.views.map(x => x.scenario)).size, 8);
  assert(ui.views.every(view => view.count === 9));
  for (const key of ["429", "mixed"]) {
    const runs = ui.pauses[key];
    assert.deepEqual(runs.map(r => r.width), [1440, 800, 3440]);
    for (const r of runs) {
      assert.deepEqual(r.requests, { hold: 3, reload: 3, resume: 4 });
      assert(r.intervalsMs[2] >= r.pauseCooldownMs);
    }
  }
  for (const [kind, requests] of [["rate-limit", 1], ["invalid-tool", 4]]) {
    const stop = ui.stops[kind];
    assert.equal(stop.requests, requests);
    assert.deepEqual(stop.posts, [1, 0]);
    assert.equal(stop.retryAfterReload, false);
    assert.equal(stop.inspect.commands, 0);
  }
  const [lifecycle, auth, occupancy] = browser[os];
  for (const scenario of [lifecycle.wipeFailure, lifecycle.cancelDuringNewPage, lifecycle.closeFailure]) {
    assert.equal(scenario.ok, 25);
    assert.equal(scenario.stalled + scenario.leaked, 0);
  }
  assert.equal(Object.keys(auth.results).length, 8);
  for (const [name, r] of Object.entries(auth.results)) {
    assert.equal(r.staleShown + r.staleSaved + r.leaked + r.queued + r.busy, 0);
    assert.equal(r.opened, r.closed);
    assert.equal(r.conflicts, name === "late-release" ? 25 : 0);
  }
  assert.equal(Object.keys(occupancy.results).length, 4);
  for (const r of Object.values(occupancy.results)) {
    assert.equal(r.independent, 25);
    assert.equal(r.opened, r.closed);
  }

  assert.equal(before.workerHash, after.workerHash);

  const memory = candidate.machines[os].memory;
  assert.deepEqual(memory.map(r => [r.engine, r.method, r.n]), [
    ["codex", "phases", 1], ["codex", "retained", 45], ["pi", "retained", 45],
  ]);
  for (const { hash, data, method, engine } of memory) {
    assert.equal(hash, after.workerHash);
    assert(data.every(t => t.rss > 0 && t.heapUsed > 0 && t.maxRSSKiB > 0));
    if (method === "phases") {
      assert.deepEqual(data.map(t => t.phase), [
        "loader", "fixture", "modules", "database", "host",
        "input", "submitted", "reply", "done", "replay",
      ]);
      const peak = data.at(-1).maxRSSKiB;
      const firstPeak = data.find(t => t.maxRSSKiB === peak).phase;
      assert.equal(firstPeak, "database");
      console.log(os, "首次达到进程峰值的阶段", firstPeak, peak / 1024, "MiB");
    } else {
      assert.deepEqual(data.map(t => t.turn), [5, 15, 25, 35, 45]);
      console.log(os, engine, "第 5 至 45 轮的堆变化与结束时常驻内存 MiB",
        ((data.at(-1).heapUsed - data[0].heapUsed) / 2 ** 20).toFixed(2),
        (data.at(-1).rss / 2 ** 20).toFixed(2));
    }
  }
  const { preflight } = candidate.extra[os];
  assert.equal(preflight.workerHash, after.workerHash);
  assert.equal(preflight.states.length, 3);
  for (const r of preflight.states) {
    assert.equal(r.status, "waiting_user");
    assert.equal(r.publicStatus, "blocked");
    assert.equal(r.code, "CODEX_SESSION_PRECHECK_REJECTED");
    assert.equal(r.rejection, "CODEX_RPC_REJECTED");
    assert.equal(r.ledger, 1);
    assert.equal(r.requests, 0);
  }
  assert.equal(preflight.afterCancel, "cancelled");
  assert.equal(preflight.newTask, "succeeded");
  assert.equal(preflight.requests, 1);
  assert.equal(after.live.length, 1);
  assert.equal(before.live.length, os === "darwin" ? 2 : 1);
  const regression = before.regression.filter(x => ["contract", "ai-worker", "backend", "frontend"].includes(x.pkg));
  assert.equal(regression.reduce((n, x) => n + x.pass + x.skip, 0), 1680);
  assert.equal(before.regression.find(x => x.pkg === "LED047").pass, 286);
  for (const machine of [before, after]) {
    assert.equal(Object.keys(machine.workers).length, 9);
    assert(machine.tools.help && machine.tools.streams[0].nb_read_frames === "12");
    assert.deepEqual(machine.loopback.map(r => r.engine).sort(), ["codex", "pi"]);
    assert(machine.loopback.every(t => t.ledger === 1 && t.messages === 2 && t.firstTextMs > 0));
    assert.deepEqual(machine.retry.map(r => r.engine + "/" + r.fault).sort(),
      ["codex/429", "pi/429", "pi/503", "pi/mixed", "pi/reset"]);
    for (const row of machine.retry) {
      const pi = row.engine === "pi";
      assert.deepEqual(row.attempts, pi ? [1, 2, 3, 3, 4, 4, 5] : [1, 1, 1, 1]);
      assert.equal(row.tools, 0);
      assert.equal(row.checks.resumes, pi ? 2 : 0);
      assert.equal(row.checks.restarts, pi ? 2 : 3);
      assert.equal(row.after, pi ? "succeeded" : "cancelled");
    }
    for (const live of machine.live ?? []) {
      assert.equal(live.rows.length, 3);
      assert(live.rows.every(r => r.ledger === 1 && r.ok && r.first > 0 && r.first <= r.done));
      assert.equal(median(live.rows.map(r => r.first)), live.firstMs.p50);
      console.log(live.os, live.model, "提交至有效正文中位数（毫秒）", live.firstMs.p50);
    }
  }
}
function verifyLaunch(receipt, machine) {
  assert.equal(receipt.version, baseline.version);
  assert.equal(receipt.workerHash, machine.workerHash);
  assert(receipt.mainPage && receipt.dailyProfileGuard && receipt.serverSigned && receipt.exitCode === 0);
}
for (const build of [baseline, candidate]) {
  const machine = build.machines.darwin;
  assert.deepEqual(machine.app.map(r => r.startMode), ["cold", "warm"]);
  for (const receipt of machine.app) verifyLaunch(receipt, machine);
}
assert.equal(mac.trial.startMode, "cold");
verifyLaunch(mac.trial, candidate.machines.darwin);

// T-1499 同一个本机固定响应脚本。首次单列，P95 按最近秩取值。
const history = load(new URL("../t1499/measurements.json", import.meta.url));
assert.equal(history.commit, "9ad4720307ff141bf27f8b513d6e8902941af7f7");
function metrics({ columns, node, rows, engine }) {
  assert.equal(node, "v25.9.0");
  assert.equal(rows.length, 31);
  const column = name => {
    const index = columns.indexOf(name);
    assert(index >= 0);
    return rows.map(r => r[index]);
  };
  assert.equal(column("offset")[0], -1);
  assert(column("requests").every(x => x === 1));
  assert(column("ledger").every(x => x === 1));
  assert(column("messages").every(x => x === 2));
  const text = column("firstTextMs");
  const done = column("doneMs");
  assert(text.every((n, i) => n > 0 && n <= done[i]));
  const warm = text.slice(1).sort((a, b) => a - b);
  return {
    engine, cold: text[0], p50: median(warm), p95: warm[Math.ceil(warm.length * .95) - 1],
    warmMax: warm.at(-1),
    cpu: median(column("parentCpuMs").slice(1)), rssMax: Math.max(...column("parentRssMiB")),
    transactions: median(column("transactions").slice(1)),
  };
}
for (const [os, key] of [["darwin", "mac"], ["win32", "windows"]]) {
  const prev = history.workers[key].value;
  const curr = candidate.machines[os].batch;
  assert.deepEqual(curr.map(x => x.engine), ["codex", "pi"]);
  curr.forEach((batch, i) => {
    assert.deepEqual(batch.columns, prev[i].columns);
    assert.equal(batch.engine, prev[i].engine);
    assert.deepEqual(batch.rows.map(r => r[0]), prev[i].rows.map(r => r[0]));
    const current = metrics(batch);
    assert(current.warmMax < 2000);
    console.log(os, JSON.stringify([metrics(prev[i]), current]));
  });
}

// 有交付目录时额外核对发行签名及实际文件。Apple 公证与安装行为仍需在对应系统上复验。
const dir = process.argv[2];
if (dir) {
  const update = join(dir, "updates");
  const bytes = readFileSync(join(update, "latest.json"));
  assert.equal(createHash("sha256").update(bytes).digest("hex"), candidate.update.manifestSha256);
  const root = createPublicKey(readFileSync(new URL(
    "../../../frontend/branding/trust/creatoros-update-root-20260805.pub.pem", import.meta.url
  )));
  for (const pkg of Object.values(candidate.installers)) {
    assert.deepEqual(fingerprint(join(dir, pkg.name)), { sha256: pkg.sha256, size: pkg.length });
  }
  const platforms = JSON.parse(bytes).desktop.platforms;
  assert.deepEqual(Object.keys(platforms).sort(), ["darwin-aarch64", "windows-x86_64"]);
  for (const [target, entry] of Object.entries(platforms)) {
    const item = verifyUpdate(entry, root, officialIdentity);
    assert.equal(item.target, target);
    assert.equal(item.version, baseline.version);
    assert.equal(item.sha256, candidate.update.payloads[target].sha256);
    assert.deepEqual(fingerprint(join(update, item.relative)), { sha256: item.sha256, size: item.size });
  }
  console.log("安装包、更新文件与签名清单一致");
}
console.log("验收记录复算通过");
