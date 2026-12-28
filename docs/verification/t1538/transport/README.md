# T-1538 下载验收

在 Windows 或 Mac 上，使用同一个独立下载进程先跑无基线整包，再跑带旧安装文件的下载。两轮各启动一个新进程和仅监听 127.0.0.1 的 HTTPS 服务，每轮更新缓存初始为空。准备两个不同版本、同平台、相邻的官方发布目录。相邻性需对照发布记录，工具验证官方签名、归属、版本递增和内容差异。

## 运行

在仓库根目录、已确认的独立验收空间内运行。需要 Node、Git、Cargo 工具链和 OpenSSL。首次编译需已缓存 Cargo.lock 对应依赖，或在允许拉取依赖的构建环境运行。Windows 可使用 Git for Windows 附带的 OpenSSL，旧包没有索引时还要有 7-Zip。Mac 的旧包提取使用系统 tar。

```sh
node --test docs/verification/t1538/transport/server.test.mjs
node docs/verification/t1538/transport/run.mjs --from "<旧版 signed-auto-update>" --to "<新版 signed-auto-update>" --base "<旧版安装位置>/sidecar.tar.gz" --work "<新的验收目录>"
```

- 两个目录都含 `latest.json` 和原有的 `desktop/<版本>/` 子树，含索引的制品旁必须保留其 `.blocks`。不改清单或制品。新版默认要求发生真实 206 传输且总字节减少。如要验证首次升级必须回退完整包，追加 `--expect full`。
- `--base` 在 Windows 指向旧版程序同目录的 `sidecar.tar.gz`，在 Mac 指向旧版 `CreatorOS.app/Contents/Resources/sidecar.tar.gz`。工具用旧包和该文件重建已签名的索引并比对，旧版没有索引时从旧安装包流式提取并比对摘要。
- `--work` 是尚不存在的目录，父目录须存在。可选 `--data` 指向已有的独立测试 appData 目录，不能含 `desktop-update-v1`。禁止指向日常使用的用户资料。默认使用 `<work>/data`。测试期间先检查磁盘可用空间，除编译所需空间外，更新模块还会检查目标包大小的三倍加 128 MiB。
- 每次只保留带基线一轮的 `desktop-update-v1/ready.json` 与 `desktop-update-v1/<sha256>.package` 供后续安装测试。第一轮验证完立即删除完整包缓存，退出时清理临时编译目录。若失败，先检查本次孤立目录内的残留再换新目录运行，不能把失败样本当成功缓存复用。

## 如何核对

`<work>/report.json` 中的 `source.commit` 来自 Git HEAD，`clean` 表明本次使用的 Rust 源文件、配置和锁文件是否有未提交差异。`files`、`harness`、`lockSubsetSha256` 保存逐文件摘要和依赖子集摘要。两端正式复测使用同一干净源码提交，保留各自工具链版本。签名公钥指纹、起止版本、清单摘要、索引摘要、旧基线摘要和最终制品摘要分别保存在报告中。

`noBase` 与 `withBase` 的 `requests` 完整记录响应体字节、状态、范围和 ETag。首次检查清单、索引和所有制品请求计入 `networkBytes`。末次同版检查仅有清单，另计入 `sameVersionBytes`。HEAD 计零。区间不得重叠，后续区间必须带 If-Range。未计 HTTP 头、TLS 开销或本地复制。节省率按 `1 - withBase.networkBytes / noBase.networkBytes` 计算。

`checkDownloadAndVerifyMs` 从首次请求清单计时至下载、校验和就绪记录落盘，包含基线扫描。旧包来源核验、编译、二次打开验签和同版检查在该时段之外。两轮顺序固定，操作系统文件缓存可能影响单次耗时。回环耗时不能当作公网下载速度。

## 适用范围

独立工程原样编译当前源码的 `manifest.rs`、`storage.rs`、`delta.rs` 和其子模块，直接使用 `url::Url` 对应 Tauri 再导出的同一类型。编译版本设为旧版本，信任根和更新公钥来自生产配置。只有此进程使用回环 DNS 覆盖与临时 TLS 证书，不改系统证书、hosts 或正式应用。进程调用生产 `read_offer`、`download_from`、`verified` 和同版检查，完整包与增量包必须通过相同验签。

此结果说明当前下载模块读取旧版安装文件时的行为。它不能证明旧版程序已具备增量能力。给定基线参数绕过安装位置发现，尚需由真实桌面程序验证安装目录、用户界面、安装、重启、回滚及用户数据。公网 CDN 对 Range 的支持、传输速度也需另测。
