# T-1527 任务准入查询对照

Mac 实测中，Codex v2 空历史任务的两次业务任务读取合计从 23,854 字节降到 216 字节。单次准入耗时中位数从 3.0194 ms 降到 2.9138 ms，降幅 3.5%。这组数据只衡量准入检查，无法据此推算模型或界面响应速度。

```mermaid
flowchart LR
    A[读取工作区所需字段] --> B[核对账号和成员版本]
    B --> C[按原顺序锁定任务并核对租约]
    C --> D[重新读取工作区所需字段]
    D --> E[再次核对账号和成员版本]
```

## 读取范围

- `private-collector-admission.service.ts` 原先读取整个 `ai_tasks`，包含模型路由等运行数据。现在只取原执行和工作区映射的八个字段以及必要的作业信息。锁前和锁内各查一次。没有新增缓存或更改任务、组、成员、归档及采集作业的授权条件。
- 普通任务不使用 `inputData`。调度任务的对象输入只取 `jobId`，保留 JSON 类型。实测 PGlite 和 Drizzle 组合会将单独映射的 JSON 字符串 `"123"` 解码成数字。用包含该键的对象传递，避免丢失字符串 ID，也避免数字值被当作合法字符串。
- 当调度输入整段为字符串时，原列解码器可能再解析出对象。保留这种输入的原值和解码方式，合成兼容用例覆盖这一行为，未调查实际用户数据。检查作业时仍核对真实账号、作业种类、工作区和成员版本。
- 业务任务不存在或与执行任务不匹配时，仍按原执行任务核对工作区，不授予业务任务的归档例外。非 AI 任务路径和 `assertPrivateCollectorJob` 返回的完整作业不变。

## 同机测量

2026-12-28，Apple M2 Pro，macOS 26.2 arm64，Node 25.9.0，PGlite 0.2.17 内存库，Drizzle 0.36.4。基线 `f6ecb18844c34b57ae3fac6494c73284c4c5b9e7`，在同一隔离工作树先测基线，再测本次修改。每格按基线 → 修改后排列。

| 任务 | 两次业务行字节 | 全部结果行字节 | P50（ms） | P95（ms） |
| --- | ---: | ---: | ---: | ---: |
| Pi 旧协议，空历史 | 1,450 → 216 | 2,208 → 974 | 2.8600 → 2.8196 | 3.0530 → 3.1040 |
| Codex v2，空历史 | 23,854 → 216 | 24,612 → 974 | 3.0194 → 2.9138 | 3.1735 → 3.0504 |
| Codex v2，500 条历史 | 39,854 → 216 | 40,612 → 974 | 3.0947 → 2.8575 | 3.2863 → 3.0639 |

- 通过实际聊天提交器、领取服务和 `createExecutionLeaseService.validate(ref, "admission")`，使用本地合成账号 ID。Codex 冻结 56 个路由项，历史档写入 500 条合成消息。准备任务和消息不计时。未使用真实账号、模型、网络或外部数据库。
- 每版每档独立预热 5 组，计时 31 组。每组串行 5 次完整准入，取组内单次平均，保留 4 位小数。P50、P95 为 31 个组均值排序后第 16、30 项。此次 Pi 的 P95 增加 0.0510 ms，不能推断每次都更快。
- 每档另测一次查询数量和结果大小。两版均有 8 次事务内 SQL 查询、1 次任务行锁查询和 2 次业务任务复核。探针统计 PGlite 返回的每组 `rows` 经 `JSON.stringify` 后的 UTF-8 字节数，不包含列描述、协议或库内操作。范围与磁盘读写量和进程内存占用不同。
- 仅记录本次 Mac 样本。Windows 及完整聊天链路由集成验收单独记录。

## 复现

在相同依赖的基线与候选检出中使用同一份[脚本](admission-bench.mjs)，基线需将脚本放在相同相对路径。下列命令从仓库根目录开始。输出最后一行是 JSON，`source` 为服务文件统一换行到 LF 后的 SHA-256。

```sh
cd backend && node --import tsx ../docs/verification/t1527/admission-bench.mjs
```

从仓库根目录按[原始数据](admission-results.json)复算。

```sh
node --input-type=module - <<'JS'
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const data = JSON.parse(readFileSync("docs/verification/t1527/admission-results.json"));
for (const key of ["before", "after"]) {
  const { count, rows } = data[key];
  for (const row of rows) {
    const sorted = [...row.ms].sort((x, y) => x - y);
    assert.equal(sorted.length, count);
    assert.equal(sorted[Math.floor(count / 2)], row.p50);
    assert.equal(sorted[Math.ceil(count * .95) - 1], row.p95);
    assert.deepEqual([row.sqlCount, row.locks, row.admissionBytes.length], [8, 1, 2]);
    const read = row.admissionBytes.reduce((sum, bytes) => sum + bytes, 0);
    console.log(key, row.engine, row.history, read, row.allRowBytes, row.p50, row.p95);
  }
}
JS
```

## 验证

原聚焦命令共 2 个已有文件，11 例通过。新增测试后，基线 14 例通过、2 例失败。聊天与私有采集的合成大字段让单次业务行分别达到 128,395 和 128,403 字节，均超过用于捕获整行读取的 1,024 字节断言。该阈值只用于固定样本。修改后 3 文件 16 例通过，扩展 8 文件 180 例通过。覆盖锁前和锁内顺序、归档例外、旧格式、作业 ID 类型、缺失与错配、过期成员与账号、聊天调度、事件流及消息提交。TypeScript 5.9.3 无诊断。

```sh
git diff --check
(cd backend && node ./node_modules/vitest/vitest.mjs run src/modules/scheduling/private-collector-wechat-admission.test.ts src/modules/scheduling/private-collector-admission.service.test.ts src/modules/execution/execution-lease.service.test.ts --maxWorkers=1 --retry=0 --no-cache)
(cd backend && node ./node_modules/vitest/vitest.mjs run src/modules/scheduling/scheduling.service.test.ts src/modules/ai/chat-turn-submission.service.test.ts src/modules/ai/chat-turn-completion.service.test.ts src/modules/ai/external-chat-turn.service.test.ts src/modules/ai/external-group-chat.integration.test.ts src/modules/execution/chat-worker-dispatcher.test.ts src/modules/execution/execution-stream.service.test.ts src/modules/platform-account/account-group.integration.test.ts --maxWorkers=1 --retry=0 --no-cache)
(cd backend && node ./node_modules/typescript/bin/tsc --noEmit --pretty false)
```
