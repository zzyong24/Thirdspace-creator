# T-1495 官方模型和内置 Codex 报错

用户反馈两种模型均无法使用。使用 12 月 24 日提供的 sidecar 日志核对请求、失败位置和环境，区分直接证据与待验证推断，给出恢复步骤。只保留脱敏诊断，验证日志事件计数与源码路径，运行 git diff --check。

截图明确为账号组级定位聊天。沿用既有 SSE execution 元数据，仅处理当前助手消息与当前任务回执匹配且状态明确的失败、待用户处理、暂停和受阻。展示安全提示，保留真实断线恢复、未知结果与审批分支，不自动创建任务。对聊天流增加仅含固定状态和白名单错误码的诊断。范围为 frontend/src/features/copilot/ai-copilot-content.tsx、ai-copilot-interactions.test.tsx、frontend/src/server/chat-execution-stream.ts 及其测试。验证 UI、真实 SDK、重连和脱敏、前端类型、超时与边界守卫。用户 Windows 真机复验单列。

复用 frontend/src/lib/ai-error-humanize.ts 共享固定提示，让已翻译的 Codex 预检和模型授权错误在界面保留原意，不从自由文本推断任务状态。

等待或暂停时仅在完整原任务回执存在时复用 TaskRuntimeActions，由用户明确继续或取消，随后只观察同一任务，过期回调不重连下一轮。为已安装版本补 tools/logdec 下的公开 CLI 只读定位诊断，输出限时间、任务状态和受限错误码。

## 首轮排查

[脱敏诊断和复验说明](../research/t1495-positioning-chat.md)。新增测试先复现三次重连、提示丢失、缺少原任务操作和回执核验失败后仍显示继续入口，再修复。最终前端与聊天流 380 项、真实 Worker 等集成 21 项、后端 53 项、Codex 29 项通过。前端类型、超时策略、边界无新增违规和 git diff --check 通过。快速对账仍有原 T-1434 收据哈希漂移。未打包发布。现有日志缺原执行任务错误码，客户机恢复与首次失败原因待核对。

## 远程复测补充

用户切换执行引擎后确认 Codex 路径触发，并要求一并调整超宽屏 UI。修复 Windows 私有工作目录误用 POSIX 权限位，保留用户隔离、链接校验和非 Windows 权限检查，覆盖原生和 ACP 入口、工作区不可用提示与诊断。助手默认尺寸随屏幕调整，优先保留用户拖动尺寸，宽屏限制阅读行宽，提升字号和对比度，移除重复标题与悬浮的错误快捷键提示，保留输入区实际快捷键。验证小屏、常规与超宽屏。改动范围补充 ai-worker/src/execution 的外部对话工作目录与测试、frontend 的助手浮层和样式、shell-router 及相关回归。

补充验收覆盖已记住超宽尺寸的窗口。右下角调整手柄支持双击或聚焦后按 Home 恢复自动尺寸，仅清除这一个窗口偏好。侧栏、顶栏、内容雷达、定位和设置页随有效窗口尺寸放大，不缩放编辑器和画布。继续优先使用随包的 Noto Sans SC，缺字或加载中时先回退到 Windows 中文界面字体。

## 页面验收

用 Ego Lite 在本地独立数据库创建空账号组，内容雷达打开助手，拖宽后刷新确认工作区与尺寸。用键盘恢复自适应，切换屏幕，关闭后进入定位对话，从零开始预填内容并核对尺寸切换后草稿仍在。覆盖真实无模型配置状态，不向外发送消息。正式验收不使用预览数据或浏览器请求替身。旅程脚本及其本任务专用命令登记在 docs/verification/t1495 和 orchestrator/process/reconcile.config.json。

```frontend-journey-contract
{
  "schema": "frontend-journey-contract/v2",
  "task_id": "T-1495",
  "watched_paths": [
    "frontend/src/app/(creator)/shell-router.tsx",
    "frontend/src/components/overlays/overlay-controller.tsx",
    "frontend/src/components/overlays/overlay-routing.test.tsx",
    "frontend/src/components/overlays/ai-copilot-dialog.tsx",
    "frontend/src/components/overlays/ai-copilot-dialog.css",
    "frontend/src/features/copilot/positioning-conversation.module.css",
    "frontend/src/features/copilot/ai-copilot-content.tsx",
    "frontend/src/features/copilot/ai-copilot-interactions.test.tsx",
    "frontend/src/styles/creatoros-system.css",
    "frontend/src/styles/tokens.css",
    "frontend/src/test/tokens.test.ts",
    "frontend/src/server/chat-execution-stream.ts",
    "frontend/src/server/chat-execution-stream.test.ts",
    "frontend/src/lib/ai-error-humanize.ts",
    "ai-worker/src/execution/external-chat-worker-run.ts",
    "ai-worker/src/execution/codex-acp-worker-run.ts",
    "ai-worker/src/execution/codex-workspace.test.ts",
    "docs/verification/t1495/verify-journey.mjs",
    "docs/features/t1495-model-failure.md"
  ],
  "copy_guard": {"forbid_internal_ids": true},
  "required_checks": [
    {"id":"open","test_id":"空账号组从内容雷达打开助手"},
    {"id":"resize","test_id":"超宽屏拖动后刷新回读尺寸"},
    {"id":"reset","test_id":"恢复自动尺寸并跨屏"},
    {"id":"positioning","test_id":"定位对话预填及发送区可见"}
  ],
  "viewports": [{"width":1440,"height":900},{"width":800,"height":600},{"width":3440,"height":1370}],
  "required_conditions": ["空账号组", "窗口拖动后刷新", "最小窗口", "超宽屏", "草稿保留"],
  "coherence_groups": []
}
```

## 本轮验收范围

[红测节选](../verification/t1495/red.txt)记录了 Windows 目录、弹层尺寸、错误入口、自动恢复窗口尺寸和字体回退的旧行为。回归包含 685 项前端与聊天流测试、198 项 Worker 测试、81 项后端测试、25 项集成测试，另跑超时策略、边界扫描、两端类型检查及浏览器旅程。测试使用隔离环境。未对客户电脑发布或安装，原始单轮错误码及客户机复验仍待确认。
