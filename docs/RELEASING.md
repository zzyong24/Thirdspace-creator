# 桌面版发布手册（渠道分发与应用内更新）

> T-728 记录的是 1.0.0 候选版。每次构建以实际版本为准，版本权威必须同时出现在
> `frontend/package.json`、`frontend/src-tauri/tauri.conf.json`、
> `frontend/src-tauri/Cargo.toml` 与 `frontend/src-tauri/Cargo.lock`；release manifest、安装包名和
> Growth bundle 的 `clientVersion` 均从这些受测输入派生。候选通过不等于已发布：创建
> `v1.0.0` tag、GitHub Release、上传/分发安装包、修改 Activity `latestVersion/downloadUrl` 或
> 正式放量，仍须用户在 T-728 最终检查点再次确认。

> 2026-07-19 起生效。SPEC:[渠道化链接 + 更新分发改造](superpowers/specs/2026-07-18-channel-links-and-update-distribution-design.md) §6。
> T-940 增加[应用内更新](#应用内更新)。旧版仍能读取公共公告、访问本渠道的固定下载页。首次获得自动更新能力需要手动安装带该能力的正式版。同一版本号不触发升级。

## CreatorOS 本机验收包唯一入口

日常 macOS 本地验收包统一运行：

```bash
pnpm -C frontend desktop:package-local
```

该入口会自动读取 `~/.creatoros/verdict-signing.key` 与
`~/.creatoros/verdict-public.key`，并固定 `projectKey=creatoros`、Growth 正式 origin、公共验签公钥、
keyId 与配置拉取开关。私钥只从项目外本机目录读取，不写入仓库，也不输出到日志。缺失或空密钥会在
Next、sidecar、Rust 等重型构建之前明确失败。禁止日常验收继续手工拼接同一组环境变量；底层
`desktop:package` 只保留给 CI、渠道包装器和显式注入环境的高级流程。

成功后统一把最新产物复制为 `~/Downloads/CreatorOS-<version>.dmg`（Windows 为 `.exe`）。
用户只验收这个固定名称；`target` 内由 Tauri 生成的架构后缀属于构建细节。

macOS 日常本地验收的交付终点不是“生成 DMG”，而是入口脚本自动完成：退出旧应用 → 把本轮完整
App 复制到 `/Applications` 隐藏暂存位 → 原子替换唯一 `/Applications/CreatorOS.app` → 启动应用 →
确认真实应用进程。任一步失败都必须明确报错，禁止只把包路径发给用户。不得把
`CreatorOS.app.pre-*` / `before-*` / `backup-*` 留在 `/Applications`，否则 Launchpad 会显示多个
假版本；该目录最终只保留一个 `CreatorOS.app`。只有 CI 或明确只产物归档时，才允许显式设置
`CREATOROS_LOCAL_SKIP_INSTALL=1` 跳过本机安装。

## 发布一个新版本的完整动作

V1.0 发布说明草案见 [CreatorOS 1.0.0 发布说明](RELEASE_NOTES_V1.0.0.md)。正式发布前必须把
`RELEASE_REVIEW.md` 中仍为 `未验证` / `NO-GO` 的条目逐项关闭或由用户明确接受风险。

1. **出包**:先在 GitHub Actions Variables 配置
   `CREATOROS_FEEDBACK_OFFICIAL_ORIGINS`（唯一的 Growth 正式 HTTPS origin，只写
   `https://host`，不得逗号分隔多个地址）；再运行 `desktop-release` workflow(手动 dispatch 或 push `v*` tag)→
   按所选系统收集用户安装包。应用内更新文件由独立步骤准备。反馈来源缺失或带 path/query/hash 时
   workflow 必须失败，不能产出可误投反馈的正式包。产物在 workflow artifact / draft Release,
   **不对外公开**。

### Growth 渠道配置验签材料（2026-08-05）

正式构建启用运行时渠道配置拉取时，GitHub Actions 还必须配置：

```text
Secret   CREATOROS_GROWTH_CONFIG_PUBLIC_KEY_B64 = cG3l6VkbAEENtr3ulPKufX9ajN57TWKZMM5gYDuE+WU=
Variable CREATOROS_GROWTH_CONFIG_KEY_ID          = growth-client-config-20260805-01
```

这两项是公开验签材料，不包含 Growth 私钥。Growth 私钥只保存在仓库外并由 Growth 运行环境读取；
完整安全引用、导出复核和轮换步骤以
`/Users/zyongzhu/Workbase/Thirdspace-growth/docs/operations/T-133-client-config-signing-trust-material.md`
为唯一运维记录。不得为了方便把私钥、seed 或母 Key 写进本仓、workflow 或安装包。

### macOS Developer ID 与 Apple 公证凭据（T-709）

`desktop-release` 的 macOS 正式 job 已改为强制签名与公证。仓库的
`Settings → Secrets and variables → Actions` 必须配置以下名称；缺少任一项，macOS job 会在构建
前失败，不再上传 `signed:false` / `notarized:false` 的正式安装包。

```text
Secrets
  APPLE_CERTIFICATE_P12_B64   Developer ID Application 的 .p12（含私钥）base64 单行值
  APPLE_CERTIFICATE_PASSWORD  导出 .p12 时设置的密码
  APPLE_ID                    Apple Developer 账号
  APPLE_APP_PASSWORD          Apple ID 的 app-specific password

Variables
  APPLE_TEAM_ID               Apple Developer Team ID
  APPLE_SIGNING_IDENTITY      完整证书名称，例如 Developer ID Application: Name (TEAMID)
```

准备原则：

- `.cer` 不含私钥，不能单独供 CI 签名；必须在持有对应私钥的钥匙串中导出带私钥的 `.p12`。
- `.p12` 转 base64 后只粘贴进 `APPLE_CERTIFICATE_P12_B64` Secret；原文件不得提交、上传 artifact
  或放进项目目录。其余密码同样只进 Secrets。
- workflow 在 `$RUNNER_TEMP` 创建一次性钥匙串，导入证书并创建临时 `notarytool` profile；打包后
  强制检查 release manifest、`codesign --strict`、`stapler validate`、`spctl`、DMG 挂载后的内层
  App 与真实启动，最后无论成功失败都删除钥匙串和临时证书文件。
- Runtime cache key 包含 Developer ID 证书 SHA-256 指纹；轮换证书会自动重建含已签名
  `server.app` 的 Runtime，避免复用旧身份缓存。
- 首次配置或轮换后，先手动运行一次 `desktop-release` 的 macOS-only job 验收；修改 workflow
  本身不等于已经完成远端发布。本节加入时按用户要求只改流水线，未触发运行。

2. **传包到渠道**:把安装包(mac `.dmg` / win `.exe`)手动上传到各渠道自己的飞书云盘/网盘,拿到各渠道的下载页链接(`https://` 链接)。
   - 官方直销渠道(`official`)同样上传一份,拿官方下载链接。
3. **后台配置**(activation-manager 后台,`https://license.aitongban.cloud`):
   - 更新全局版本公告:`latestVersion`(如 `0.2.0`)+ `releaseNotes`(人话更新说明);
   - 逐渠道更新 `Channel.downloadUrl` 为该渠道新包链接(只收 `https://`)。
4. **兼容旧版**。原有手动检查只 GET 当前包编译期固定的公开 manifest，并只读取
   `version/notes`；发现新版后跳当前包 `packageLinks.downloadUrl`。远端 manifest 的 URL 不进入
   DOM，用户下载后手动重装(mac 拖 Applications / win 跑安装器)。

## 红线与语义(勿破坏)

- **当前包入口缺失即诚实为空**；渠道包不得回退 CreatorOS 官网、下载或飞书反馈页。
- **包内官方链接零命中**:发布前跑字符串扫描(`#buy` / `creatoros.aitongban.cloud/#buy`,sidecar + 前端 bundle 双查,SPEC §8-1)。
- 人工反馈优先使用已验签 `bugFeedbackUrl`，缺失时只回退当前包 `humanFeedbackUrl`。自动提交不从
  人工页面推导 API origin，而只使用包内固定的唯一 Growth authority；提交 path 固定
  `/api/v2/product-feedback`，不接受 redirect。公钥或 authority 缺失时反馈发送 fail-closed，
  复制与本地文字保留仍可用。
- 检查失败一律人话文案(并入 T-412),`error sending request…` 这类技术报错只进日志。

## 应用内更新

当前采用[双签更新协议](features/t940-desktop-updates.md)。安装包生成、更新制品生成和对外放量是三个单独动作。只推代码或打出 DMG 都不会推送更新。

### 准备可托管制品

1. 官方版在 `desktop-release` 手动选系统并勾选 `prepare_updates`，Windows 固定 tar 模式选 `none`。渠道版在 `channel-package` 选择已提交的包名、系统和同一开关。可选填 update_notes，内容会签入本次清单并在软件里显示。prepare_updates 默认关闭，普通出包不依赖更新制品的二次签名。Windows 的 prepare / consume 两个隔离流程不传入二次签名根，不能用来生成此目录。
2. 沿用受控签名连接。Tauri 生成 Mac 的 `.app.tar.gz` 或 Windows 的 `_x64-setup.exe` 及各自的 `.sig`。独立步骤只向签名进程提供既有根的临时路径，清理后仅保留 `updates-v2-*` 制品。构建机不得提交私钥、环境文件或签名临时目录。命令行参数不接受密钥。
3. 本地受控签名进程若已准备同一构建的正式制品与临时路径，可以在 frontend 运行下面的命令。macOS 要在 Mac 校验、Windows 要在 Windows 校验。命令只产生目录。渠道版用自己的清单，不与官方版混用。

```sh
pnpm desktop:updates -- --target darwin-aarch64 --out "$RUNNER_TEMP/creatoros-updates"
pnpm desktop:updates -- --target windows-x86_64 --manifest branding/packages/zhisu-ai/package.json --out "$RUNNER_TEMP/creatoros-updates"
```

4. 可选 `--artifact` 和 `--sidecar` 指向同一正式构建的原始制品及已签的 `sidecar.tar.gz`，`--notes` 提供更新说明。Mac 需要构建机已配置的 APPLE_TEAM_ID，重验归档内应用身份、版本、架构、同一开发团队的 Developer ID、Gatekeeper 评估以及随包资源和签名的逐字节一致性，并解开内层 server.app 验签。Windows 需要标准位置的 7-Zip，直接读 NSIS 版本资源比对名称、版本，仅提取 sidecar.tar.gz 及配套签名，分别核对长度和摘要。Tauri 签名必须覆盖最终文件，之后不可再写入签名或修改内容。没有可复用数据时允许只产出完整更新。
5. 软件版本须严格高于已安装版。不要对同一版本号覆盖发包。正式渠道、系统及应用身份任一不匹配时拒绝应用内升级。本机预览版和调试壳停用正式包安装。

### 经授权后的托管与恢复

- 官方基址为 `https://creatoros.aitongban.cloud`，包名为 `creatoros-official`，通道为 `stable`。渠道用锁定的 `updates.packageUpdateOrigin`、`packageRef` 与 `updates.channel`。每个系统单独放在 `/updates/v2/packages/<packageRef>/<channel>/<target>/`。系统使用 `darwin-aarch64`、`darwin-x86_64` 或 `windows-x86_64`。上一层 `latest.json` 仍供旧客户端查询版本公告。
- 先放 `objects/<sha256>`，逐一核对长度与内容摘要，再原子替换该系统的 `latest.json`。清单应及时再验证，内容对象可长期缓存，返回原始字节并支持强 ETag、Range、If-Range、206 与精确的 Content-Range。不要重定向、压缩或转码，不使用网盘预览页。仅在允许对外放量并通过对应系统升级验收后执行，工作流本身不更改线上地址或托管数据。
- 保留旧清单与引用对象。故障时恢复前一份已核对的清单，阻止新客户端继续获取问题包。已缓存的包可能仍可安装。已升级的客户端不会自动降级，须发布更高版本的修复包或使用原渠道完整包修复。Mac 只承诺安装交换后的现场验证失败会尝试交换回旧应用。Windows 使用原生 NSIS 的更新模式，不能据此承诺系统级回滚。
- 用户在「设置 → 软件更新」可选自动检查并下载、仅提醒或手动。自动模式在启动、窗口恢复可见和持续运行时提醒宿主检查。成功检查后六小时内不再自动发起，连接异常后十分钟内不重复请求，手动检查不受该间隔限制。用户可明确重启、稍后处理或预约本次退出时安装。安装前核对草稿、生成、调度和导出任务，进程关闭前再次确认。退出前会阻止新任务领取，在途写入未结束则撤销本次安装。只有数据库回执和旧服务退出两项都确认才会换包。停机未确认或回退也失败时保留恢复提示，不自动重启。仅在目标版本加载页面且资源复验通过后提示成功。首个部署新机制的版本要先由原渠道手动安装。

## 关联

- 应用内更新见 `frontend/src-tauri/src/desktop_update/`、`frontend/src-tauri/update-transfer/` 和 `frontend/scripts/desktop/update-bundle-cli.mjs`。
- 旧客户端实现见 `frontend/src-tauri/src/license.rs`(`license_latest_version` / `.channel-links` 缓存)、`frontend/src/lib/desktop-updater.ts`、`frontend/src/features/settings/settings-interactive-region.tsx`(CheckUpdateCard)。
- 服务端(activation-manager 仓):`Channel` 实体 + `latest-version` 端点(T-396a,SPEC §3/§4)。
- 运维坑(auth-token Secure cookie / 数据备份):`docs/tasks/20260719_T-396_白标渠道链接落地_交接单.md` §6。
