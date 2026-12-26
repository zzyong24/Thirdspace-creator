// 指向实验目录。写入新目录，保留完整矩阵的独立生成入口和更严格的输入要求。
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { csv, workflowReport } from "./measurement-report.mjs";
import { compareBrowser } from "../t1506/compare.mjs";
import { compare } from "../t1507/compare.mjs";
import { checkFault } from "../t1507/faults.mjs";
import { checkPage, checkRetry, checkTransport } from "../t1508/check-results.mjs";

const asset = "eb8fc62a1e99a61c2794cf5f9e9155ce3db6d121";
const workflow = "cf16f8077a3030d3decaad057210aafd29e24f5a";
const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8");
const sha = (text) => createHash("sha256").update(text).digest("hex");
const notes = {
  提交后复测:
    "修复了响应前掉线、冷却提示和只读核对后，按旧版、新版、新版、旧版的顺序测试。每组 9 次发送，首次单列，固定上游。初次四组对照见助手点击。",
  流畅度复测:
    "点击到第一帧单列。最大间隔和达到 50 毫秒的间隔次数从第一帧后开始统计。Mac 普通对话有一次点击后等了 432 毫秒才到第一帧。两台服务均由 Mac 上同一窗口显示。",
  桌面服务内存:
    "追加复测每组 9 次发送，每组取一份宿主进程计数。首个请求前取最接近的先前采样，峰值为进程累计最高值。未包含渲染器、工作进程和 Codex。样本很小。",
  助手点击:
    "点击发送到完整首段在聊天区可见。固定模型回复，包含刷新后逐条回读校验，耗时截止于刷新前。另列收到响应头和动画帧的时间。",
  操作流畅度:
    "页面在 Mac 的 Ego Lite 中绘制。观察点击至可见回复的帧间隔，另记录同轮浏览器任务耗时。长任务和超过 50 毫秒的帧间隔可重叠。两端对照的是不同的服务运行端。",
  真实模型:
    "原生 Codex 请求 gpt-6.1-terra，发送公开算术题。计时从对话服务提交到收到含正确答案的事件，不含界面、预检和建消息。每版 3 次含首发，网络波动较大。未逐条核实上游有无改派。",
  固定上游:
    "新对话、同样的本地模型响应。Pi 支持早期正文，Codex 要等最终消息。只对照同一个引擎的前后两版。早期批次保留原始运行结果，和最新构建分开统计。",
  执行资源:
    "固定上游实验。CPU 计到响应结束，RSS 在回读与重放后采样，均只统计宿主进程。事务计数包含读取结果和重放核对。早期批次单列。",
  账号检查:
    "每版先单测首次探测，再连续读取 3 次。本组是后 3 次，均已登录。不能用这段时间推算每次发消息的耗时。",
  执行状态读取:
    "同一份内存库交替读取 60 对，先深度比较结果。保留耗时中的慢样本，未计算置信区间。",
  早期点击:
    "首次和反向复测使用不同的基准构建，对照同一份较早的优化构建。各自保留 8 次连续发送。最新构建见提交后复测。",
};
export function assistantCsv(rows) {
  const groups = { hot:"连续操作", cold:"重启首轮", all:"整批", early:"每批前两次" };
  const output = [["系统","分组","操作","批次","单位","每版样本数",
    "旧版 P50","新版 P50","旧版 P95","新版 P95","旧版最大","新版最大"]];
  for (const r of rows) {
    assert(Object.hasOwn(groups, r.phase));
    for (const [key, label] of [["m","Mac"],["w","Windows"]]) {
      const {A,B} = r[key];
      assert(r.n > 0 && r.n===A.n && r.n===B.n);
      const values = [A.p50,B.p50,A.p95,B.p95,A.max,B.max];
      assert(values.every(Number.isFinite));
      output.push([label,r.section,r.caption,groups[r.phase],r.unit,r.n,...values]);
    }
  }
  return csv(output);
}

export function retrySummary(data) {
  let journeys = 0, mixed = 0;
  for (const os of ["darwin","win32"]) {
    const host = data[os];
    checkPage(host.piPage, os, host.build);
    checkTransport(host, os);
    for (const engine of ["pi","codex"]) {
      checkRetry(host[engine].before,os,engine,false);
      checkRetry(host[engine].after,os,engine,true);
    }
    for (const mode of ["rate-limit","invalid-tool"])
      checkFault(host[mode].page,host[mode].run,os,host.build,mode);
    journeys += host.piPage.page.retry.length;
    mixed += host.mixedPage.page.retry.length;
  }
  return { journeys, mixed, previous:data.darwin.pi.before.requests, ...data.darwin.piPage.page.retry[0].requests };
}

export function focused(root) {
  const browser = read("../t1506/samples.json"),
    assistant = read("../t1507/samples.json");
  const data = JSON.parse(assistant);
  const auto = compareBrowser(JSON.parse(browser));
  assert(auto.mac.after.occupancy && auto.windows.after.occupancy);
  const ai = compare(data);
  const aiCsv = assistantCsv(ai);
  const retryText = read("../t1508/samples.json");
  const retries = JSON.parse(retryText);
  for(const [platform,os] of [["mac","darwin"],["windows","win32"]])
    assert.equal(retries[os].build,data[data.confirmedUi[0]][platform].chat.after.build);
  assert(ai.every((row) => Object.hasOwn(notes, row.section)));
  const result = workflowReport(root, asset, workflow);
  const { view } = result;
  assert.equal(
    view.rows.filter((r) => r.phase === "hot" && r.metric === "ms").length,
    32,
  );
  const payload = {
    ...view,
    rows: [...ai, ...view.rows],
    notes,
    automation: auto,
    retries: retrySummary(retries),
    intro:
      "两端分别对比同一台机器上的旧版和新版。助手点击使用固定回复，真实模型在菜单中单列。两端都由 Mac 的 Ego Lite 绘制，Windows 的点击时间含中继。",
    builds:
      "助手复测 " + data.confirmation.revision + "　首轮 " +
      data.source.before.revision +
      " → " +
      data.source.after.revision +
      "　工作流 " +
      view.baseline.slice(0, 9) +
      " → " +
      workflow.slice(0, 9) +
      "　素材首屏候选 " +
      asset.slice(0, 9),
    methods: [
      "Mac 使用 M2 Pro、32 GiB，Windows 使用 i5-1035G1、16 GiB。Node 25.9.0，Codex 0.159.3。没有把两台机器之间的时钟相减。",
      "助手按各组的实际样本计算，偶数中位数取中间两项的均值，P95 取排序后的第 ⌈0.95 × n⌉ 项。展示原始值，不相加估算真实点击。不以小样本判断百倍。",
      "工作流模块每端每项另测 20 对进程重启首轮，连续 100 对分 3 组，每组先预热 2 对。只比较同次结果摘要一致的完整批次。各分位数取最近秩，用 10,000 次配对重采样给出倍数区间。",
      "仅当同一场景的中位数和 P95 在两端均达百倍，且两端区间下界也达百倍，才标记达标。素材只列已完成的两万条首屏数据和计数。页面端到端、其他模块与平台不共享这一结论。",
    ],
  };
  const template = read("./performance.html");
  const pattern =
    /(<script id="measurements" type="application\/json">)[\s\S]*?(<\/script>)/;
  assert(pattern.test(template));
  const json = JSON.stringify(payload).replaceAll("<", "\\u003c");
  const html = template.replace(pattern, (_, a, b) => a + json + b);
  const receipt = {
    workflow,
    asset,
    baseline: view.baseline,
    assistant: data.source,
    confirmation: data.confirmation,
    samples: { browser: sha(browser), assistant: sha(assistant), retries: sha(retryText) },
    template: sha(template),
    inputs: result.files,
    sources: result.source,
    results: sha(html),
    csv: sha(result.csv),
    assistantCsv: sha(aiCsv),
  };
  return {
    "results.html": html,
    "comparison.csv": result.csv,
    "assistant.csv": aiCsv,
    "sources.json": JSON.stringify(receipt, null, 2) + "\n",
  };
}

if (import.meta.main) {
  const [root, dest] = process.argv.slice(2);
  assert(root && dest, "需指定实验目录与结果目录");
  for (const [name, text] of Object.entries(focused(root))) {
    writeFileSync(join(dest, name), text, { flag: "wx" });
    console.log(name, Buffer.byteLength(text), sha(text).slice(0, 12));
  }
}
