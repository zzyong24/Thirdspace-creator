# T-1518 助手交互验证

2026-12-27。基线 `eec77ef479ef2310db1b43d4aaea1aa33d1f14b2`，macOS 26.2 arm64、Apple M2 Pro、Node 25.9.0、Vitest 4.1.8、jsdom 29.1.1、React 19.2.4、`@ai-sdk/react` 4.0.9。单 worker，不重试，不使用用户数据、模型调用或浏览器。

## 可重复的对照

在独立的基线工作树只应用候选中的 `ai-copilot-interactions.test.tsx` 和 `live-chat-session.test.ts` 差异，保留旧生产代码。分别在基线与候选的 `frontend/` 执行以下命令。基线会在相应缺陷断言处失败。只测同一组公开调用路径，单独的 hook 测试随候选运行。

```sh
node ./node_modules/vitest/vitest.mjs run \
  src/features/copilot/ai-copilot-interactions.test.tsx \
  src/server/ai-runtime/live-chat-session.test.ts \
  --maxWorkers=1 --retry=0 --no-cache --disableConsoleIntercept -t T-1518
```

| 同一输入 | 基线 | 修复后 |
| --- | ---: | ---: |
| 第七项仍在运行，模拟 16 秒，任务查询 / 完成通知 | 1 / 0 | 2 / 1 |
| 首次慢读中连续结束两轮会话，查询 / 完成通知 | 1 / 0 | 2 / 1 |
| 100 条历史，预热一轮后 10 次相同结果，React Profiler 提交次数 | 10 | 0 |
| 上述 10 次提交累计 actualDuration | 65.696 ms | 0 ms |
| 12 个闲置会话各含 16 万汉字，读取活动会话 80 次，闲置正文读取次数 | 960 | 0 |
| 上述 80 次活动会话查询，P50 / P95 | 1.9346 / 2.2163 ms | 0.0063 / 0.0144 ms |

表中首次红绿对照取自同机同参数的两个单次运行。脚本通过 `unchanged-feed` 和 `idle-history` 输出当前数值。查询分位数按排序后第 40、76 个值计算。React 计时仅涵盖触发提交的渲染，未计网络耗时、浏览器绘制和首字等待。80 次查询只计时 `getLiveChatSession`，闲置消息的 text 访问器仅计数。测试固定校验工作量和结果，毫秒数随系统负载变化。不得将局部时长比折算为整机或模型提速。

## 行为与边界

- 原先仅检查前 6 项，现按已读取的一页 24 项内全部创作任务决定是否维持 8 秒轮询。保留首帧通知、关闭、恢复、取消语义，巡航和聊天回合不进入后台通知轮询。没有增加分页、执行请求或第三方依赖。
- 慢轮询期间继续原任务，命令只发一次，按钮保持忙碌至补读完成，并与同一时刻的流式结束合并。迟到响应不能覆盖切换后的组、项目引用、原对话回执。切组和卸载使待补读失效。
- 闲置体积只在已订阅的 Chat 上复用。同一数组收到变更通知、替换数组、无监听的适配器都重新计量。沿用 16 个闲置会话及约 4 MiB 的上限，保留活动会话、审批、未决任务保护和淘汰时解除订阅。
- 初始 5 个聚焦文件 328 例全绿。第一次加入 13 例有 9 个预期失败、4 个保护通过。随后单独复现首次相同回读多一次提交、同批 A→B→A 切换误接旧项目两项问题，修复后加入持续检查。三项独立 hook 测试覆盖读取失败时的主动刷新、同消息回执去重与切组后旧回调失效。

## 回归

```sh
node ./node_modules/vitest/vitest.mjs run src/features/copilot/ai-copilot-interactions.test.tsx src/features/copilot/ai-copilot-content.test.tsx src/features/copilot/task-notifications.test.ts src/features/copilot/use-copilot-task-feed.test.tsx src/server/ai-runtime/live-chat-session.test.ts src/server/ai-runtime/live-chat-session.consumer.test.tsx --maxWorkers=1 --retry=0 --no-cache
```

最终 6 个聚焦文件 345 例全部通过。再按对照命令运行 14 例，全部通过，重复提交和闲置正文读取均为 0，P50 / P95 为 0.0062 / 0.0144 ms。六个变更源码与测试文件的 TypeScript 语法和语义检查无诊断，采用项目 tsconfig、Next 全局声明与 src/test/setup.ts。ESLint 无错误，原助手组件仍有 8 个依赖与未使用变量警告。`git diff --check` 通过。

此候选的稀疏检出缺少 `frontend/public/courses` 及 `mcp-server`。LED-047 的 7 个文件 250 例通过，`topics-interactions.test.tsx` 在加载内置课程 JSON 时中止。全量 `tsc --noEmit --incremental false` 有 36 项缺失依赖及相关诊断，未补造文件或修改测试条件。上述两项由完整工作树再验。此处没有 Windows、桌面或真实账号旅程结论。
