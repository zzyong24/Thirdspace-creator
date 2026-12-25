# T-1480 前置验证记录

**当前状态：Intel 开发 DMG 已生成，原生 Intel 冷启动和激活页输入通过；用户反馈已实际激活并打开应用。这不是正式分发包。** 用户在 2026-11-20 取消 `13.0` 硬要求。实测机为 Intel Core i7-9750H、`x86_64`、macOS `26.7.3`（`25G342`）。不把这一系统版本的结果推广为全部旧系统通过。

- 官方 Node `25.9.0` Intel 归档 SHA-256 `824d667ee88ca3e10e9917c9032937e6d1f5042aeb32affd145702d9ff877704` 校验通过；测试机上的 Node 与本机提取文件哈希一致。真跑返回 `v25.9.0`、`x64`、ABI `141`、V8 `14.1.146.11-node.25`。
- 在同一 Intel 机运行 WKWebView 探针，返回 `domClick=true`、`colorMix=true`，计算色为 `oklch(...)`，OS `26.7.3`。这只证明系统控件和固定版本 Node 可用，不等同于实际 CreatorOS 的安装或启动。

## Chromium 选路与构建

- 生产基线 `0a7cd08f6fd7d3bd09239c73181b2ac466014051`，仅增加两处 `darwin/x64` Chromium 选路：优先 `chrome-mac-x64`，保留旧 `chrome-mac`；找不到时按各入口原有路径兜底，不选择错误架构的 ARM 文件。发布矩阵、锁文件、运行时版本和 Tauri 基础配置保持原样。独立 SPEC 回执 `82831e32eee0`；两处代码独立复核无阻塞。
- RED：采集和渲染的每组 5 个用例中各有 3 个按预期失败（选中 ARM 而非正确 Intel 或兜底），Apple 芯片和 Windows 样例通过。GREEN：采集/浏览器生命周期 20 项、视频渲染 36 项、本地打包及正式 workflow 等既有脚本 58 项通过。
- 使用隔离源码及 `HOME`，`pnpm install --frozen-lockfile`、Cargo 离线锁定解析、现有 `desktop:package-local` 均成功。Cargo 公开归档和版本元数据逐一匹配原锁文件，锁文件哈希与 `HEAD` 一致，未改项目依赖。生产文件相对构建基线的差异 SHA-256 为 `e9936c1b1ee62ea8ada4e9e03f902008aa8e62ad46b102e518f0806c3ab0d11f`。
- 两个 Chromium、随包 Node、FFmpeg、FFprobe、Whisper ONNX 绑定及 Codex 的选用文件均核对为 Intel。`pi-tui` 同时提供按架构区分的 x64 和 ARM 变体；通用库含 x86_64 slice。随包 Node 和 Tauri 外壳均为 `x86_64`、`minos 13.5`；此数值是二进制声明，不是 13.5 的真机验收。
- 超时门静态检查扫描 2957 个文件、无失败项。整套回归在沙箱内受 `127.0.0.1` 监听限制；放行后除 HyperFrames 公共 CLI 在 Rosetta 隔离环境中 `SIGABRT` 外其余各组通过。ARM Node 复跑虽报绿但日志是异架构 Sharp 加载错误，不计通过。对最终包的随包 Node 和 HyperFrames CLI，在原生 Intel 机的拒绝网络沙箱里实测 `--browser-timeout 1` 正确以退出码 1 拒绝，并明确提示最短 120 秒；全门不冒绿。

## 制品和原生启动

- 文件：`CreatorOS-1.2.0-Intel-dev.dmg`（933203670 bytes）；SHA-256 `83299fd567292ee483d2e5c70154b364fee1bce978c36b664aab17f27024fe68`，本机 `hdiutil verify` 为 `VALID`，Intel 机收到的同一文件哈希一致。
- 从该 DMG 复制到独立测试目录的 `.app` 通过外层 `codesign --verify --deep --strict`（ad-hoc）；应用冷启动时以隔离 `HOME` 解压并校验 sidecar，实际运行 `v25.9.0/x64`，系统 WKWebView 记录 `MAIN_PAGE_LOAD_FINISHED` 至 `/activate`。用户确认激活码输入框响应，未提交或验证激活；激活后的首页和业务操作不算已验。
- 开发包的解压内层 `server.app` 额外 `codesign --deep --strict` 返回 `code has no resources but signature indicates they must be present`。本地开发链只对外层应用 ad-hoc 封装，没有执行正式 Developer ID 资源签名或公证。该检查不冒充通过，不将本地包当作可发的正式包。
- 原 `/Applications/CreatorOS.app` 仍是原 ARM 版；未覆盖或删除。真机的日常 CreatorOS 数据目录仍不存在，实测所有 app data 在本轮隔离 `HOME`。Apple 芯片与 Windows 产物未重打、未更换。快速只读对账保留范围外 T-1434 `contract_sha` 旧错误及两条看板警告。

## 2026-12-02 安装到 Intel 测试机的应用程序目录

- 按用户本轮授权，将同一份 Intel 开发 DMG 传至测试机并核对 SHA-256；从只读挂载复制后核验应用签名、产品标识和 `x86_64` 架构，安装至 `/Applications/CreatorOS.app`。
- 从安装位置正常打开，本地服务报告 `SIDECAR_STARTUP_VERIFIED`，约 86 秒后 WKWebView 完成 `/activate` 加载。安装当次仅验证启动，没有代用户提交激活码。
- 原 ARM 应用移至测试机的备份目录，未删除。没有清空项目、数据库或激活数据，也没有修改系统安全设置。

## 2026-12-03 用户实机激活反馈

用户在上述 Intel Mac 上试用后反馈「能激活打开，看起来没什么问题」。反馈对应前一日安装的 Intel 开发候选，安装时核对的 DMG SHA-256 为 `83299fd567292ee483d2e5c70154b364fee1bce978c36b664aab17f27024fe68`。这是用户亲测，未代为重试激活，不记录激活码。只确认激活和打开，不作为采集、视频导出、公证或当前合并后源码的真机验收证据。

## 2026-12-03 合并后基线回归

- 基线 `822c5f790b24eff3e008e663a1f2a679618c6656` 加本任务两处 Chromium 修复及测试。两处生产改动的补丁哈希与旧包记录一致。Node `25.9.0`、pnpm `10.32.1`，在 Apple 芯片的隔离源码副本用锁文件安装依赖。
- 采集选路及 Chromium 生命周期 20 项、视频执行器 36 项、桌面打包脚本 58 项通过；`ai-worker` 和 `backend` 类型检查通过。完整 `node tools/timeout-policy/verify.mjs` 通过，静态扫描 2971 个文件；动态测试 178 项通过，1 项仅 Windows 用例按平台跳过。真实 HyperFrames CLI 拒绝 1 秒请求并明确提示 120 秒下限。
- 快速只读对账与基线控制面同为 T-1434 既有收据漂移和两条看板警告；评审回执与边界检查通过。这些是源码回归，没有重新构建 Intel DMG 或跑合并后制品、采集和视频导出的真机验收。

## 已取消的 13.0 前置目标

以下历史结果来自 Apple 芯片 macOS `26.6.2`（`25G83`）上的 Rosetta，不是原版 Ventura 的支持证据。

| 检查 | 实测结果 |
| --- | --- |
| [官方 Node v22.23.5 Intel 制品](https://nodejs.org/dist/v22.23.5/SHASUMS256.txt) | `node-v22.23.5-darwin-x64.tar.xz` SHA-256 `d68bf234a07781141dfca61ae4461c24560f70bd53223d76a41529eb02e8554e`，校验通过。`file` 为 `x86_64`；`otool -l` 为 `minos 11.0`；`otool -L` 只列出系统库和框架。 |
| Node 启动与 V8 缓存 | Rosetta 进程报告 `v22.23.5`、`darwin/x64`、ABI `127`、V8 `12.4.254.21-node.57`。分别用两个 Node 进程生成并读取 `vm.Script` 缓存，`cachedDataRejected=false`、输出 `42`；不是项目字节码或原生 npm 依赖验收。 |
| 系统 WKWebView 探针 | [探针](wkwebview-probe.swift)编译为 `x86_64`、`minos 13.0`，在本机成功创建真实 WKWebView。DOM 点击通过，`color-mix()` 可用，计算色为 `oklch(...)`。结果内的 OS 为 `26.6.2`；UA 即使显示 `Intel Mac OS X 10_15_7` 也不代表验证了 Intel 旧系统。 |

## 原版 13.0 复跑

1. 在目标机的已登录桌面会话运行 `sw_vers`、`uname -m`，记录 `ProductVersion=13.0`、实际 Intel 硬件及系统版本。不要用 Rosetta、更新后的系统 WebKit 或 Playwright 自带 WebKit 代替。
2. 校验官方 Intel Node 归档的 SHA-256 后，只在临时目录解包，无需系统安装。运行 `bin/node -p 'JSON.stringify({version:process.version,arch:process.arch,platform:process.platform,abi:process.versions.modules,v8:process.versions.v8})'`，记录退出码和输出。之后还需用同一 Node 验证实际 sidecar 及其原生依赖。
3. 在目标机运行 `wkwebview-probe`（在现有开发机交叉编译：`xcrun swiftc -parse-as-library -target x86_64-apple-macos13.0 docs/verification/t1480/wkwebview-probe.swift -o ./wkwebview-probe`）。记录 `domClick`、`colorMix`、`computedColor` 等结果。在不支持 `color-mix()` 的情况下，探针应保留 `rgb(21, 41, 61)` 回退。探针通过后仍须验证实际生产构建的界面与交互，不能用探针代替产品测试。

这组历史 `13.0` 探针没有生成或安装 CreatorOS DMG，不作为现行 Intel 候选验收证据。
