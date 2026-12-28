# T-1538 双端原生升级与真实回退

只在本仓库手动触发的 GitHub 托管临时系统执行。每台 runner 使用一个独立空白用户、一个版本对、一个平台。禁止在开发机、个人桌面、Orca 常驻机器或自托管 runner 上执行安装。普通环境可执行 `node --test docs/verification/t1538/native/guard.test.mjs`，离线检查入口拒绝、版本组合、7-Zip 清单、文件独立性和故障注入目录边界。

## 工作流接入

- 单独设置 `workflow_dispatch` 验收任务，限定审核过的分支和显式验收选项。权限只需 `contents: read`、`actions: read`，不要传签名、上传或发布凭据。设置 `CHECK_RUNNER` 为 GitHub 表达式 `${{ runner.environment }}`。签出本次 `github.sha`，设 `persist-credentials: false`。脚本会核对本次检出提交、工作树和 runner 身份。
- 用矩阵分开运行 Windows x64、macOS arm64。设 `fail-fast: false` 和足够的 job 超时，建议 90 分钟。使用 Node 24、Rust stable、Cargo、Git、OpenSSL。Windows 需要 PowerShell、7-Zip 和 WebView2，Mac 使用系统 tar、codesign、spctl、Xcode stapler。无需安装前端依赖。若用稀疏检出，需要 `docs/verification/t1538/`、`frontend/scripts/desktop/`、`frontend/branding/trust/`、`frontend/src-tauri/src/desktop_update/`、`frontend/src-tauri/Cargo.lock` 和 `frontend/src-tauri/tauri.conf.json`。
- 用两个明确固定的发行 run ID 分别下载 `signed-auto-update`，放在 `${{ runner.temp }}/accept-input/from` 和 `${{ runner.temp }}/accept-input/to`。两者都要包含原始 `latest.json` 和本平台签名制品及配套索引，保留相对目录。Windows 直接安装已签名条目指向的 NSIS，Mac 默认从已签名的 `.app.tar.gz` 解出公证应用。若要覆盖旧 DMG 的安装另传 `--dmg "<RUNNER_TEMP 内 DMG>" --dmg-sha256 "<正式发行摘要>"`，仍须提供同版的合并清单和更新制品。
- 在仓库根目录运行 `node docs/verification/t1538/native/upgrade.mjs --expect delta` 检查 1.3.1 到 1.3.2 的增量升级。另开新 runner 运行 `node docs/verification/t1538/native/upgrade.mjs --expect full` 检查 1.3.0 到 1.3.2 的整包过渡。整包路径按 [T-1535 记录](../../t1535/native.json)固定 1.3.0 的原始制品与原始主程序摘要。两条路径都用相同的 1.3.2 冻结提交和目标制品。
- 用 `if: always()` 仅上传 `${{ runner.temp }}/t1538-report/*.json`，制品名区分平台和路径。保留 `initial.json`、`transport.json`、`rollback.json`、`upgrade.json` 和完整的 `native.json`，Windows 另有 `nsis.json` 及两份 `repair-*.json`。验收时同时核对四份最终报告的提交、同一平台两条路径的 `toPackage` 和目标程序摘要。命令须成功退出，最终报告和安装、回退、自修复断言均须通过。不要归档缓存、程序副本或用户目录。

## 证据口径

1. 在随机安装目录运行原始旧版，检查主程序摘要、版本、运行归档和实际主页面加载信号。记录随机哨兵文件，用它检查升级前后用户文件保持原样。仅在隔离用户关闭更新器自动联网检查，以免公网清单影响测试。
2. 从该安装的真实 `sidecar.tar.gz` 执行 [下载验收](../transport/README.md)。签名、索引、Range 字节和重开验签结果写入独立报告。验收使用当前源码下载器，旧版可执行文件自身是否会选择增量下载需另行验证。
3. 使用旧版内置的 `--creatoros-apply-verified-update` 助手。Mac 直接运行已公证包内程序，Windows 按生产流程复制原始程序并核对摘要。助手按原协议读取就绪缓存。只在收到试运行进度且尚未确认时，核对目标程序路径、摘要和父进程后终止该候选进程。必须观察到助手退出码 42、回退记录、原版文件完整恢复、旧程序重启，随后再次启动并确认主页面和运行环境。
4. 保留失败版本记录，显式提交同一缓存重试。缓存硬链接和原始清单来自同一次下载，未伪造任何健康、进度或回退回执。要求助手退出码 0，应用产生交互或安装确认，回退标记清除，安装文件和签名正确，应用仍存活，再次启动主页面可用，会话和缓存回收，哨兵文件保持原样。Mac 复核签名、公证票据及 Gatekeeper。
5. Windows 使用 7-Zip 列出 NSIS 成员，旧版须含 `creatoros-server.exe`，1.3.2 外层不得再含宿主或单独的 Node。核对已安装宿主及实际运行目录中的 `cli/node.exe` 都是独立、无链接的普通文件，摘要与[原始 Windows Node](../../../features/t1538-desktop-delta.md)一致。通过 CIM 核对运行中服务的父进程、名称和安装路径。运行目录已迁到 AppData 时只读检查该目录中的 CLI。
6. 仅在回退、重试升级和重开成功后，等本轮程序完全退出。独占只读打开临时归档，要求离线安装入口返回 41 且诊断为打开归档时共享冲突 32，释放后验证归档未变。仅在本轮隔离用户和安装根内暂存可再生的 runtime-images，模拟缺少宿主和展开缓存，验证从归档启动。原位放回缓存后再测宿主内容损坏。两次均核对主页面、进程路径、宿主和 CLI 摘要。将修复后的宿主设为只读，主动卸载后核对临时安装目录、诊断文件、宿主及进程均无残留，哨兵文件仍在。
7. 助手进程通过命令行触发，自动重启验证进程存活，独立重开通过程序自身主页面加载日志计时。没有点击界面、触发线上更新、使用真实账号或执行用户工作区迁移。哨兵只能证明本轮测试文件保留，不能证明全部数据库和业务数据兼容。回环下载时长不能用于推算实际公网速度。

## Windows 失败诊断

PowerShell 调用失败时读取日志中的 `T1538_POWERSHELL`。只输出固定分支标识、异常类别、数字和布尔状态，丢弃原始命令、环境、路径和错误正文。字段缺失表示尚未取得相应证据。

- `match_path` 结合 `processes` 和 `matching` 区分无进程、目录不符或多进程。`parent_lookup` 指向 CIM 调用，`parent_mismatch` 同时给出预期和实际父 PID。
- `candidate_digest` 表示读取候选程序摘要时失败，`digest_mismatch` 表示与目标不符。`already_confirmed`、`already_exited`、`stop_timeout` 区分已确认、已退出和进程结束超时。任一身份条件不满足，停止注入故障。
- `host_count` 和 `host_path` 检查服务宿主数量及路径。故障样本不能视为回退或安装成功。

## Mac 手动覆盖

沿用前述隔离条件和两个签名制品，在 `$RUNNER_TEMP/from-dmg` 和 `$RUNNER_TEMP/to-dmg` 分别放置正式的 1.3.0 与 1.3.2 Apple 芯片安装镜像，保留工作流原文件名。

```sh
export EXPECT_DMG=69cdc024a18cf769ad49ff312c0f69293825a42808b8131941767000ec572d67
node docs/verification/t1538/native/manual.mjs --expect full \
  --dmg "$RUNNER_TEMP/from-dmg/CreatorOS_1.3.0_aarch64.dmg" \
  --dmg-sha256 6f7f985837f65e231baab987468bf1aa6aea9ccc636832978d0f908a79f262cf
```

[首轮脚本](https://github.com/zzyong24/Thirdspace-creator/actions/runs/52292040566)要求旧镜像内的应用也单独装订票据，停在验证阶段。两版发行镜像均以 DMG 为装订对象。逐个验证镜像完整性、签名、票据与系统放行，另查镜像内应用签名、主程序摘要、系统放行和启动。独立更新归档的应用仍须验证自身票据。只在隔离目录执行覆盖，保留测试文件并确认 Mac 不走正式自动更新。
