# 改善全应用中文排版和助手的阅读与输入

2026-12-27。用户授权并行重构功能与执行框架、UI、性能及旧代码与文档，延续 T-1497 至 T-1515 的正确性和资源约束。按可用空间、阅读距离与文字层级改善全应用 UI，保留适配和创作尺寸。

## 范围

以用户给出的 [中文排版参考](https://cuvii.dev/notes/zh/typography/) 为设计输入，复用产品主题和组件。在已有全局自适应、明暗主题、密度与无障碍缩放基础上，检查正文、标题、提示、数字、表格、混排长文和弹窗。优先统一共享文字样式和实际界面，处理窄窗口、超宽屏和拖大助手时的阅读、焦点与按钮布局。保持系统字体回退，不新增远程字体、渲染依赖或逐元素监听。仅改界面，不改作品、画布、导出、打印或存储坐标。

保持层间契约、数据归属和既有产品能力。需要改变架构、授权或业务契约时，先补足对应评审和决定。各修改只保留有依据、可验证的收益。保持同一步连续三轮失败后等待用户继续的行为。

### 设计依据

采用参考中按用途建立层级、按字宽控制正文行长、保持段落和标题的归属、照顾中文与西文混排、使用稳定数字宽度的建议。优先系统已安装字体，保留原生缩放与紧凑密度。正文约 40 个汉字作为长段落的起点，按实际容器调整。表格、代码、工具、长标识符和输入控件各按内容处理，不把整个应用压成一个窄栏。

## 验收

以真实页面测量字号、行宽、行高、溢出和交互，验证至少窄窗、常规、超宽与高 DPI、主题切换、助手、编辑与设置。验证输入、发送、恢复、关闭和尺寸调整仍可用。执行 LED-047、前端类型、相关布局与旅程回归。使用隔离数据，记录实际限制。将非模拟的页面操作与受控模型长回复分别记录。

```frontend-journey-contract
{
  "schema": "frontend-journey-contract/v2",
  "task_id": "T-1517",
  "watched_paths": [
    "docs/features/t1517-typography.md",
    "frontend/src/app/globals.css",
    "frontend/src/components/overlays/ai-copilot-dialog.css",
    "frontend/src/features/copilot/positioning-conversation.module.css",
    "frontend/src/features/copilot/ai-copilot-content.tsx",
    "frontend/src/features/copilot/use-copilot-task-feed.ts",
    "frontend/src/features/copilot/live-chat-session.ts",
    "frontend/src/features/intelligence/intelligence-workbench.tsx",
    "frontend/src/features/intelligence/use-radar-items.ts",
    "frontend/src/features/intelligence/use-topic-preview.ts",
    "frontend/src/styles/tokens.css",
    "frontend/src/styles/conversation.css",
    "frontend/src/styles/creatoros-polish.css",
    "frontend/src/styles/creatoros-studio.css",
    "frontend/src/styles/creatoros-system.css",
    "docs/verification/t1517/verify-journey.mjs"
  ],
  "copy_guard": { "forbid_internal_ids": true },
  "required_checks": [
    { "id": "workspace", "test_id": "创建并刷新读回工作区，检查导航与工作台标题" },
    { "id": "assistant", "test_id": "打开助手并跨屏输入，核对发送区实际可见" },
    { "id": "position", "test_id": "关闭助手并进入定位，检查输入区和发送操作" }
  ],
  "viewports": [
    { "width": 1440, "height": 900 },
    { "width": 760, "height": 480 },
    { "width": 1024, "height": 480 },
    { "width": 540, "height": 480 },
    { "width": 375, "height": 480 },
    { "width": 800, "height": 600 },
    { "width": 3440, "height": 1370 }
  ],
  "required_conditions": ["空账号组", "刷新读取", "小窗口", "超宽屏", "输入保留", "定位入口"],
  "coherence_groups": []
}
```
