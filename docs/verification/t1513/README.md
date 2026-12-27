# Windows 账号读取与 Codex 会话初始化

2026-12-27。基线为 `e0b4599ec`，首轮优化为 `049c79433`。Mac 为 M2 Pro、32 GiB、macOS 26.2，Windows Orca 为 i5-1035G1、16 GiB、系统号 10.0.26300。两端均使用 Node 25.9.0、pnpm 10.32.1 和随包 Codex 0.159.3。[逐次记录](measurements.json) · [基线诊断](../../research/t1513/research.md) · [验收条件](../../features/t1513-codex-session-latency.md)

```text
提交 → 领取任务 → 新进程与配置核验 → 读取当前账号 → 新线程与权限核验 → 模型 → 首段正文
                   ↓                    ↓
        可提前禁用已核实的外部工具      已登录时需要确认远端工作区路由
        每个 worker 只记一组名称        不复用旧登录、旧线程或旧路由
```

## 实机结果

下表均为毫秒中位数，每格为旧版 → 优化版。样本极少，保留首次、离群值和两种顺序。每段独立取中位数，不相加推算端到端时间。

| 边界 | 各端各版本样本数 | Windows | Mac |
| --- | ---: | ---: | ---: |
| 无登录、两个 MCP 服务的启动检查 | 11 | 436.64 → 154.42 | 63.79 → 37.00 |
| 登录实机，创建会话到发出账号读取 | 5 | 476.73 → 166.59 | 88.74 → 50.19 |
| 同一轮的账号读取 | 5 | 10,994.86 → 8,134.02 | 1,441.09 → 1,384.61 |
| 同一轮的建线程 | 5 | 79.15 → 78.92 | 143.86 → 140.44 |
| 同一轮从开始至工具权限确认 | 5 | 11,562.18 → 8,387.23 | 1,671.04 → 1,580.76 |
| 固定上游先旧后新 | 11 | 1,438.52 → 1,147.94 | 807.99 → 769.81 |
| 固定上游先新后旧，最终代码 | 11 | 1,435.39 → 1,154.07 | 804.86 → 768.25 |
| 固定真实模型 `gpt-6.1-sol` | 4 | 24,429.22 → 22,708.79 | 6,516.82 → 6,647.99 |

账号阶段前的本地准备在两台机器分别缩短约 65% 和 43%。六次会话从 12 个 app-server 进程减少到 7 个，全部回收。首次、没有启用外部工具、非用户层、配置变化或新 worker 仍走原发现逻辑。配置冲突会关闭进程并恢复原发现流程，不能验证的权限仍拒绝。原 `account/read` 只有指定的 `-32603` 才允许同一进程重读一次。每次新开会话仍检查当前账号。

固定上游使用隔离数据库、真实提交、任务领取、worker、官方二进制、回环响应、正文事件和账本回读。两端两种顺序共 96 次，每次一次上游请求和一条账本记录。首轮观察后简化配置解析并补测并发和变化，第二轮采用最终代码。计时从服务提交至首段有效内容，模型目录的准备发生在计时前。真实组用公开算术题，核对完整短答和任务实际记录的模型。每组 4 次均纳入真实模型统计。两端固定型号共 16 次全部正确，Windows 优化后仍在 16.27 到 30.73 秒之间。Mac 约慢 0.13 秒，样本不足以确定真实线路变化。另保留 16 次默认型号测试，Windows 两组实际选中型号不同，不能用于提速结论。以上数字不包含浏览器绘制、安装和首次登录。

## 数秒延迟的来源

[官方账号逻辑](https://github.com/openai/codex/blob/rust-v0.159.3/codex-rs/app-server/src/request_processors/account_processor/workspace_routing.rs#L157-L417) 会联网确认工作区，`refreshToken:false` 仍会触发。在每台机器用全新连接、无鉴权 HEAD 检查同域名的同一路径，5 次均返回预期 405。Windows TCP 建连累计 9 至 15 毫秒，之后 TLS 中位耗时 5,229.64 毫秒，Mac 为 577.15 毫秒。它只作连接时间对照，不能用来证明具体某次带认证请求的耗时、服务端原因或 Windows 系统缺陷。

[官方首次读取限制](https://github.com/openai/codex/blob/rust-v0.159.3/codex-rs/backend-client/src/client.rs#L321-L350) 覆盖 GET 和正文，5 秒后可按系统代理策略重新连接。[仅诊断的对照](route-variant.mjs) 在确认当前 Windows 连接没有代理、PAC、自动发现或环境变量代理后，只在需要第二次启动且原设置无显式选择时比较。按两种顺序交替 6 对，默认 10,322.79 毫秒，临时关闭首次回退 5,179.69 毫秒，5 对更快，1 对更慢。切换代价是原生首次连接失败时少一次回退，云端配置也可能使用相同请求逻辑。本轮 `049c79433` 保持默认。后续权衡应单列结果。

## 复算与回归

- 无网络复算用 `node docs/research/t1513/verify.mjs` 和 `node docs/verification/t1513/verify.mjs`。在 `049c79433` 的产品源码上用后者加 `--check-source` 校验源码哈希。P95 取升序第 `ceil(0.95*n)` 项，这里的小样本等同最大值。计时器在参数校验前后各截点，Windows 首样两段有 0.86 毫秒重叠。保留未改动的测量值。
- 两份相同依赖的独立源码中，在 `frontend` 下执行 `node --import tsx ../docs/verification/t1507/codex-session.mjs --stub 12`。从候选的 `frontend` 执行 `node --import tsx ../docs/verification/t1513/session-pairs.mjs --local "$OLD/ai-worker/src/execution" "$NEW/ai-worker/src/execution" 6`。版本顺序为旧新、新旧，交替三次。启动和固定响应各去掉每版本首轮，保留原始数据。
- 在隔离副本 `qa-run` 准备同版依赖、后端迁移、合约、worker 和验证目录。导出 `git show e0b4599ec:ai-worker/src/execution/codex-app-server.ts` 至临时文件。在仓库根执行 `node docs/verification/t1513/prepare.mjs "$QA" "$OLD_FILE" gpt-6.1-sol`。从副本 `frontend` 分别执行 `node --import tsx ../docs/verification/t1513/through-chat-base.mts .. codex 12` 和 `through-chat-change.mts`，再交换执行顺序。两个 worker 使用相同入口和打包选项。
- 真实问答需已授权的本机登录和额度，先核对官方地址与已列出的型号。分别用 `node --import tsx ../docs/verification/t1513/native-turn-change.mts .. --live-gpt-6.1-sol 4 --second-set` 和 `native-turn-base.mts`。不传递密钥，不保存 RPC 正文。检查工作区、模型、回答、账本或回收失败应单列。
- 两端修改前的真实二进制探针均复现第二次启动仍需 2 次 `initialize`，预期为 1 次。修改后 15 个测试文件 Mac 300 通过，Windows 299 通过，按平台跳过 POSIX 组可读目录检查 1 项。双端 worker 类型检查通过。Mac 后端 13 个文件 143 通过，打包 4 个文件 59 通过，超时回归通过，边界扫描新增 0、基线 5。Ego Lite 在 Mac 上用独立数据库核对两个页面旅程各 9 项，验证输入、历史、尺寸、刷新和定位，页面旅程未请求真实模型。
- 初次 Windows 隔离副本未遵守 `USERPROFILE` 与 `AppData` 归属约束，工作区拒绝执行，上游请求为 0。修正夹具目录后重跑。一次精简测试副本缺少状态入口，补齐原文件再跑。Mac 一次反向脚本在启动前由路径检查拦下，在正确目录单独启动。没有放松生产约束或以这些未启动样本替换真实失败。
