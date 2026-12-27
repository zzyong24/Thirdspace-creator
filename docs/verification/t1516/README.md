# T-1516 流式正文和工具进度的写入验证

下面保留首轮单机实验。后续集成改动的耗时和范围见[Mac 与 Windows 复测](cross-platform.md)，页面行为见[交互与执行回归](../t1517/regression.md)。

带 4 MiB 图片字段的 Pi 聊天，每批正文写入中位数从 17.121 ms 降至 1.348 ms。服务仍在提交成功后通知订阅者，仍按原游标恢复。此次只测后端写入，不含点击、网络、模型推理、界面绘制和 Codex 正式答复。

## 入口和边界

```mermaid
flowchart LR
    A[Pi 聊天、普通生成、视觉评审] --> B[校验本批次结构]
    C[宿主工具进度] --> D[校验进度结构与大小]
    B --> E[锁定任务并核验执行权与调用]
    D --> E
    E --> F[依游标追加或原样重放]
    F --> G[按 sequence 回读]
```

- `append` 复用结算检查。顺序写入只取调用状态和两个末游标。旧批次仍以原始事件逐条比较，拒绝改写和部分覆盖。任务级 `sequence` 和调用级 `callIndex` 沿用已有唯一索引。
- 只有非展示事件或工具调用需要识别聊天归属。服务在受锁事务中核对 `execution_tasks.payload.modelInput.kind`，也检查由 `executionTaskId` 唯一关联的 `ai_tasks.inputData.kind`。任一标记为 `chat.run` 就禁止 Worker 代写宿主卡片。模型准入和输出校验保持原样。
- `appendWorkbenchProgress` 仍检查工作区、父任务、租约期限和工具执行权。普通聊天沿用既有准入投影，特殊准备任务仍保留原始来源校验。数据库仍可能读取大字段以检查归属，工具进度成本会随附件增加。
- Codex 进度和正式答复走独立路径。这次在服务层验证了 Codex 输入的事件权限，未测真实 Codex 会话或 Windows。

调用方位于 `ai-worker/src/execution/chat-worker-run.ts`、`worker-runtime.ts`、后端 `execution-video-visual-review.service.ts` 和 `chat-production-composition.ts`。计时从服务接到一批事件开始，到写入函数返回为止，不计 Worker 的 IPC 校验和宿主工具的执行过程。

## 同环境对照

2026-12-27，Apple M2 Pro，macOS 26.2 arm64，Node v25.9.0，PGlite 0.2.17 内存库，Drizzle 0.36.4，Zod 4.4.3。先测基线 `eec77ef479ef2310db1b43d4aaea1aa33d1f14b2`，再测本次代码。表中耗时为毫秒，顺序为改动前 → 改动后。

| 单批写入 | 图片字段 | P50 | P95 | P50 倍率 | 任务锁行字节 |
| --- | --- | ---: | ---: | ---: | ---: |
| 模型正文 | 无图 | 2.243 → 1.356 | 2.886 → 1.828 | 1.65× | 856 → 243 |
| 模型正文 | 128 KiB | 2.871 → 1.294 | 3.402 → 1.823 | 2.22× | 131993 → 248 |
| 模型正文 | 1 MiB | 6.349 → 1.462 | 18.938 → 1.918 | 4.34× | 1049500 → 249 |
| 模型正文 | 4 MiB | 17.121 → 1.348 | 48.467 → 1.792 | 12.70× | 4195228 → 249 |
| 工具进度 | 无图 | 4.558 → 3.956 | 5.333 → 4.736 | 1.15× | 853 → 327 |
| 工具进度 | 128 KiB | 5.092 → 3.890 | 6.693 → 4.693 | 1.31× | 131990 → 337 |
| 工具进度 | 1 MiB | 8.750 → 4.688 | 9.902 → 5.392 | 1.87× | 1049497 → 339 |
| 工具进度 | 4 MiB | 20.228 → 7.597 | 52.062 → 8.411 | 2.66× | 4195225 → 339 |

- 每档独立任务，固定种子合成难压缩的 base64 占位数据，大小指字段编码后的字节。真实入队、认领、账本预留和启动后，每批写一个短正文或一条不同的进度。预热 9 次，连续测 51 次，另取 1 次观测 SQL 和数据量。每档 61 条按顺序完整回读并核对内容、状态、调用和游标。
- 单独观测事务内 `tx.query` 调用，正文 6 → 3 次，进度 13 → 11 次。锁行字节取驱动返回行的 UTF-8 JSON 长度，仅用于比较应用层取数，不代表进程内存或磁盘读取量。
- 每批正文对整份冻结输入的 `safeParse` 为 1 → 0 次。旧版 4 MiB 输入在内存中单独校验的中位数为 1.860 ms。此对照单独测量，无法用总耗时减去它来精确分配其他开销。
- [原始数据](stream-results.json)保留全部样本，P95 取排序后第 49 项。两版分别计时 408 次并核对 488 条事件。此对照为单机串行样本，尾延时受系统负载、垃圾回收等影响。

## 复现和回归

在基线与当前提交的独立工作树内使用同一份 [脚本](stream-bench.mjs)。基线工作树需放入此脚本并保持相对路径。两端使用项目锁定依赖。输出中的 `source` 为按 stream、lease 顺序拼接两个服务文件、统一为 LF 后的 SHA-256。

```sh
cd backend && node --import tsx ../docs/verification/t1516/stream-bench.mjs
```

首次运行原版聚焦测试 19/19 通过。加入新测试后原实现 22 通过、3 失败。交错写入返回的最大单次查询结果为 600946 字节。未知版本和冻结输入丢失两例均接受了包含宿主工具卡的批次，回执为 `nextIndex=2`、`lastSequence=2`。修改后 25/25 通过，包含并发投递、落盘重开、暂停或取消、跨任务、旧凭证、重放冲突和普通生成。

```sh
git diff --check
cd backend && node ./node_modules/vitest/vitest.mjs run src/modules/execution/execution-stream.service.test.ts src/modules/execution/execution-lease.service.test.ts --maxWorkers=1 --retry=0 --no-cache
```

扩展回归 6 个文件共 106 个测试通过。实际 Worker 聊天逻辑连接本机回环 HTTP 夹具，覆盖有效结果、工具输出截断、429、同一步三轮失败暂停、手动恢复和账本幂等。与聚焦测试合计 131 个通过。

```sh
cd backend && node ./node_modules/vitest/vitest.mjs run src/modules/execution/execution-call-ledger.service.test.ts src/modules/execution/pi-chat-retry.test.ts src/modules/execution/pi-chat-retry.integration.test.ts src/integration/durable-chat-tool-ledger.test.ts src/integration/t1026-model-pause-worker.integration.test.ts src/integration/t1026-truncated-tool.integration.test.ts --maxWorkers=1 --retry=0 --no-cache
```

稀疏工作树缺少两个既有历史夹具，直接执行 `tsc` 时出现 3 条相关诊断。用 TypeScript 5.9.3 编译器 API 读取 `backend/tsconfig.json`，从 `git show HEAD:<路径>` 在内存中补齐 `docs/verification/t1217/fixtures/historical-intelligence.service.ts` 和 `docs/verification/t1229/historical-generation-bridge.ts`。1662 个入口文件均参与检查，两个夹具均已加载，诊断为 0。完整检出可直接运行以下命令。

```sh
cd backend && node ./node_modules/typescript/bin/tsc --noEmit --pretty false
```
