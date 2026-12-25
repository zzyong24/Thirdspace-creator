# 桌面升级、安装目录与响应速度回归

[双平台结论](../../research/t1498-1499-results.md) · [本地交互图](results.html) · [实测值](measurements.json) · [故障和任务](faults.json) · [安装包](packages.json) · [回归](regression.txt) · [初始失败](red.txt)

## 发行操作

首次升级需要先通过原下载渠道安装带更新器的版本。旧客户端不具备这个安装流程。这里说明如何准备后续版本，本次没有发布。

1. 为相同应用 ID、包和渠道准备严格递增的版本，锁定同一个源码提交。正式构建沿用已批准的 Bitwarden 发行材料和受保护的流水线。根签名与 Tauri 签名相互独立。禁止把测试用的临时信任材料带入发行环境。
2. 官方双端走 [desktop-release.yml](../../../.github/workflows/desktop-release.yml)，选择 `only=all`、`windows_capsule_mode=none`、`generate_updates=true`。安装器回归用独立的 `validate_installers=true`，默认关闭。渠道包走 [channel-package.yml](../../../.github/workflows/channel-package.yml)，指定目标包并打开 `generate_updates`，使用该包自己的地址和应用身份。没有配置更新的渠道不能安装官方包。
3. 检查 `signed-auto-update` 或 `signed-auto-update-<package_ref>`。对照本轮目标矩阵逐项核对平台、版本、字节数、SHA-256、更新器签名和发行签名。合并工具见 [desktop-update-release.mjs](../../../frontend/scripts/desktop/desktop-update-release.mjs)。人工下载用的 DMG 与自动升级用的应用归档分开保留。Windows 使用最终 NSIS 安装器。
4. 经授权发布时，先放不可变制品，例如 `desktop/<版本>/darwin-aarch64.app.tar.gz`、`desktop/<版本>/windows-x86_64-setup.exe`。在目标更新源逐个回读，确认 HTTPS 直接响应且内容与签名完全一致。最后原子切换同目录树根部的 `latest.json`。不得混放不同包和渠道。官方读取 `https://creatoros.aitongban.cloud/updates/latest.json`。渠道按构建固定的 `/updates/v2/packages/<包>/<渠道>/latest.json` 读取。工作流生成制品，不自动切换线上清单。
5. 用旧版本在独立目录先做一轮正常试装和一次拒绝。连通正常后才扩大覆盖。新版本必须同时达到资源验证通过和窗口可交互。异常时停止分发问题清单并保留上版，已失败的同版本不会被自动反复下载。已经成功升级的客户端修复时发布更高版本，不靠旧清单远程降级。

## 本机验证

Node 25.9.0、pnpm 10.32.1、稳定版 Rust、OpenSSL 3。Windows 还需要 MSVC、Windows SDK、NSIS 和测试进程的 Common Controls 清单。使用隔离的本地构建资料和临时目录。下面的 `scratch` 是本轮专用的已存在目录，`bundle` 是相同版本的 Tauri 构建输出。全部从仓库根目录运行。签名脚本内部生成临时材料，签完清理私钥。不要与日用安装或正式发行目录共用。

```sh
node docs/verification/t1499/summarize.mjs
cargo test --manifest-path frontend/src-tauri/Cargo.toml --lib

# 用测试程序走真实的应用替换或 NSIS 安装和试启动
export CREATOROS_TEST_UPDATE_DIR="$(node docs/verification/t1499/installer-smoke.mjs "$scratch")"
cargo test --manifest-path frontend/src-tauri/Cargo.toml --lib native_installer_smoke -- --ignored --nocapture

# 创建一个临时 HTTPS 源，另一个终端在 https.json 落盘后运行 Rust 测试
node docs/verification/t1499/https-smoke.mjs "$scratch"
export CREATOROS_TEST_HTTPS="$scratch/https.json"
cargo test --manifest-path frontend/src-tauri/Cargo.toml --lib isolated_https_release_smoke -- --ignored --nocapture

# 在相同系统测试完整包，按脚本返回的 rootDir 选择测试目录
pkg="$(node docs/verification/t1499/package-smoke.mjs "$bundle" "$scratch")"
export CREATOROS_TEST_PACKAGE="$(printf '%s' "$pkg" | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).rootDir')"
cargo test --manifest-path frontend/src-tauri/Cargo.toml --lib isolated_full_package -- --ignored --nocapture
```

Windows 用 PowerShell 的 `$env:变量名` 设置同名环境变量。可用 `cargo test --lib --no-run` 生成测试程序后，把清单嵌入该测试程序的专用副本，用副本直接执行上述过滤器和 `--ignored --nocapture`。测试结束关闭本次 HTTPS 源。本机测试证书仅传给单个测试客户端，不加入系统信任。完整包测试把当前版本模拟为 1.1.9，鉴别 1.2.0，故意回退到哨兵文件。Windows 不在日用系统上运行完整 NSIS 覆盖安装，真实安装行为由不写日用注册表的隔离 NSIS 验证。

## 安装目录与真实回复

用安装包配套的 `creatoros-server` 执行下列探针。macOS 使用在正常启动链中带 JIT 权限的内层可执行文件。Windows 从独立安装副本用 `CreatorOS.exe --creatoros-install-runtime` 生成运行目录。将 `runtime` 指向展开的 sidecar 根目录，`buildHome` 对应隔离本地测试构建的 HOME。需保留当次 Next 构建目录，供外置包探针逐项比对原始别名。探针从独立运行目录加载模块。

```sh
"$server" docs/verification/t1499/check-externals.mjs "$runtime"
"$server" docs/verification/t1499/readiness-smoke.mjs "$buildHome" "$runtime"
"$server" docs/verification/t1499/check-workers.mjs "$runtime" "$scratch" --probe
"$server" docs/verification/t1499/check-packaged-tools.mjs "$runtime" "$scratch"
```

去掉 `--probe` 可运行每种引擎 1 次首发加 30 次热运行。真实 Worker、任务记录和进程参与，模型响应来自本机固定服务。9 个 Worker 分别等待 IPC 就绪后断开。媒体探针只生成 12 帧无声测试图形并回读，不调用音频生成。

复测页面先按 [界面说明](../t1498/README.md) 使用同一 Ego Lite 任务空间，确保构建 Worker 时当前目录为仓库根目录。在 frontend 目录执行 `node --import tsx ../docs/verification/t1497/verify-model-flow.mjs --reuse`，按[既有发言脚本](../t1497/verify-model-flow.mjs) 的 `--turns=11 --probe-frames` 与 `--positioning` 分别测试助手和账号定位。故障用例一次一个，参数为 `--schema-fault`、`--auth-fault=401`、`--auth-fault=403`、`--stop`、`--reload-stop`、`--reload`。每轮核对真实点击、消息、上游请求数和刷新后的任务。原脚本默认启动开发服务。打包版记录使用相同页面操作，替换为独立安装服务和临时授权的本地测试入口。远程服务仅在测试期间通过指定机器与证书连接。数据不含账号令牌、证书或原日志。

`summarize.mjs` 只读取脱敏记录。加 `--write` 才刷新 `results.html`。样本总数、可见性、单次请求和任务幂等性有独立断言。首发和热运行分开统计，账号定位运行在助手之后，会复用部分系统缓存。不同机器、构建和链路不得直接相除作为优化倍数。

## 数据口径

- `measurements.json` 中页面计时的 `first` 指首段正确、可见并能被命中，`frame` 是再下一次动画帧，`clickFrameMs` 是从收到点击到第一个动画帧。连续帧间隔从第二帧起计算。页面提交数用浏览器记录核对，上游次数用隔离模型服务记录核对。Windows 两次开发服务各 11 条，Mac 与 Windows 的安装服务各 22 条，按账号定位或助手分组。
- `faults.json` 的 `installedWorkers` 将 Mac、Windows 分层包、Windows 普通包分别记为 `mac`、`windows`、`windowsFull`。这三个安装目录的结果均为 9 个 Worker 启动就绪，Codex 和 Pi 各生成一轮。忙碌保护、连续发送和页面帧间隔中的 Windows 安装目录使用分层包。
- `workers` 是单独的宿主测试。每条数组由同对象的 `columns` 标注。这里 `firstTextMs` 表示从宿主提交到读到首个正文增量，和页面首段定义不同。历史字段 `untilStopMs` 为上游结束写入的时刻减去首个正文增量读到的时刻。负数表示读到内容时服务端已结束写入，不能当作负延迟。CPU 和 RSS 字段是宿主进程的读数。
- 每组 30 条 Worker 热运行的 P95 取从小到大第 29 条。页面每组只测 10 条热发送，给出最大值和中位数，不估算全体用户 P95。不同系统使用各自进程和浏览器内的单调时钟。
