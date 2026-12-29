# CreatorOS 桌面构建、发布与更新

## 选对入口

| 目标 | 可执行入口 | 如何核对 |
| --- | --- | --- |
| 本地验收 | [官方打包流程](../.agents/skills/packaging-creatoros-release/SKILL.md)和 [package-local.mjs](../frontend/scripts/desktop/package-local.mjs) | `pnpm -C frontend desktop:package-local` 会生成本机验收包。在 macOS 上还会替换并启动本机应用，仅在获准安装时执行。 |
| 官方桌面构建 | [desktop-release.yml](../.github/workflows/desktop-release.yml) | 核对输入提交、目标平台、版本、制品及签名。分别记录构建、分发和更新源的结果。 |
| 渠道构建 | [渠道打包流程](../.agents/skills/packaging-creatoros-channel/SKILL.md)和 [channel-package.yml](../.github/workflows/channel-package.yml) | 核对渠道身份、固定下载页和本包独立的更新配置。 |

冻结前先在独立提交中将[版本预检](../frontend/scripts/desktop/desktop-release-workflow.test.mjs)的精确版本基准同步到本次发行版本。保留四项独立断言和公共清单保护。对照 [前端清单](../frontend/package.json)、[桌面配置](../frontend/src-tauri/tauri.conf.json)、[Cargo 清单](../frontend/src-tauri/Cargo.toml)与 [Cargo 锁文件](../frontend/src-tauri/Cargo.lock)。发布范围以当前委托为准。密钥只使用已有受控来源，构建日志和交接记录中仅留公开验证信息。

## 验证自动更新

1. 按[桌面更新规格](features/t1499-desktop-auto-update.md)核对应用身份、渠道、平台和版本。自动安装要求适配的签名制品、清单与足够新的客户端。旧版仅有版本说明时使用包内固定下载页。
2. 使用隔离安装与测试更新源核对检查、下载、校验和安装。确认“稍后处理”、未保存工作和任务保护仍然生效，核对启动失败恢复与原数据保留。保留当前稳定版和上一可回退版本。
3. 按平台记录实际构建及启动结果。只有另行完成分发并读回正式更新源，才能确认线上客户端看到的版本。参考[双端签名与安装回归](research/t1498-1499-results.md)时注意报告中的版本和限制。

### 1.3.2 正式版的增量传输

1. 通过现有官方打包流程启用签名更新目录。用 `node docs/verification/t1538/verify.mjs <合并目录>` 复核两个平台的清单、完整包和同名 `.blocks`。未产生可靠索引仍能发完整包，但不得把这次构建标为增量可用。
2. 先就位不可变制品和索引。对同一 HTTPS 地址分别请求完整索引和两个不同范围的包字节，第二个范围带首个响应的强 ETag 作为 If-Range。需要 206、准确的 Content-Range、Content-Length 和原始字节，无重定向。复核无误后按目标平台切换清单。回退时恢复旧清单，保留原制品供在途用户完成更新。
3. 1.3.0 及更早客户端第一次仍需完整包。使用[双端实测工具](verification/t1538/README.md)分别核对首次迁移和有基线时的传输、启动和失败回退。保留 `sidecar.tar.gz` 和签名用于运行时完整性校验。可用基线或网络条件不足时，按[增量规格](features/t1538-desktop-delta.md)回到完整包或停止本轮。
4. 1.3.1 仅用作内部基线。正式清单继续仅保留 Windows 条目，Mac 由用户覆盖安装公证后的 DMG。Windows 发行构建仍须准备与 CLI 一致的 Node 输入。核对 NSIS 外层没有独立 Node，安装后 `creatoros-server.exe` 和 `cli/node.exe` 为同摘要的两个独立文件，分别验证修复、启动和卸载。

旧版渠道手册移至[历史资料](archive/2026-08/RELEASING.md)。不要用其中的固定版本和更新开关判断当前构建。
