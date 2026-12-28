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
node --test frontend/scripts/desktop/{desktop-update*,sidecar-blocks,release-hardening,release-clean-boundary}.node.test.mjs docs/verification/t1538/{transport/server,native/guard}.test.mjs
TAURI_CONFIG='{"bundle":{"externalBin":[],"resources":[]}}' cargo test --locked --manifest-path frontend/src-tauri/Cargo.toml --lib desktop_update
pnpm -C frontend exec vitest run scripts/desktop/{desktop-update,build-sidecar,release-ci,desktop-release-workflow,channel-package-workflow,macos-update-notarization,update-hosting-probe,release,windows-runtime-config,package-local,notarize,tauri-signing-config}.test.mjs
node tools/timeout-policy/verify.mjs
node orchestrator/process/boundary-scan.mjs --quiet
node docs/verification/t1538/verify.mjs
```

## 实包验证入口

对两个完整构建都执行 `node docs/verification/t1538/verify.mjs <自动更新目录> <预期版本>`。对照[网络计量说明](transport/README.md)与[原生测试说明](native/README.md)执行同版检查、整包与增量对照、安装、启动与故障回退。以实际响应体计量，将本地回环、带宽折算和实际公网传输逐项区分。原生测试从已验签缓存调用安装助手，未模拟用户点击设置界面。
