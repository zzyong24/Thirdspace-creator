# 桌面新版提醒验收

本轮用相同的 1.3.0 起始版本和已发布的 [1.3.2 清单](../t1539/latest.json) 验证提醒。较早的桌面版只在已经准备好安装时弹出提示，手动下载的平台需要到设置查看。新实现把提醒提前到发现适用版本时。

```mermaid
flowchart LR
  A[启动或手动检查] --> B[发现新版并显示说明]
  B --> C[Mac 前往固定下载页]
  B --> D[Windows 下载和校验]
  D --> E[有工作时阻止安装]
  E --> F[空闲后由本人确认]
  B --> G[延后同一版 6 小时]
  G --> H[重开仍收起，设置保留]
```

## 双端结果

| 检查 | 本机 Mac | 托管 Windows |
| --- | --- | --- |
| 1440 × 900 自动检查 | 发现后立即显示下载入口 | 下载中显示进度，延后后仍完成校验 |
| 800 × 600 手动检查 | 说明可展开、收起，下载链接固定 | 立即更新后下载、校验，再出现安装入口 |
| 退出进程后重开 | 同一版仍收起，设置可用 | 同一版仍收起，已校验文件可用 |
| 工作保护 | 组件回归与独立安装测试 | 任务运行、未保存编辑均阻止安装命令 |
| 窗口可见检查点 | 8 处 | 11 处 |

[Windows 回读](windows.json)来自 [GitHub 托管测试](https://github.com/zzyong24/Thirdspace-creator/actions/runs/52453270109)，Windows Server 2025 x64、WebView2 158.0.4370.61。配对的 Windows Orca 服务未响应，未在那台用户电脑复验。两端各两次初始启动和两次重新启动，均使用真实系统渲染器。Windows 首次 1440 × 900 请求被系统限制为 1028 × 779，修改测试窗口的最小和最大尺寸后按原标准复测。结果以渲染器返回的实际尺寸为准。

正式安装包来自[原构建](https://github.com/zzyong24/Thirdspace-creator/actions/runs/52281815455)，Windows x64 为 901,254,780 字节。Windows 托管测试的前端、Rust 更新模块和验收代码与提交 `0f752bd27` 逐文件一致。测试分支仅手动运行，未合入其临时工作流。[首轮回归](regression.txt)、[缓存修复与最终回归](../t1543/README.md)、[变更前的失败](red.txt)、[可见内容](visible-copy.json)和[验收报告](frontend-report.md)可单独复核。

## 验收范围

- [Mac 回读](mac.json)来自本机 M2 Pro、macOS 26.2、WebKit 21623.1.14.11.9。核对官方入口为 `https://buy.aitongban.cloud/creatoros/#download`。验证到链接目标，未操作系统浏览器。
- 两端使用[独立 Tauri 窗口](native.rs)加载实际的提醒组件、设置控件、样式、原生指令类型、版本判定、验签和包私有存储。窗口在独立目录运行，每组关闭进程再打开一次。[旅程](journey.tsx)核对视口、位置、横向溢出、可见内容及操作。只测试窗口内的真实流程，未在用户装机版执行许可激活、联网更新、浏览器下载或覆盖安装。
- 验收窗口用受限的测试命令分发器替代正式主窗口和许可环境。它不接受安装指令。Windows 从本轮验证过的发行文件流式读取内容，传输进度和签名校验走本机文件，两端均未将客户数据发送到流水线。联网下载速度、真实授权时序和安装重启不由这组窗口读数推断。
- Mac 另做 1.3.2 完整更新包的离线验签、解包、代码签名检查、临时切换和还原。原生回退测试用自建的临时测试程序覆盖崩溃、错误版本、篡改、停滞、有进展及正常启动。正式 Mac 更新入口仍为手动安装。
- 冷却和到期提醒用受控时钟验证。实际原生进程核对持久化版本、6 小时截止时间和重开后的同一份回执，未等待 6 小时。延后不改变更新开关，不中断下载，也不授权安装。

## 复核方法

在仓库根目录运行下列命令。使用 Git 原始换行符检出发行清单。回读会核对原始清单摘要和发行签名，再逐项比较窗口回执、可见文案、操作顺序及窗口尺寸。若重新采集，给每轮传入一个尚不存在的独立目录，Windows 额外传入通过签名校验的原始安装程序。

```sh
node docs/verification/t1542/verify.mjs --reuse
pnpm -C frontend exec vitest run src/components/shell/desktop-update.test.tsx src/features/settings/check-update-card.test.tsx src/lib/desktop-updater.test.ts --retry=0
TAURI_CONFIG='{"bundle":{"externalBin":[],"resources":[]}}' cargo test --locked --manifest-path frontend/src-tauri/Cargo.toml --lib desktop_update
node tools/timeout-policy/verify.mjs
pnpm boundary
```

```sh
node docs/verification/t1542/native.mjs "$scratch" build
node docs/verification/t1542/native.mjs "$scratch" run
```

```powershell
node docs/verification/t1542/native.mjs $scratch build
node docs/verification/t1542/native.mjs $scratch run $signedWindowsSetup
```

在 Windows 上，Rust 库测试按[更新器原生测试说明](../t1499/README.md)使用包含 Common Controls 6 清单的测试副本。真实制品的校验、旧版重开与恢复另见[已上线版本记录](../t1539/README.md)。此次不发布安装包，不改线上清单或下载页面。
