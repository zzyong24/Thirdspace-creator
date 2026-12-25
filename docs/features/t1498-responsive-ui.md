# 全应用字体与界面自适应

2026-12-25 用户要求整个软件字体与 UI 自适应，Mac 和远程 Orca Windows 都需回归。承接 T-1495 与 T-1497。目标是同一扇窗口随有效可用尺寸变化，无需手动选择字号，跨屏、系统 DPI 变化、恢复尺寸与刷新后依然可读可操作。

## 范围与行为

现状只给侧栏、顶栏、雷达、定位和设置两档缩放。助手在独立面板有自己的 16～21 像素正文比例。还有数百处显式像素字号，仅修改根字号会遗漏。统一采用一套有上下界的连续比例，按窗口有效宽高共同约束，尊重系统显示缩放、浏览器缩放、紧凑密度和字体回退。常规与小屏不强制缩小文字，窄处优先重排、收起可恢复的面板或局部滚动。避免逐元素扫描、逐帧 React 状态广播和重复缩放。

覆盖激活、导航、工作台和各路由、浮层、设置、原生编辑器的操作界面、素材、时间轴与画布。独立助手保留已经验收的阅读宽度、手动大小、重置、中文输入行为。尺寸变化不改创作内容的字号、存储坐标、视频分辨率和导出。涉及客户端坐标与布局坐标混合的拖拽、弹出定位和画布变换，必须保持同一个坐标系。打印与离线成品不继承应用层缩放。第三方应用窗口和操作系统控件遵循系统 DPI。

窗口基于 CSS 可用宽高计算。正文基线保持 16 像素，缩放比例介于 1 和 1.5 之间，1440×900 及更小的常规窗口为 1。短窗口高度限制放大幅度，保证内容不挤出界面。桌面最小窗口 760×480，宽度不足 1280 或高度不超过 640 时项目编导用可收放的面板，实际空间不足的阶段页也可收放。稿件和已经输入的对话草稿不得丢失。右栏指针位移要与实际宽度变化相符，在 150% 的界面移动 150 像素对应宽度偏好改变 100。

## 验证

对确定性计算先写失败测试。通过真实页面的隔离账号组创建、刷新、跨页面导航、弹层和输入交互检查宽高、滚动、可见度、点击、草稿。核对普通、小屏、超宽和中间尺寸，额外覆盖高 DPI 和较矮窗口。核对画布编辑、分栏拖动、设置密度、编辑器、主题和尺寸持久化。执行前端类型检查、LED-047、超时、边界及相关回归。Mac 独立页面旅程使用 Ego Lite。Windows 在同一版本执行原生和应用回归，按实际可达的界面与启动记录分开列证。

```frontend-journey-contract
{
  "schema": "frontend-journey-contract/v2",
  "task_id": "T-1498",
  "watched_paths": [
    "docs/features/t1498-responsive-ui.md",
    "docs/verification/t1497/app-harness.mjs",
    "docs/verification/t1498/check-editors.mjs",
    "docs/verification/t1498/check-pages.mjs",
    "docs/verification/t1498/check-project.mjs",
    "docs/verification/t1498/editor.tsx",
    "docs/verification/t1498/native-editor-fixture.mjs",
    "docs/verification/t1498/settings-journey.mjs",
    "docs/verification/t1498/verify-journey.mjs",
    "frontend/src-tauri/placeholder-dist/index.html",
    "frontend/src-tauri/src/lib.rs",
    "frontend/src/app/(creator)/projects/[projectId]/stage-chat-wrapper.test.tsx",
    "frontend/src/app/(creator)/projects/[projectId]/stage-chat-wrapper.tsx",
    "frontend/src/app/activate/page.tsx",
    "frontend/src/app/layout.tsx",
    "frontend/src/components/overlays/new-project-dialog.tsx",
    "frontend/src/components/overlays/overlay-controller.tsx",
    "frontend/src/components/shell/app-shell.tsx",
    "frontend/src/features/assets/assets-workspace.module.css",
    "frontend/src/features/creative-canvas/canvas-editor.tsx",
    "frontend/src/features/creative-canvas/infinite-canvas.tsx",
    "frontend/src/features/draft-workbench/draft-chat-rail.tsx",
    "frontend/src/features/draft-workbench/draft-resizable-layout.test.tsx",
    "frontend/src/features/draft-workbench/draft-resizable-layout.tsx",
    "frontend/src/features/draft-workbench/stage-chat-dock.tsx",
    "frontend/src/features/draft-workbench/use-rail-drag.ts",
    "frontend/src/features/intelligence/intelligence-workbench.test.tsx",
    "frontend/src/features/intelligence/intelligence-workbench.tsx",
    "frontend/src/features/reference-editors/graphic-design-workbench.tsx",
    "frontend/src/features/reference-editors/native-editor-surface.tsx",
    "frontend/src/features/reference-editors/video-reference-workbench.tsx",
    "frontend/src/lib/layout-scale.test.ts",
    "frontend/src/lib/layout-scale.ts",
    "frontend/src/styles/creatoros-polish.css",
    "frontend/src/styles/creatoros-studio.css",
    "frontend/src/styles/creatoros-system.css"
  ],
  "copy_guard": {
    "forbid_internal_ids": true
  },
  "required_checks": [
    {
      "id": "shell",
      "test_id": "从空账号组进入工作台并刷新"
    },
    {
      "id": "resize",
      "test_id": "普通窗口、小窗口、中间尺寸和超宽屏尺寸切换"
    },
    {
      "id": "dialog",
      "test_id": "打开设置并返回同一账号组"
    },
    {
      "id": "assistant",
      "test_id": "打开助手并跨屏保留草稿"
    }
  ],
  "viewports": [
    {
      "width": 1440,
      "height": 900
    },
    {
      "width": 800,
      "height": 600
    },
    {
      "width": 2560,
      "height": 1440
    },
    {
      "width": 3440,
      "height": 1370
    }
  ],
  "required_conditions": [
    "空账号组",
    "刷新读取",
    "小窗口",
    "超宽屏",
    "草稿保留"
  ],
  "coherence_groups": []
}
```
