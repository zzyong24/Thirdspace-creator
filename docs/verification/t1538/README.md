# T-1538 桌面增量更新验收

1.3.0 正式版公网 Windows EXE 共 913,129,565 字节，耗时 1,629.93 秒。[原发布记录](../t1537/README.md)里的时间来自 Mac 经公网上的完整下载，和 Windows 本机安装时间分开。2026-12-28 对正式文件按偏移 0 和 1,310,720 各取 1,024 字节，第二次带 If-Range。两次均返回 206、相同的强 ETag 和正确的总长度与范围。

## 对照与复现

在同一台 Apple 芯片 Mac 以 Node 25.9.0 用系统归档工具分别从发布版提取两份 sidecar.tar.gz。Windows 用 7-Zip 只取 NSIS 里的原文件，Mac 从已安装应用和已签名更新归档的 Contents/Resources 中取。依次解 gzip，将原 tar 字节流送入 [packStream](../../../frontend/scripts/desktop/sidecar-blocks.mjs)，解回后校验原 tar 内容 SHA-256 完全一致。对两份输出分别用同文件的 readBlocks 枚举，按每块长度与 SHA-256 求目标侧命中量。

|实际运行库来源|原 1.3.0 字节|按新算法压缩字节|可从重排的 1.2.0 对应运行库找回|占新版压缩文件|
|---|---:|---:|---:|---:|
|Windows x64|874,907,588|896,636,814|849,731,794|94.77%|
|Mac arm64|836,792,145|859,580,913|807,154,047|93.90%|

以上为离线试排。原版客户端尚未携带该格式，不能直接省下表列字节。Windows 目标有 804 个独立命中区段，保留最大的 127 段会遗漏许多短段。把最多 1 KiB 的小块放入受签名保护的索引后，同一试排中仍需传输的运行库部分估计从 132.64 MB 降至 53.50 MB，未包含索引和外围安装器。压缩级别 9 的对照耗时 74.56 秒，默认级别耗时 46.42 秒，相差仅 1,812,653 字节，因此保留默认压缩级别。

## 本地验证

新版本号、签名、索引、范围、回退均在正式冻结前验证。下载模块最初只支持整包时新增的三组测试全失败，加入增量后通过。补测小块和持续断流或 503 时最初 3 过 2 失败，修复后 5 过。小样本检查区分完整 200、无效索引、错误签名、拒绝跳转、断流、取消、强 ETag、错误范围、破损内容与恶意偏移。单独跑隔离 HTTPS 发行源。使用空资源覆盖仅用于本地库测试，不传给正式构建。

```sh
node --test frontend/scripts/desktop/{release-hardening,release-clean-boundary,sign-sidecar}.node.test.mjs docs/verification/t1538/{transport/server,native/guard}.test.mjs
TAURI_CONFIG='{"bundle":{"externalBin":[],"resources":[]}}' cargo test --locked --manifest-path frontend/src-tauri/Cargo.toml --lib
pnpm -C frontend exec vitest run scripts/desktop/{startup-safety-contract,sidecar-blocks,desktop-update-blocks,desktop-update,build-sidecar,release-ci,desktop-release-workflow,channel-package-workflow,macos-update-notarization,update-hosting-probe,release,windows-runtime-config,package-local,notarize,tauri-signing-config}.test.mjs
node tools/timeout-policy/verify.mjs
node orchestrator/process/boundary-scan.mjs --quiet
node docs/verification/t1538/verify.mjs
```

## 实包验证入口

[1.3.1 签名基线](https://github.com/zzyong24/Thirdspace-creator/actions/runs/52267263839)只供测试。两份索引均经独立验签、回读和逐块核对。Windows 安装器 936,840,618 字节，索引 720,661 字节。Mac 更新归档 909,860,321 字节，索引 851,145 字节。不能拿更新归档的大小代表 DMG。

在[原生对照](https://github.com/zzyong24/Thirdspace-creator/actions/runs/52276379424)中轮换三种实现扫描同一份目标文件，各跑三次。下表为毫秒中位数。校验相同文件长度、SHA-256 和所有标记位置。该对照只测读取、分隔符查找和 SHA-256，未计入网络、第二重验签和安装。

|原生环境|原逐窗查找和 sha2|memmem 和 sha2|memmem 和 ring|
|---|---:|---:|---:|
|Windows x64|891|626|651|
|Mac arm64|4,609|5,385|839|

采用 memmem 和 ring 的组合。按这次中位数计算，Windows 扫描时间减少约 27%，Mac 约 82%。保留旧协议与摘要格式。锁定的 699 项第三方包以及双端实际生效的依赖版本和功能集合保持不变。首轮 Windows 故障注入脚本未完成，不能把该对照当作回退验收。

1.3.0 → 1.3.1 验证的是旧安装助手和对照包。[Windows 诊断](https://github.com/zzyong24/Thirdspace-creator/actions/runs/52278032316)定位到 PowerShell 找不到 `Get-FileHash`。改用 .NET 流式 SHA-256 后，[Windows 重跑](https://github.com/zzyong24/Thirdspace-creator/actions/runs/52279756447)与首轮 Mac 均观察到故障退出 42、旧版恢复和主动重试退出 0，哨兵文件保留，缓存及助手目录回收。重开旧版和新版至主页面加载完成，Windows 分别 12.572 秒与 13.369 秒，Mac 分别 24.848 秒与 22.461 秒。每项仅一次，不能据此判断启动性能变化。

1.3.2 在[独立 Windows 测试](https://github.com/zzyong24/Thirdspace-creator/actions/runs/52280333937)通过 14 个宿主用例，覆盖只读原件与备份逐字节比对、拒绝链接、持有校验句柄至启动、只清理受信任的只读宿主等。完整升级验收还要核对安装器的实际行为。

对两个完整构建都执行 `node docs/verification/t1538/verify.mjs <自动更新目录> <预期版本>`。对照[网络计量说明](transport/README.md)与[原生测试说明](native/README.md)执行同版检查、整包与增量对照、安装、启动与故障回退。以实际响应体计量，将本地回环、带宽折算和实际公网传输逐项区分。原生测试从已验签缓存调用安装助手，未模拟用户点击设置界面。

## 双端正式制品验收

[主线检查](https://github.com/zzyong24/Thirdspace-creator/actions/runs/52281805168) 29 项通过。[签名制品](https://github.com/zzyong24/Thirdspace-creator/actions/runs/52281815455)与[测量记录](results.json)对应提交 `cebeaf2a511544cac02857c3fa6525fc168b174c`。Windows 安装包为 901,254,780 字节，无 Authenticode，使用应用内更新签名。Mac 安装镜像为 910,436,603 字节，已签名、公证并装订票据。

[整包过渡](https://github.com/zzyong24/Thirdspace-creator/actions/runs/52291446266)用 1.3.0 的下载逻辑和升级助手，两端都下载完整制品。[增量对照](https://github.com/zzyong24/Thirdspace-creator/actions/runs/52291446352)在同一台临时运行器上用 1.3.2 下载逻辑，先不提供本地归档，再提供 1.3.1 已安装的归档。目标相同，每组一次。计入双平台清单、索引和制品响应体，时间从检查到验签完成。两端增量各发出 128 个范围请求。

|原生系统与回环 HTTPS|整包字节|增量字节|节省|整包耗时|增量耗时|
|---|---:|---:|---:|---:|---:|
|Windows x64|901,258,259|37,839,477|95.801%|4.168 秒|7.682 秒|
|Mac arm64|909,861,625|124,246,884|86.344%|5.286 秒|3.922 秒|

Windows 在回环网络中多花 3.514 秒用于分段、读取与重组等工作。公网效果另测。两种输入均由原版助手完成故障回退（退出 42）与主动重试（退出 0），重新打开主页面并检查哨兵和缓存。Windows 另测缺失、损坏及只读宿主，验证卸载。测试用 GitHub 托管原生系统，未接入用户账号。

[Mac 手动覆盖](https://github.com/zzyong24/Thirdspace-creator/actions/runs/52292497141)使用发行 DMG 从 1.3.0 升至 1.3.2，替换耗时 7.175 秒，重开至主页面 44.981 秒，哨兵保留。公开更新清单沿用 Mac 手动安装策略。1.3.1 仅作实验基线，1.3.0 用户首次升级仍需完整包。
