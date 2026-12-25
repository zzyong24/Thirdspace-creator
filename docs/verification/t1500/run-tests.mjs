// 固定测试文件和参数，避免 Windows 的命令行解释器改写正则表达式。
// 在独立测试副本中执行。真实页面另用已配对的 Ego Lite，浏览器环境故障只用注入的本地测试端口。
import { spawnSync } from "node:child_process";
import { strict as assert } from "node:assert";
import { resolve } from "node:path";

const suites = {
  "contract": [
    "tests/codex-assistant-tool-catalog.test.ts",
    "tests/model-routing.test.ts",
    "tests/chat-worker.test.ts",
  ],
  "backend": [
    "src/modules/ai-runtime/chat-assembly.test.ts",
    "src/modules/ai-runtime/chat-everyinfra-tool.test.ts",
    "src/modules/ai-runtime/chat-tools.test.ts",
    "src/modules/settings/model-routing.integration.test.ts",
    "src/modules/ai/chat-receipt-projection.test.ts",
    "src/modules/ai/chat-turn-submission.service.test.ts",
    "src/modules/settings/integration-credentials.test.ts",
  ],
  "frontend": [
    "src/server/prepare-chat-reply.test.ts",
    "src/features/copilot/use-assistant-engine.test.tsx",
    "src/features/copilot/ai-copilot-interactions.test.tsx",
    "src/features/copilot/chat-tool-trace.test.tsx",
    "src/features/copilot/chat-tool-outcome.test.tsx",
    "src/features/copilot/chat-positioning-card.test.tsx",
    "src/features/copilot/assistant-engine-model-routing-refresh.test.ts",
    "src/features/settings/everyinfra-configuration.test.tsx",
    "src/features/settings/settings-dialog-return.test.tsx",
    "src/server/ai/search/browser-search-fallback.test.ts",
    "src/features/copilot/positioning-conversation.test.tsx",
    "src/lib/http-transport.test.ts",
    "src/features/platform-account/account-group-manager.test.tsx",
    "src/components/shell/workspace-initialization.test.tsx",
    "src/app/api/v1/dispatch/route.test.ts",
  ],
  "ai-worker": [
    "src/execution/chat-research-resources.test.ts",
    "src/execution/chat-research-worker.test.ts",
    "src/execution/external-chat-tools.test.ts",
    "src/execution/research-worker-tools.test.ts",
    "src/execution/everyinfra-client.test.ts",
    "src/execution/model-routing.test.ts",
    "src/prompt/templates/chatbox-surfaces.test.ts",
    "src/runtime/chat/chat-pi-loop.protocol.test.ts",
  ],
  "integration": [
    "src/integration/chat-research-worker.test.ts",
    "src/integration/chat-everyinfra-worker.test.ts",
  ],
};
const root = resolve(import.meta.dirname, "../../..");
const selected = process.argv.slice(2);
for (const group of selected.length ? selected : Object.keys(suites)) {
  assert(Object.hasOwn(suites, group), "未识别的测试分组");
  const cwd = resolve(root, group === "integration" ? "backend" : group);
  const args = [...suites[group]];
  const run = (command, params, stdio) => spawnSync(
    process.execPath, ["node_modules/vitest/vitest.mjs", command, ...params],
    { cwd, stdio, encoding:"utf8", env:{...process.env, NO_COLOR:"1", CI:"1"} },
  );
  if (group === "ai-worker") {
    args.push("-t", "^(?!.*Chromium)");
    const list = run("list", [...args, "--json"], ["ignore", "pipe", "inherit"]);
    assert.equal(list.status, 0);
    const names = JSON.parse(list.stdout).map(row => row.name);
    assert(names.some(name => name.includes("T-1500 搜索引擎切换")));
    assert(!names.some(name => name.includes("Chromium")));
    console.log("Worker 已核对用例清单，共", names.length, "条，排除单独启动 Chromium 的用例");
  }
  const result = run("run", [...args, "--maxWorkers=" + (group === "integration" ? 1 : 2), "--retry=0"], "inherit");
  if (result.error) throw result.error;
  console.log(group, "exit", result.status);
  if (result.status !== 0) process.exitCode = 1;
}
