# Windows 慢连接账号核对与首段复测

后续的 [双端安装包实测与分段诊断](delivery.md) 使用最终构建 `b22f2f277`，包括真实点击、目录过期前后、失败与内存采样。本页保留初版源码对照。

2026-12-27。[取舍与规格](../../features/t1514-windows-account-routing.md) · [脱敏逐次记录](measurements.json) · [离线复算](verify.mjs) · [上一轮](../t1513/README.md)

本轮产品代码为 `92a725386`，包含 `049c79433` 的外部工具禁用名单优化。Windows Orca 为 i5-1035G1、16 GiB、10.0.26300 x64。Mac 为 M2 Pro、32 GiB、macOS 26.2 arm64。均为 Node 25.9.0、pnpm 10.32.1、随包 Codex 0.159.3。使用隔离目录、测试库和公开算术题。下表中的时间均为毫秒，各段独立取中位数。

```text
点击发送 → 页面提交 → 启动与配置 → 账号读取 → 临时线程与权限核验 → 模型 → 正文出现
                         │             │             │
           已核验的 MCP 名单可少开进程   慢直连才评估      可能等待远端模型列表
                                        ↓
                 新进程重验配置和登录，当前账号决定权限
```

## 1　Windows 直连策略的增量效果

比较开启名单优化的 `049c79433` 与 `92a725386`。两个批次、每台机器每版各 10 次交替、第二批交换起始版本。每批每版第一轮单列，剩 18 对。每次都调用真实 `account/read` 和 `thread/start`，校验工具并关闭进程。没有请求模型。

| 单次操作 | Windows 原策略 → 新策略 | Mac 原策略 → 新策略 |
| --- | ---: | ---: |
| 发出账号读取之前 | 167.72 → 481.55 | 51.42 → 52.22 |
| 账号读取含内部重读 | 10,197.38 → 5,176.57 | 1,391.28 → 1,408.39 |
| 开始至账号核验完成 | 10,368.33 → 5,655.55 | 1,442.16 → 1,482.57 |
| 建线程 | 2,578.98 → 4,905.30 | 131.30 → 135.92 |
| 开始至线程和权限核验完成 | 11,365.77 → 10,143.65 | 1,582.67 → 1,643.67 |

Windows 18 对全部符合直连优化条件，账号阶段的中位数下降 49.2%。完整初始化 12 对更快、6 对更慢。逐对先相减的节省中位数为 4,336.97，两个总体中位数相减为 1,222.12，二者统计含义不同。完整初始化样本最大值从 31,861.49 到 13,444.29，样本量不足以推断长期尾延迟。首次初始化两次分别为 16,142.15 → 16,064.84 和 15,707.28 → 16,623.65。Mac 没有运行检测，配对后完整初始化耗时中位数多 25.37。每个 worker 第一次仍使用原发现逻辑。

Windows 的账号阶段从第一次请求发出计到可用结果返回。原策略有一次比最后一次成功响应多约 15 秒，计入总时间。当时没有单独记录每个错误码，所以不将这次差额归因于特定错误。建线程大致分为两档，原策略 9/18 次、新策略 10/18 次在 4.7 秒以上，逐对比较的中位数只相差 0.61。不能据两档之间的中位数判断增加了 2 秒。官方[建线程流程](https://github.com/openai/codex/blob/rust-v0.159.3/codex-rs/core/src/session/mod.rs#L638-L661)会用到模型管理器，模型目录有[五秒限制](https://github.com/openai/codex/blob/rust-v0.159.3/codex-rs/model-provider/src/models_endpoint.rs#L43)及[缓存有效性约束](https://github.com/openai/codex/blob/rust-v0.159.3/codex-rs/models-manager/src/manager.rs#L606-L644)。现场计时符合这一现象，不能单凭计时证明每一次都在等目录。没有修改目录有效期、版本校验或账号隔离。

## 2　从点击到正确正文

此处基线为 `e0b4599ec`，对比两项优化一起生效的 `92a725386`。使用本地固定流式回复、测试配置中的两个外部工具和官方二进制。两端分别运行生产构建的页面服务、后端、执行器和本地上游。共用同一 Ego Lite 任务空间，页面由 Mac 绘制，Windows 经临时加密中继连接。3440 × 1370、设备像素比 1。此结果包括页面、服务和中继时间，未测 Windows 原生 WebView2 的帧率。

| 每台每版样本 | Windows 旧 → 新 | Mac 旧 → 新 |
| --- | ---: | ---: |
| 首次点击到正确正文，各 2 次 | 3,688.10 → 3,626.75 | 1,761.75 → 1,704.55 |
| 连续点击到正确正文，各 16 次 | 2,988.00 → 2,603.30 | 1,422.75 → 1,372.85 |
| 连续点击到正文出现后下一帧 | 2,989.25 → 2,605.60 | 1,424.40 → 1,374.25 |
| 点击后第一帧 | 19.00 → 19.80 | 17.45 → 20.70 |

按旧、新、新、旧执行，每组使用独立用户目录、9 次点击并刷新回读。72 次普通对话全通过。两端新版另各做 5 次账号定位，连续切换预填入口、提交、刷新和回读，分别为 2,515.60 和 1,321.10（包含首次）。82 次都是真实按钮事件、单次提交、单次上游请求、正确正文。64 次连续发送未观察到超过 50 毫秒的帧间隔，不能宣称页面绘制更快。固定回复没有真实网络提速。收紧直连准入之前，另有服务提交到正文的固定上游对照，去除首轮后每组 11 次，Windows 1,430.29 → 1,151.45，Mac 781.16 → 738.75。此组连同首轮共 48 次，均为一次调用、一条账本。

## 3　真实线路

每批统一指定 `gpt-6.1-sol`，从宿主提交到流中出现完整正确短答。模型目录预检在批次前，计时包含每次调用的账号确认。校验回答、回读、同任务重复提交、账本条数和实际执行型号。每批均计入两个轮转 worker 的首次发送。

| 机器和批次 | 旧版 | 新版 | 成功数 旧 → 新 |
| --- | ---: | ---: | --- |
| Windows 第一批 | 16,907.22 | 16,663.61 | 6/6 → 6/6 |
| Windows 第二批 | 32,845.00 | 26,535.03（仅两次成功） | 6/6 → 2/3 |
| Mac 第一批 | 6,407.32 | 5,976.95 | 4/4 → 4/4 |
| Mac 第二批 | 6,588.94 | 6,544.63 | 4/4 → 4/4 |

首批使用收紧资格之前的构建。第二批 Windows 第 3 次在 25,658.42 毫秒收到 `CODEX_SESSION_PRECHECK_REJECTED`，随即停止，不补齐失败分母。执行器计数末段显示单个默认进程，当轮没有检测或追加直连参数。早期夹具在这类错误上只写外层错误码，输出字段 `errors` 只计宿主回调，不能替代逐条检查 `ok`。当时未保存底层错误码，无法确定该次原因。

独立补测用原版与候选各 4 次初始化，另用最终版在同一台 Windows 记录 6 次真实问答的逐步耗时和协议码，均通过。6 次各一条账本，首段中位数 17,164.81，范围 16,213.17 至 30,619.91。两次启用直连后的账号读取为 4,076.96 和 3,871.59。四次默认策略为 4,853.50、2,636.16、14,505.00 和 10,770.69。每次都只有一次成功的 `turn/start`。扣除计时的 RPC 后仍有 11.75 至 15.87 秒，包括剩余本机执行、传输和模型等待，不可全部归因于推理。这 6 次没有覆盖此前那次失败。线路波动、批次样本不平衡和触发条件不同，真实首段不作倍数承诺。

## 4　资源、取舍与回归

[账号确认](https://github.com/openai/codex/blob/rust-v0.159.3/codex-rs/app-server/src/request_processors/account_processor/workspace_routing.rs#L157-L417)还会联网核验工作区。Windows 此次握手常接近 5.23 秒，超过[原生首次 GET 等待时间](https://github.com/openai/codex/blob/rust-v0.159.3/codex-rs/backend-client/src/client.rs#L321-L378)。已确认直连时重新建连也可能走同一条路。选择放弃这一次重连有代价。连接完全卡住时可能等到上层 15 秒超时，同进程的托管配置也可能受影响。保留认证、权限、现有取消与恢复。同进程只有 `account/read` 的 `-32603` 能重读一次。仅在读账号之前、初始化或配置明确拒绝参数时关闭本进程，再按默认参数启动一次。

仅在上次慢、当前默认配置和名单复核通过且为个人账号近期再次使用的情况下，才考虑更改本轮策略。沿用[官方 Windows 连接检查](https://github.com/openai/codex/blob/rust-v0.159.3/codex-rs/http-client/src/outbound_proxy/windows.rs#L50-L87)使用的 [WinHTTP 接口](https://learn.microsoft.com/en-us/windows/win32/api/winhttp/nf-winhttp-winhttpgetieproxyconfigforcurrentuser)。系统编译器产出的检测程序 3,584 字节，18 次中位数 55.91 毫秒，与启动重叠。没有新常驻进程或额外模型调用。命中时比 T-1513 额外开一次临时 app-server，账号前阶段中位数增加 314 毫秒。探针和子进程均检查退出。没有跨请求保存凭据或授权结论。

页面测试宿主峰值 RSS 以 MiB 计，Windows 旧 1,289 / 1,351、新 1,512 / 1,328，Mac 旧 1,424 / 1,396、新 1,826 / 1,634。两版在首次模型请求前已存在差异。不能据此排除资源回归。另用安装包每版 45 轮连续发送，定点回收后的驻留量单列，不将此组计时混入速度样本。

- 先复现文字入口、代理投影、配置资格、检测与装配缺失，再单独复现边界不明仍可能开启的情况，修复后复跑。两端 worker 同一组 16 文件，Mac 383 通过，Windows 382 通过并跳过一项 POSIX 目录权限测试。两端编译检测用例各 10 通过、装配各 13 通过、worker 类型检查通过。Mac 后端 13 文件 147 通过且类型检查通过，Windows 环境投影 8 通过。超时策略通过，边界扫描基线 5、新增 0。打包四文件 59 通过。
- 初次 Mac 精简副本缺解析模块，恢复原依赖再跑。Ego Lite 复验 T-1495、T-1497、T-1507，分别 8、9、9 项通过。T-1497 首次使用 Node 26 导航超时 90 秒，切回项目 Node 25.9.0 后通过。`pmem sync` 后快速对账仍报既有 T-1434 官网验收记录契约哈希不符，另有看板体积和 T-1420 行长告警。没有改动官网验收。

## 5　复现

1. 只做离线复算可运行 `node docs/verification/t1514/verify.mjs --check-source`，在上述候选的产品源码上核对哈希。`pairs[0]` 来自收紧条件之前的构建，留作记录。表 1 的两组来自 `pairs[1]` 和 `final`，两者执行器摘要一致。
2. 实机复现需同版本已授权登录和独立的 `qa-run` 副本。沿用 [T-1513 夹具](../t1513/README.md#复算与回归)，在 `ai-worker/comparison` 放入 `049c79433` 的 `ai-worker/src/execution`。先准备两份旧执行器，再构建当前 worker。在副本根运行下列命令。前两组只初始化并关闭线程。

```sh
node --input-type=module -e "import {stageExecutionWorkerRuntime} from './frontend/scripts/desktop/execution-worker-runtime.mjs';stageExecutionWorkerRuntime({repoRoot:process.cwd(),runtimeRoot:process.cwd()+'/desktop'})"
node docs/verification/t1514/session.mjs --reverse 10
node docs/verification/t1514/session.mjs --local 10
node docs/verification/t1514/prepare.mjs
node docs/verification/t1514/check-package.mjs desktop/frontend/runtime
```

3. 从副本 `frontend` 运行 `node --import tsx ../docs/verification/t1514/through-chat-candidate.mts .. codex 12`。固定上游使用隔离用户目录，Windows 上 `APPDATA` 和 `LOCALAPPDATA` 都在对应 `USERPROFILE` 内。真实请求用 `node --import tsx ../docs/verification/t1514/native-turn-candidate.mts .. --live-gpt-6.1-sol 6 --second-set`，将 `candidate` 换成 `base` 做对照。另一组去掉 `--second-set`，Mac 每组每版 4 次。追加诊断只在根目录以 `prepare.mjs --trace` 生成 `trace-candidate` 入口，统计方法耗时和错误码，不记录请求和回答正文。
4. 另建独立副本 `prod-a`，使用 `CI=1 CREATOROS_DESKTOP=1 CREATOROS_PACKAGE_BUILD_ONLY=1 pnpm -C frontend build`。执行 `node docs/verification/t1514/prepare-ui.mjs "$PROD_A" "$QA"`。沿用 [T-1507](../t1507/README.md) 的页面服务和 `click-round.mjs`，入口换为 `ui-base.mjs` 和 `ui-candidate.mjs`。普通问答每组 9 次，定位每组 5 次。不要在日常用户库执行。
