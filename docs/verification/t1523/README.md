# T-1523 指定动作传递验证

2026-12-27，基线 `5bf95f78e35f84e3d00bb254cc97feaf41c3ef51`。macOS 26.2 arm64、Apple M2 Pro、Node 25.9.0、Vitest 4.1.8。单 worker，关闭重试和测试缓存。

## 动作是否抵达

同批输入经 `chatWorkerInputSchema` 和 `runExternalChatInWorker` 正式入口，观察原生回合参数和 ACP 客户端的提示内容。使用隔离的宿主、客户端和账本测试替身，不连接用户账号或外部模型。比较基线与候选时，在独立基线工作树只应用候选中的两个测试文件改动，保留基线实现，运行下方命令并加 `-t T-1523`。

| 指定操作 | 原生 Codex 收到的名称 | ACP 收到的名称 |
| --- | --- | --- |
| 补全选题卡 | `topic_enrich` | `topic.enrich` |
| 填写创作简报 | `brief_fill` | `brief.fill` |
| 联合创作候选 | `work_creation_read` → `work_creation_propose` | `work.creation.read` → `work.creation.propose` |
| 参考已发作品生成封面 | `context_publications` → `cover_generate` | `context.publications` → `cover.generate` |
| 文章段落配图 | `material_generate` | `material.generate` |

- 修改前 5 种操作 × 2 个引擎，0/10 附加了与真实注册名匹配的指定指令。修改后 10/10。业务原文可能已经提及部分工具，这个指标只检查指定字段的传递。
- 新建回合在上述两端各读取一次宿主目录、启动一轮、结算一次。测试不让模型调用时，程序没有自行调用工具。普通对话附加 0 字符，原问题、工具历史和图片块保持原样。
- 原生与 ACP 各模拟一次工具请求被用户拒绝。仍先查审批，得到 `blocked`、`sideEffect: none`，没有实际生成候选。恢复用例继续核对原回合，没有重发根提示。指令抵达无法证明模型执行成功，仍以真实工具回执和用户采纳为准。
- 后端初次红测分别复现只剩读取仍被强制、只剩写入退回 `cover.generate`、段落配图工具缺席仍要求调用。只移除前置读取的测试在正式权限筛选函数的返回值撤掉这一项。其余场景直接使用当前引擎的实际工具定义。完整组合、独立封面和单节点段落配图保留。
- 宿主目录相较冻结版本缺项、名称相似或版本变化时，不强迫任何剩余步骤。原生还核对供应商名称碰撞。没有改变冻结工具范围或 Pi 的权限。

## 局部开销

下表只测从已有目录构造提示的时间，单位为微秒。每组 3 批预热后取 21 批的中位数，每批 500 次。普通路径的微小差异受预热和系统调度影响。

| 目录大小 | 原提示 | 原生普通 | 原生组合 | ACP 普通 | ACP 组合 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 7 | 0.585 | 0.578 | 0.983 | 0.283 | 0.985 |
| 100 | 0.271 | 0.277 | 0.835 | 0.270 | 1.892 |

参考已发作品生成封面的指令在两端各增加 140 个字符、334 个 UTF-8 字节。复用原生回调登记表和 ACP 的工具列表。计时不含目录 I/O、进程启动、模型生成或用户审批，不能换算为首字速度或推断费用。以下命令在仓库根执行。

```sh
node --import ./backend/node_modules/tsx/dist/loader.mjs --input-type=module - <<'JS'
import {externalChatPrompt} from "./ai-worker/src/execution/external-chat-worker-run.ts";
import {appendExternalChatAction} from "./ai-worker/src/execution/external-chat-prompt.ts";
import {chatToolProviderName} from "./contract/src/internal/chat-worker.ts";
const names = ["topic.enrich","brief.fill","work.creation.read","work.creation.propose",
  "context.publications","cover.generate","material.generate"];
function measure(fn) {
  const samples = [];
  let count = 0;
  for (let batch = 0; batch < 24; batch++) {
    const start = performance.now();
    for (let i = 0; i < 500; i++) count += fn().length;
    if (batch >= 3) samples.push((performance.now() - start) * 1000 / 500);
  }
  if (!count) throw Error("空提示");
  return +samples.sort((a,b) => a-b)[10].toFixed(3);
}
for (const size of [7,100]) {
  const tools = Array.from({length:size}, (_,i) => ({name:names[i] ?? "extra."+i,version:"v1"}));
  const listed = [...tools].reverse();
  const input = {tools, system:"业务说明", messages:[{role:"user",content:"原文".repeat(500)}]};
  const seq = { ...input, forcedTool:"context.publications", forcedToolSequence:["context.publications","cover.generate"] };
  const base = () => externalChatPrompt(input, []);
  console.log({size, baseUs:measure(base)});
  const native = new Map(listed.map(tool => [chatToolProviderName(tool.name),tool]));
  for (const [engine, directory] of [["native",{native}],["acp",{mcp:listed}]]) {
    const make = task => appendExternalChatAction(base(), task, directory);
    console.log({size,engine,plainUs:measure(() => make(input)), orderedUs:measure(() => make(seq)),
      addedChars:make(seq).length-base().length, addedBytes:Buffer.byteLength(make(seq))-Buffer.byteLength(base())});
  }
}
JS
```

## 回归

```sh
(cd ai-worker && node ./node_modules/vitest/vitest.mjs run src/execution/external-chat-worker-run.test.ts src/execution/codex-external-chat-native-run.test.ts src/execution/codex-acp-worker-run.test.ts src/execution/external-chat-tools.test.ts src/execution/external-task-mcp-bridge.test.ts --maxWorkers=1 --retry=0 --no-cache)
(cd backend && node ./node_modules/vitest/vitest.mjs run src/modules/ai-runtime/chat-assembly.test.ts --maxWorkers=1 --retry=0 --no-cache)
```

原基线 Worker 79 例、后端 114 例通过。增加最初的动作对照后，有 10 个 Worker 场景和 3 个后端场景如预期失败。候选最终 Worker 104/104、后端 120/120 通过。`git diff --check` 通过。

Worker 全量 `tsc --noEmit` 通过。后端两个变更文件的 TypeScript 语法和语义检查为 0 条诊断。当前稀疏树没有检出 `docs/verification/t1217/fixtures/historical-intelligence.service` 和 `docs/verification/t1229/historical-generation-bridge`，后端全量类型检查在这两个历史导入及其调用处产生 3 条诊断，需完整树复核。未在 Windows 或真实用户数据上执行。
