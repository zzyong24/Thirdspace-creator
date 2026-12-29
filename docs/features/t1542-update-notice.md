# 桌面新版提醒

2026 年 12 月 29 日，月明确认 Mac 和 Windows 均在发现新版时主动提醒，支持查看更新内容、立即更新、稍后提醒，保留工作保护并做两端实机测试。沿用[桌面更新器](t1499-desktop-auto-update.md)、[增量传输](t1538-desktop-delta.md)和[已发布渠道](t1539-publish.md)。本次不切换正式清单、不公开发版、不替换日用安装。

## 界面与状态

进入可用页面后的原有检查和手动入口继续共用一个原生状态。发现适用的新版本时，主窗口右下角出现一张不抢焦点的卡片。展示版本、当前动作和按需展开的纯文本更新内容，使用已有字体和控件。支持键盘、换行、窄窗与短窗。进度更新不刷屏、不重复下载。设置内仍可随时操作。

可交互后等 3 秒再做首次自动检查。检查完成后按 6 小时重新计时。重开或切回时若还在冷却期，原生端返回剩余毫秒数，前端只等剩余时间。首次检查比启动授权更早时，复用已有授权通知补查一次。检查仍需通过原生权限、更新开关及并发限制，不新增联网授权请求。手动检查入口保留。

```mermaid
flowchart LR
    A[发现新版] --> B[显示说明与稍后提醒]
    B --> C[固定下载页手动更新]
    B --> D[立即更新或已在下载]
    D --> E[校验完成]
    E --> F[工作保护和安装确认]
    D --> G[失败后主动重试]
```

- 沿用正式源的实际能力。Mac 当前提供前往下载页和覆盖安装说明。Windows 有受信任的匹配制品时显示下载、校验、安装并重启。若另一平台以后有适用制品则走同一流程。没有可信下载地址不提供跳转，渠道不回落到官方。清单说明不能决定跳转地址、命令或安装动作。
- 同一版本点「稍后提醒」后 6 小时内保持收起，含下载完成、重开应用和回到窗口，设置不受限。时间到仍适用时再次显示，其他版本独立。延后不关闭检查、不取消传输、不自动安装。原生更新器仅接受与当前通知相同的版本，用包内私有存储原子记录一次截止时间，不写业务库。记录异常不阻塞下载或安装。
- 无新版本和未检测到新版的网络故障不弹出升级提示。已识别新版的传输故障允许主动重试。关闭自动更新、旧壳、网页、激活状态、不可用下载地址、已回退版本和发布信任边界保持原约束。安装时复用未保存编辑、活动任务、原生确认、再次验签和失败恢复。

## 验收

按实际改动运行前端行为与类型、原生更新器、界面性能、超时、边界及旅程验证。分开记录原生桌面与组件测试。用隔离目录与真实发行清单、桌面宿主验证版本提醒、说明、延后重开及平台对应操作。Windows 优先已配对的 Orca 机器，若不可达则同时验证独立 Windows 原生环境并记录区别。测试不得动个人许可、数据或生产发布。证据见[验收记录](../verification/t1542/README.md)。

```frontend-journey-contract
{
  "schema": "frontend-journey-contract/v2",
  "task_id": "T-1542",
  "watched_paths": [
    "docs/features/t1542-update-notice.md",
    "docs/verification/t1542/verify.mjs",
    "docs/verification/t1542/native.mjs",
    "docs/verification/t1542/native.rs",
    "docs/verification/t1542/probe.toml",
    "docs/verification/t1542/journey.tsx",
    "frontend/src/components/shell/desktop-update.tsx",
    "frontend/src/components/shell/desktop-update.test.tsx",
    "frontend/src/components/shell/update-notice.tsx",
    "frontend/src/components/shell/external-link-opener.tsx",
    "frontend/src/features/settings/desktop-update-controls.tsx",
    "frontend/src/lib/package-brand.ts",
    "frontend/src/lib/native-update.ts",
    "frontend/src/lib/shell-license.ts",
    "frontend/src-tauri/src/desktop_update/manifest.rs",
    "frontend/src-tauri/src/desktop_update/mod.rs",
    "frontend/src-tauri/src/desktop_update/protocol.rs",
    "frontend/src-tauri/src/desktop_update/storage.rs",
    "frontend/src-tauri/src/desktop_update/tests.rs"
  ],
  "copy_guard": { "forbid_internal_ids": true },
  "required_checks": [
    { "id": "offer", "test_id": "发现新版即展示版本和实际更新方式" },
    { "id": "details", "test_id": "展开说明并能返回更新操作" },
    { "id": "later", "test_id": "延后同一版并保留手动入口" },
    { "id": "reopen", "test_id": "重开后读回同一版本的延后结果" },
    { "id": "protection", "test_id": "Windows 校验完成后，有任务或编辑未保存时禁止重启" }
  ],
  "viewports": [
    { "width": 1440, "height": 900 },
    { "width": 800, "height": 600 }
  ],
  "required_conditions": ["正式版本信息", "小窗口", "手动更新入口", "延后读回"],
  "coherence_groups": []
}
```
