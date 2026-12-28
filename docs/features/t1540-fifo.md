# 消除 Codex 账号状态排队回归的观测竞争

[1.3.1 主线验证](https://github.com/zzyong24/Thirdspace-creator/actions/runs/52267253134)后端第 7 分片在第三个会话出现前读取状态。独立执行 40 次重现 1 次。只调整已有公共链路测试，不改产品、账号、真实请求或超时上限。

等待真实业务事件，保留真实子进程、两槽并发、关闭前不应答、清理后才释放名额、三个请求全部到达和独立临时目录清理的断言。禁止通过重试掩盖问题。原六个场景全部通过，关闭重试多次验证同一用例，最后复核主线分片。

Mac 本机隔离目录使用真实状态子进程和测试 SDK。将等待条件从收到消息改为第三次会话实际建立，按请求编号核对清理和回复顺序。在 backend 中用 Vitest 指定 `src/modules/ai-runtime/local-codex-status-handoff.public.test.ts`、`--retry=0 --no-cache --configLoader runner` 和第三个 FIFO 用例，独立启动 40 次，通过数从 39 到 40。修复后用例耗时中位数 189.25 毫秒。整文件 6 项和 ai-worker 对应回归 24 项通过。这里没有发起真实模型请求。

冻结提交 `cebeaf2a5` 的[主线回归](https://github.com/zzyong24/Thirdspace-creator/actions/runs/52281805168) 29 项通过，包含原先出现排队时序问题的分片。
