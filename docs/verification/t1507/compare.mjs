// 校验完整批次，再按实验入口和冷热分组。不同机器间不做时钟相减。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const systems = { m: "mac", w: "windows" };
const sides = ["before", "after"];
export function describe(values) {
  assert(values.length && values.every(Number.isFinite));
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  return {
    n,
    p50: (sorted[Math.floor((n - 1) / 2)] + sorted[Math.floor(n / 2)]) / 2,
    p95: sorted[Math.ceil(n * 0.95) - 1],
    max: sorted[n - 1],
  };
}
function records(sample, n) {
  const { columns, rows } = sample;
  assert.equal(new Set(columns).size, columns.length);
  assert.equal(rows.length, n);
  return rows.map((row) => {
    assert.equal(row.length, columns.length);
    return Object.fromEntries(columns.map((key, i) => [key, row[i]]));
  });
}
function click(d, label, os, mode, side) {
  const turn = d[label][os][mode][side];
  assert.equal(turn.mode, mode);
  assert.equal(turn.platform, d.systems[os].os);
  assert(turn.build && turn.verified === 9);
  if (d.matchedUi.includes(label)) {
    assert.equal(turn.build, d.matched11[os].chat[side].build);
    const previous = d.repeatUi[os][mode][side].build;
    if (side === "before") assert.equal(turn.build, previous);
    else assert.notEqual(turn.build, previous);
  } else if (d.confirmedUi.includes(label) || d.priorUi.includes(label)) {
    const before = d.matched11[os].chat.before.build;
    const after = d.priorUi.includes(label)
      ? (os === "mac" ? "Kx078GnmZ4bbTJq6WR3a-" : "X7gmeB0-9mBElR53dc58x")
      : (os === "mac" ? "ghZd1aptZ5RgeWhtdJWQb" : "7tHNOuIoz4iA3t1WCc9AA");
    assert.equal(turn.build, side === "before" ? before : after);
    const memory = turn.memory;
    for(const key of ["samples","peakKiB","beforeModelKiB","lastRss","lastHeap"]) {
      assert(Number.isSafeInteger(memory[key]) && memory[key]>0,key);
    }
    assert(memory.samples>1 && memory.peakKiB>=memory.beforeModelKiB);
  } else if (label === "repeatUi") {
    assert.equal(turn.build, d.repeatUi[os].chat[side].build);
    assert.equal(turn.build === d.ui[os][mode][side].build, side === "after");
  }
  assert.notEqual(
    turn.build,
    d[label][os][mode][side === "before" ? "after" : "before"].build,
  );
  if (mode === "positioning") {
    assert.equal(turn.distinct, 9);
    assert.deepEqual(turn.catalog, {
      positioning: true,
      publicSearch: true,
      paidQuery: false,
    });
  }
  const rows = records(turn, 9);
  for (const r of rows) {
    assert(
      r.trusted === true &&
        r.posts === 1 &&
        r.headers > 0 &&
        r.frame >= r.first &&
        r.first > r.headers,
    );
    assert(r.requestBytes > 0 && r.fixtureMs > 0 && r.intervals > 0);
    assert(r.streamEnd > r.headers && r.first >= r.fixtureMs);
    for (const n of [r.gapsOver50,r.longCount]) assert(Number.isInteger(n) && n >= 0);
    assert(r.gapsOver50 <= r.intervals);
  }
  return rows;
}
function chat(d, label, os, mode, side) {
  const batch = d[label][os][mode][side];
  assert.equal(batch.engine, mode);
  assert.equal(batch.os, d.systems[os].os);
  const rows = records(batch, 15);
  for (const r of rows) {
    assert(r.requests === 1 && r.ledger === 1);
    assert(r.submit > 0 && r.first >= r.toUpstream && r.done >= r.first);
  }
  return rows;
}
export function compare(d, { prior = false } = {}) {
  const list = [];
  const add = (section, id, caption, phase, metric, n, values, unit = "ms") => {
    const row = {
      section,
      id,
      caption,
      phase,
      n,
      metric,
      unit,
      hundred: false,
    };
    for (const [key, os] of Object.entries(systems)) {
      const [A, B] = sides.map((side) => describe(values(os, side)));
      assert(A.n === n && B.n === n, caption);
      const ratio = Object.fromEntries(
        ["p50", "p95", "max"].map((q) => [q, B[q] > 0 ? A[q] / B[q] : null]),
      );
      row[key] = { A, B, n, ratio };
    }
    list.push(row);
  };
  const groups = d.matchedUi;
  assert.deepEqual(groups, ["matched11", "matched12", "matched13", "matched14"]);
  assert.equal(d.source.before.revision,"7ab3f4f95");
  assert.equal(d.source.after.revision,"31fdf16b4");
  assert.equal(d.previousSource.after.revision,"b181b7dbd");
  assert.deepEqual(d.priorUi,["confirmed17","confirmed18"]);
  assert.equal(d.priorConfirmation.revision,"d2f9ef8ee");
  assert.deepEqual(d.confirmedUi,["confirmed21","confirmed22"]);
  assert.equal(d.confirmation.revision,"a5d3d2132");
  const selected = prior ? d.priorUi : d.confirmedUi;
  // 另一批不参加统计，也要核实原始记录，防止把两版混在一起。
  for (const label of prior ? d.confirmedUi : d.priorUi)
    for (const os of Object.values(systems))
      for (const mode of ["chat","positioning"])
        for (const side of sides) click(d,label,os,mode,side);
  for (const [mode, name] of [
    ["chat", "普通对话"],
    ["positioning", "账号定位"],
  ]) {
    for (const [phase, cold] of [
      ["hot", false],
      ["cold", true],
    ]) {
      for (const [field, caption, unit] of [
        ["first", "正文可见"],
        ["frame", "正文出现后的下一帧"],
        ["headers", "收到响应头"],
        ["clickFrameMs", "点击后的下一帧"],
        ["maxIntervalMs", "最大帧间隔"],
        ["pageTaskMs", "页面任务耗时"],
        ["pageScriptMs", "脚本执行"],
        ["pageLayoutMs", "页面布局"],
        ["pageStyleMs", "样式重算"],
        ["gapsOver50", "超过 50 毫秒的帧间隔", "次"],
        ["longCount", "主线程长任务", "次"],
      ]) {
        for (const [series, suffix] of [[groups,""],[selected,"-confirm"]]) {
          const latency = ["first","frame","headers"].includes(field);
          const section = suffix ? (latency ? "提交后复测" : "流畅度复测") :
            (latency ? "助手点击" : "操作流畅度");
          add(
            section, mode + suffix + (field === "first" ? "" : "-" + field),
            name + " · " + caption, phase, field,
            series.length * (cold ? 1 : 8),
            (os, side) => series.flatMap((label) => {
              const batch = click(d, label, os, mode, side);
              return (cold ? batch.slice(0, 1) : batch.slice(1)).map(
                (r) => r[field],
              );
            }),
            unit,
          );
        }
      }
    }
    for (const [key, caption, factor] of [
      ["beforeModelKiB","模型收到首个请求前的峰值",1024],
      ["peakKiB","全程峰值",1024],
      ["lastRss","最后采样的常驻内存",1048576],
      ["lastHeap","最后采样的已用堆",1048576],
    ]) {
      add("桌面服务内存",mode+"-"+key,name+" · "+caption,"all",key,selected.length,
        (os,side) => selected.map(label=>d[label][os][mode][side].memory[key]/factor),"MiB");
    }
    for (const [label, round] of [["ui", "首次"], ["repeatUi", "反向"]]) {
      add(
        "早期点击", mode + "-" + label, name + " · " + round,
        "hot", "first", 8,
        (os, side) => click(d, label, os, mode, side).slice(1).map(r => r.first),
      );
    }
  }
  add(
    "真实模型",
    "live",
    "官方线路 · 提交到算术题答案",
    "all",
    "first",
    3,
    (os, side) => {
      const sample = d.live[os][side];
      assert.equal(sample.model, "gpt-6.1-terra");
      assert.equal(sample.engine, "codex");
      assert.equal(sample.os, d.systems[os].os);
      assert.equal(sample.errors, 0);
      return sample.rows.map((r) => {
        assert(
          r.ok === true && r.ledger === 1 && r.first > 0 && r.done >= r.first,
        );
        return r.first;
      });
    },
  );
  for (const [mode, name] of [
    ["codex", "Codex"],
    ["pi", "Pi"],
  ]) {
    for (const [phase, cold] of [
      ["hot", false],
      ["early", true],
    ]) {
      for (const [field, caption, unit] of [
        ["first", "提交到正文"],
        ["toUpstream", "提交到模型端口"],
        ["done", "提交到响应结束"],
        ["hostCpu", "宿主 CPU"],
        ["hostRssMiB", "回读后宿主 RSS", "MiB"],
        ["transactions", "含回读和重放的事务数", "次"],
      ]) {
        const id = field === "first" ? mode : mode + "-" + field;
        for (const preview of [false, true]) {
          const labels = preview ? ["engine","repeat"] : ["finalEngine","finalRepeat"];
          const resources = unit || field === "hostCpu";
          add(
            resources ? "执行资源" : "固定上游",
            preview ? id+"-preview" : id,
            name + " · " + caption + (preview ? "（早期）" : ""),
            phase, field, cold ? 4 : 26,
            (os, side) => labels.flatMap((label) => {
              const batch = chat(d, label, os, mode, side);
              return (cold ? batch.slice(0, 2) : batch.slice(2)).map(r => r[field]);
            }),
            unit,
          );
        }
      }
    }
  }
  add(
    "账号检查",
    "status",
    "重复查询状态和可用模型",
    "hot",
    "ms",
    3,
    (os, side) => {
      const rows = d.status[os][side].rows;
      assert.equal(rows.length, 4);
      return rows.slice(1).map((r) => {
        assert(
          r.available &&
            r.status === "authenticated" &&
            r.model === "gpt-6.1-terra",
        );
        return r.ms;
      });
    },
  );
  for (const [key, title] of Object.entries({
    empty: "空事件",
    status2048: "2,048 字符",
    status400000: "400,000 字符",
    historyFirst: "历史首段",
    historyTail: "历史末段",
    done: "已完成",
  })) {
    add("执行状态读取", key, title, "hot", "ms", 60, (os, side) =>
      d.idle[os].pairs[key].map((pair) => {
        assert.equal(pair.length, 4);
        return pair[sides.indexOf(side)];
      }),
    );
  }
  return list.sort((a,b) => Number(a.id.endsWith("-preview")) - Number(b.id.endsWith("-preview")));
}
if (import.meta.main) {
  const data = JSON.parse(
    readFileSync(new URL("./samples.json", import.meta.url)),
  );
  for (const row of compare(data, { prior: process.argv.includes("--prior") })) {
    const summary = (side) =>
      [side.A.p50, side.B.p50, side.A.p95, side.B.p95]
        .map((n) => +n.toFixed(4))
        .join(" ");
    console.log(
      row.section,
      row.caption,
      row.phase,
      row.n,
      row.unit,
      summary(row.m),
      summary(row.w),
    );
  }
}
