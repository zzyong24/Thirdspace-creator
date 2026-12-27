# T-1522 原生 Codex 正文与过程消息验收

2026-12-27。基线 `5bf95f78e35f84e3d00bb254cc97feaf41c3ef51`，macOS 26.2 arm64，Node 25.9.0、Vitest 4.1.8、TypeScript 5.9.3，按单 worker 依次执行各组测试。比较的是正文正确性和调用次数。使用实际 `runCodexNativeTurn`、`recoverCodexNativeTurn` 及本地合成 AppServer 协议事件，未登录真实账号、调用模型、访问网络或运行 Windows 实机。

## 原因与处理

完整回合和恢复读取共用 `completedResult`。原实现找不到 `final_answer` 时拼接全部助手消息，导致进度被当作终答。现在先校验原线程、原回合及重复编号冲突，再根据结构化阶段选择正文。明确的终答优先，只有未标阶段或阶段为 `null` 的旧消息可以兜底。明确终答全为空白时不回退旧消息。无文字也无已完成图片则沿用 `CODEX_TURN_RESULT_UNKNOWN`，由原账本继续核对。

保留段落顺序和缩进，在拼接前计入两个换行，原上限 2,000,000 个 UTF-16 代码单元不变。图片仍由既有资产端口校验和保存。增量仍可走进度回调，不参与结果正文。外部聊天继续先结算再提交，本次没有改变展示协议或引入新回合。

## 同机前后对照

各行独立调用。下表中的“回合启动数”统计 `turn/start` 次数，“补读数”统计 `thread/read` 次数，两列在改动前后均相同。分段用斜线简写，实际分隔符为两个换行。“未确认”对应 `CODEX_TURN_RESULT_UNKNOWN`。

| 输入 | 原输出 | 新输出 | 回合启动数 | 补读数 |
| --- | --- | --- | --- | --- |
| 完整回合只有过程 | 过程 | 未确认 | 1 | 0 |
| 恢复只有过程 | 过程 | 未确认 | 0 | 1 |
| summary、notLoaded 各自补读后只有过程 | 过程 | 未确认 | 各 1 | 各 1 |
| 完整回合混合旧正文 | 过程 / 旧正文 / 未知阶段 / 末段 | 旧正文 / 末段 | 1 | 0 |
| 恢复混合旧正文 | 过程 / 旧正文 / 未知阶段 / 末段 | 旧正文 / 末段 | 0 | 1 |
| 仅未知阶段 | 未知阶段 | 未确认 | 1 | 0 |
| summary 已有可信终答 | 终答 | 终答 | 1 | 0 |
| notLoaded 补读与旧事件同编号 | 过程 / 旧正文 | 旧正文 | 1 | 1 |
| notLoaded 已有完成图片 | 过程、1 图 | 空正文、1 图 | 1 | 0 |
| 恢复图文 | 未知阶段 / 末段、1 图 | 末段、1 图 | 0 | 1 |
| 同编号冲突、仅增量、未完成回合 | 未确认 | 未确认 | 各 1 | 各 0 |
| 混合工具与已完成消息 | 旧正文 / 第二段 / 过程记录 | 旧正文 / 第二段 | 1 | 0 |

混合工具场景另核对一次工具调用和一次合计 7 token 的模拟用量回执，前后完全一致。图片检查至原生回合返回的编号、内容与数量，未执行真实生图。

## 复现

在两份独立工作树分别检出基线和本提交，用本提交的 `ai-worker/src/execution/codex-native-turn.test.ts` 覆盖基线的同名测试，保留基线实现。使用相同依赖，从各自根目录运行以下命令（bash 或 zsh）。

```sh
cd ai-worker
node ./node_modules/vitest/vitest.mjs run src/execution/codex-native-turn.test.ts src/execution/codex-external-chat-native-run.test.ts src/execution/external-chat-recovery.test.ts --maxWorkers=1 --retry=0 --no-cache
node ./node_modules/vitest/vitest.mjs run src/execution/{codex-native-turn,codex-external-chat-native-run,external-chat-recovery,codex-agentic-worker-run,codex-app-server,codex-workspace,codex-direct-check,codex-account-precheck,codex-acp-worker-run,durable-codex-provider,external-chat-tools,external-chat-worker-run,external-chat-binding,external-chat-images,asset-codex-worker-run,worker-runtime}.test.ts src/runtime/codex-provider-json-output.public.test.ts --maxWorkers=1 --retry=0 --no-cache
node ./node_modules/typescript/bin/tsc --noEmit --pretty false
git diff --check
```

原三组测试 105 例通过。第一次扩展后，原生回合文件 79 例通过、21 例失败。其中 20 例复现消息分类问题，另 1 例在工具授权确认前调用了工具。修正测试事件顺序后，分别使用原实现和本实现核对了混合工具场景，结果见表。追加独立的增量与未完成回合断言后，最终三组聚焦测试 139 例、完整列出的 17 组相关回归 486 例全部通过。两组统计有重合，不能相加。包级类型及差异检查均通过。

相关回归包括取消、身份、错误映射、同编号冲突、部分视图补读、工具和用量、旧格式、图片、Windows 平台模拟及 POSIX 目录行为。执行时 AI SDK 提示既有 `image` 内容类型已弃用，本次未改动输入协议。
