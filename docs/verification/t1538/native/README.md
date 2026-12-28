# T-1538 双端原生升级与真实回退

只在本仓库手动触发的 GitHub 托管临时系统执行。每台 runner 使用一个独立空白用户、一个版本对、一个平台。禁止在开发机、个人桌面、Orca 常驻机器或自托管 runner 上执行安装。普通环境可执行 `node --test docs/verification/t1538/native/guard.test.mjs` 检查入口拒绝行为。

## 工作流接入

- 单独设置 `workflow_dispatch` 验收任务，限定审核过的分支和显式验收选项。权限只需 `contents: read`、`actions: read`，不要传签名、上传或发布凭据。设置 `CHECK_RUNNER` 为 GitHub 表达式 `${{ runner.environment }}`。签出本次 `github.sha`，设 `persist-credentials: false`。脚本会核对本次检出提交、工作树和 runner 身份。
- 用矩阵分开运行 Windows x64、macOS arm64。设 `fail-fast: false` 和足够的 job 超时，建议 90 分钟。使用 Node 24、Rust stable、Cargo、Git、OpenSSL。Windows 需要 PowerShell、7-Zip 和 WebView2，Mac 使用系统 tar、codesign、spctl、Xcode stapler。无需安装前端依赖。若用稀疏检出，需要 `docs/verification/t1538/`、`frontend/scripts/desktop/`、`frontend/branding/trust/`、`frontend/src-tauri/src/desktop_update/`、`frontend/src-tauri/Cargo.lock` 和 `frontend/src-tauri/tauri.conf.json`。
- 用两个明确固定的发行 run ID 分别下载 `signed-auto-update`，放在 `${{ runner.temp }}/accept-input/from` 和 `${{ runner.temp }}/accept-input/to`。两者都要包含原始 `latest.json` 和本平台签名制品及配套索引，保留相对目录。Windows 直接安装已签名条目指向的 NSIS，Mac 默认从已签名的 `.app.tar.gz` 解出公证应用。若要覆盖旧 DMG 的安装另传 `--dmg "<RUNNER_TEMP 内 DMG>" --dmg-sha256 "<正式发行摘要>"`，仍须提供同版的合并清单和更新制品。
- 在仓库根目录运行 `node docs/verification/t1538/native/upgrade.mjs --expect delta` 检查 1.3.1 到下一版。另开新 runner 运行 `node docs/verification/t1538/native/upgrade.mjs --expect full` 检查 1.3.0 到 1.3.1 的整包过渡。
- 用 `if: always()` 仅上传 `${{ runner.temp }}/t1538-report/*.json`，制品名区分平台和路径。依次保留 `initial.json`、`transport.json`、`rollback.json` 和完整的 `native.json`。只有命令成功退出、最终报告及安装与回退断言全部通过，才是该平台通过。不要归档缓存、程序副本或用户目录。

## 证据口径

1. 在随机安装目录运行原始旧版，检查主程序摘要、版本、运行归档和实际主页面加载信号。记录随机哨兵文件，用它检查升级前后用户文件保持原样。仅在隔离用户关闭更新器自动联网检查，以免公网清单影响测试。
2. 从该安装的真实 `sidecar.tar.gz` 执行 [下载验收](../transport/README.md)。签名、索引、Range 字节和重开验签结果写入独立报告。验收使用当前源码下载器，旧版可执行文件自身是否会选择增量下载需另行验证。
3. 使用旧版内置的 `--creatoros-apply-verified-update` 助手。Mac 直接运行已公证包内程序，Windows 按生产流程复制原始程序并核对摘要。助手按原协议读取就绪缓存。只在收到试运行进度且尚未确认时，核对目标程序路径、摘要和父进程后终止该候选进程。必须观察到助手退出码 42、回退记录、原版文件完整恢复、旧程序重启，随后再次启动并确认主页面和运行环境。
4. 保留失败版本记录，显式提交同一缓存重试。缓存硬链接和原始清单来自同一次下载，未伪造任何健康、进度或回退回执。要求助手退出码 0，应用产生交互或安装确认，回退标记清除，安装文件和签名正确，应用仍存活，再次启动主页面可用，会话和缓存回收，哨兵文件保持原样。Windows 另检查卸载保留用户数据。Mac 复核签名、公证票据及 Gatekeeper。
5. 助手进程通过命令行触发，自动重启验证进程存活，独立重开通过程序自身主页面加载日志计时。没有点击界面、触发线上更新、使用真实账号或执行用户工作区迁移。哨兵只能证明本轮测试文件保留，不能证明全部数据库和业务数据兼容。回环下载时长不能用于推算实际公网速度。
