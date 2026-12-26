// 复用工作区已有的独立开发服务与 Ego 探针。先在真实 UI 操作，再核对同版可见文字。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { runJourney } from "../t1497/app-harness.mjs";

const {
  values: { task: id, record, reuse },
} = parseArgs({
  options: { task: { type: "string" }, record: { type: "boolean" }, reuse: { type: "boolean" } },
});
const features = {
  "T-1502": "library",
  "T-1503": "authoring",
  "T-1504": "discovery",
  "T-1505": "delivery",
  "T-1506": "browser-reliability",
  "T-1507": "response-time",
  "T-1508": "pi-retry-stop",
};
assert(Object.hasOwn(features, id));
const root = resolve(import.meta.dirname, "../../..");
const stem = "t" + id.slice(2);
const space = process.env.CREATOROS_ASSISTANT_EGO_SPACE?.trim() || "CreatorOS 1501 工作流性能调研";
const sha = (s) => createHash("sha256").update(s).digest("hex");
const commit = () => execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
const head = commit();
const spec = readFileSync(join(root, "docs/features", stem + "-" + features[id] + ".md"), "utf8");
const contract = JSON.parse(spec.split("```frontend-journey-contract")[1].split("```")[0]);
assert.equal(id, contract.task_id);
async function journey(name, origin, { entry, reuse, ...input }, destination) {
  const { writeFile } = await import("node:fs/promises");
  const task = reuse ? await useTaskSpace(name) : await createTaskSpace(name);
  const tabs = await task.tabs();
  if (tabs.length !== 1 || tabs[0].label !== "p1" || tabs[0].openedBy !== "agent")
    throw Error("请使用本次唯一独立验收页");
  const { checkWorkflow } = await import(entry);
  const data = await checkWorkflow(task.page("p1"), origin, input);
  await writeFile(destination, JSON.stringify(data));
}
const options = {
  entry: new URL("./workflow-journey.mjs", import.meta.url).href,
  reuse: !!(reuse || process.env.CREATOROS_ASSISTANT_EGO_SPACE),
  id,
  viewports: contract.viewports,
  trace: true,
};
// 只在本轮服务专用目录创建空的旧版档案，页面使用正式登录管理接口，不打开登录窗口。
const prepare = id === "T-1506" ? async (home) => {
  for (const {width} of options.viewports) {
    mkdirSync(join(home, "..", "auth", "web", `demo${width}.example.org`), {recursive:true});
  }
} : undefined;
const result = await runJourney(journey, options, prepare, space);
assert.equal(head, commit());
const { captures } = result;
for (const { width, height } of contract.viewports)
  for (const check of contract.required_checks) {
    assert(
      captures.some(
        (c) =>
          c.viewport.width === width &&
          c.viewport.height === height &&
          c.check_ids.includes(check.id) &&
          c.text.trim(),
      ),
      check.id + " " + width,
    );
  }
const out = join(root, "docs/verification", stem);
const visible = join(out, "visible-copy.json");
const copy = { schema: "frontend-visible-copy/v1", task_id: id, commit_sha: head, captures };
if (record) {
  mkdirSync(out, { recursive: true });
  const content = JSON.stringify(copy, null, 2) + "\n";
  writeFileSync(visible, content);
  writeFileSync(
    join(out, "observation.json"),
    JSON.stringify(
      {
        commit_sha: head,
        contract_sha: sha(spec).slice(0, 12),
        observed_at: new Date().toISOString(),
        runtime: result.runtime,
        group: sha(result.group).slice(0, 12),
        ...(result.retry ? { retry: result.retry } : {}),
        artifact_sha256: sha(content),
      },
      null,
      2,
    ) + "\n",
  );
} else {
  const expected = JSON.parse(readFileSync(visible, "utf8"));
  assert.equal(expected.task_id, id);
  assert.deepEqual(captures, expected.captures);
}
console.log(id, "真实工作区和界面验证通过", captures.length, "项");
