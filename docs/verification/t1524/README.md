# T-1524 Codex 调用绑定实测

在含 4 MiB 图片字段的聊天任务中，登记一次用量的中位数从 134.122 ms 降到 86.528 ms。写回任务的 SQL 参数从 4,210,199 字节降到 341 字节。这里测量后端保存调用记录，不含模型、用户点击、首段展示或网络。

```mermaid
flowchart LR
    A[锁定完整任务] --> B[核验执行权、账本和回合身份]
    B --> C[只传当前调用的 JSON]
    C --> D[数据库更新 codexCalls 中该条记录]
    D -->|回合绑定| E[按原账本计算并返回预算状态]
    D -->|工具登记| F[返回工具绑定]
```

## 改动与界限

- `execution-codex-call.service.ts` 的工具登记和回合绑定共用一次局部写回。首次创建或没有有效父对象时沿用原对象展开方式构造 `codexCalls`，已有父对象时用参数化路径更新当前调用。保留其他绑定、路由和输入。
- 保留原事务、锁顺序和完整任务校验。数据库仍可能重写整行。应用仍然读取完整任务，并会传输当前调用已有的工具记录。不能据此推算内存或磁盘写入节省量。
- 当前测试以正式服务加合成输入核验数据路径。没有接入公网 Codex、真实账号或 Windows 客户机。登记工具参数不代表执行工具，用户审批和业务写入仍由原服务负责。

## 同环境对照

2026-12-27，Apple M2 Pro，macOS 26.2 arm64，Node v25.9.0，PGlite 0.2.17 内存库，Drizzle 0.36.4。基线 `5bf95f78e35f84e3d00bb254cc97feaf41c3ef51`，随后在同一工作树测本次代码。表中耗时为毫秒，顺序为基线 → 改动后。

| 冻结图片字段 | 调用 | P50 | P95 | 任务写参数字节 |
| --- | --- | ---: | ---: | ---: |
| 无图 | 线程与回合 | 2.975 → 2.831 | 3.455 → 3.550 | 15630 → 133 |
| 无图 | 工具登记 | 5.286 → 5.240 | 5.969 → 5.818 | 15775 → 273 |
| 无图 | 用量 | 3.219 → 2.978 | 3.860 → 3.419 | 15843 → 341 |
| 无图 | 模型事实 | 2.945 → 2.678 | 3.469 → 2.994 | 15901 → 399 |
| 128 KiB | 线程与回合 | 7.484 → 5.401 | 9.060 → 6.233 | 146754 → 133 |
| 128 KiB | 工具登记 | 9.958 → 7.798 | 11.656 → 8.543 | 146899 → 273 |
| 128 KiB | 用量 | 7.716 → 5.736 | 10.194 → 7.434 | 146967 → 341 |
| 128 KiB | 模型事实 | 7.475 → 5.435 | 10.132 → 7.215 | 147025 → 399 |
| 4 MiB | 线程与回合 | 141.498 → 88.056 | 177.623 → 106.125 | 4209986 → 133 |
| 4 MiB | 工具登记 | 140.334 → 79.030 | 189.142 → 96.044 | 4210131 → 273 |
| 4 MiB | 用量 | 134.122 → 86.528 | 270.547 → 124.969 | 4210199 → 341 |
| 4 MiB | 模型事实 | 135.889 → 75.943 | 201.236 → 111.543 | 4210257 → 399 |

同一任务四次调用耗时分别相加再取中位数，无图 14.591 → 14.008 ms，128 KiB 33.495 → 25.148 ms，4 MiB 582.398 → 337.846 ms。无图线程绑定的 P95 增加 0.095 ms。样本量和系统负载会影响尾延时，不据此推断所有请求都会提速。

1. 每档使用真实聊天提交、v2 路由冻结、领取、外部调用预留、准备和开始流程。每次建立全新任务，依次首次绑定线程与回合、登记一项工具、更新用量、记录实际模型。图片字段由固定种子生成，大小指合成 base64 字段长度，未测试图片解码。
2. 每版每档预热 3 个任务，计时 21 个，另用 1 个任务统计参数。只计 `createExecutionCodexCallService.invoke` 的完整异步返回。P50 和 P95 取第 11 和第 20 项。任务写参数统计 `UPDATE execution_tasks SET payload` 的全部字符串参数 UTF-8 长度，包含键和任务 ID，不含 SQL 文本、读取结果、其他表或数据库内部成本。
3. 每版共 75 个任务，300 次写入均在计时结束后读取并逐字段核对整行，含冻结输入、预算、状态和当前调用。另核对调用账本、已用令牌、预算返回和 `readCodexCall` 的回读。

## 复现与验证

在两个独立检出中使用相同锁定依赖和同一份 [测试脚本](binding-bench.mjs)。基线检出需把脚本放到相同相对路径。输出的 `source` 是服务文件统一换行为 LF 后的 SHA-256。

```sh
cd backend && node --import tsx ../docs/verification/t1524/binding-bench.mjs
```

可在项目根目录直接核对[原始数据](binding-results.json)中各调用的分位数，计算每档四次调用总耗时的 P50、P95。

```sh
node --input-type=module - <<'JS'
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const result = JSON.parse(readFileSync("docs/verification/t1524/binding-results.json"));
for (const version of ["before", "after"]) {
  const { count, rows } = result[version];
  const stats = ms => {
    assert.equal(ms.length, count);
    const sorted = [...ms].sort((a, b) => a - b);
    return [sorted[Math.floor(count / 2)], sorted[Math.ceil(count * .95) - 1]];
  };
  for (const { bytes, ...operations } of rows) {
    const totals = Array(count).fill(0);
    for (const { ms, p50, p95 } of Object.values(operations)) {
      assert.deepEqual(stats(ms), [p50, p95]);
      ms.forEach((value, i) => { totals[i] += Math.round(value * 1000); });
    }
    console.log(version, bytes, stats(totals).map(us => us / 1000));
  }
}
JS
```

原命令基线 19/19 通过。加入测试后 20 通过、3 失败。缺少绑定、旧值为 null、已有其他大调用的写入参数数组经 JSON 序列化后分别达到 180746、180746、360837 字节。这个断言包含数组及 JSON 转义开销，和上表的参数长度口径不同。改动后 23/23 通过，覆盖原锁、预算、并发、重复、身份冲突回滚及取消后结算。

```sh
git diff --check
cd backend && node ./node_modules/vitest/vitest.mjs run src/modules/execution/execution-codex-call.service.test.ts src/modules/execution/execution-codex-chat-tool.test.ts src/modules/execution/codex-read-recovery.test.ts --maxWorkers=1 --retry=0 --no-cache
```

扩展回归 7 文件 175/175 通过，包括真实 Worker 进程接本地只读 Codex RPC 夹具、原线程恢复、错误停止、图像、工具证据及混合模型路由。测试构建 CJS 夹具时出现 4 处既有 `import.meta` 兼容性警告。

```sh
cd backend && node ./node_modules/vitest/vitest.mjs run src/modules/execution/codex-read-recovery.integration.test.ts src/modules/execution/codex-chat-stop-recovery.test.ts src/modules/execution/execution-codex-research-evidence.test.ts src/modules/execution/execution-model-identity.service.test.ts src/modules/execution/execution-asset-result.service.test.ts src/integration/model-routing-mixed-execution.integration.test.ts src/modules/execution/execution-lease.service.test.ts --maxWorkers=1 --retry=0 --no-cache
```


类型检查使用 TypeScript 5.9.3 和原 `backend/tsconfig.json`，通过 `git show HEAD:<路径>` 在内存中补齐稀疏工作树未检出的 `docs/verification/t1217/fixtures/historical-intelligence.service.ts` 与 `docs/verification/t1229/historical-generation-bridge.ts`。1662 个入口文件，两个夹具均加载，0 诊断。
