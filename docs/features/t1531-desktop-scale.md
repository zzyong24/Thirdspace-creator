# 桌面工作台超宽屏缩放

2026-12-28。在 T-1530 的 Mac 实机验收中，工作台 1280×800 与 3440×1440 的标题同为 18 像素，助手入口高度同为 44 像素。助手输入框可从 16 增至 21。按用户的全应用自适应和双端桌面验收要求，恢复 [T-1498](t1498-responsive-ui.md) 已有行为。

## 范围与验证

沿用当前设计和缩放曲线。按有效视口宽高限制工作台缩放在 1 到 1.5 之间。常规与小窗口不缩水，超宽屏文字与控件一起放大，短窗优先保留可用高度。助手、画布和浮层定位仍各按原有坐标系，打印和成品不变。避免逐元素监听、引入字体和依赖。保留旧版渲染引擎的安全回退。没有契约、授权或数据归属变化。

先用独立桌面实测验证故障及修复，核对工作台标题、入口高度、草稿、发送和控件五点命中。对已返回布局尺寸的 WebView 保留分栏原宽，指针移动仍按实际缩放折算。运行前端类型检查、LED-047、相关界面旅程及双端实际窗口回归，连同旧数据、命令、版本和测试限制一并记录。

同一轮原生验证还暴露了说明行高未随文字放大、设置中的菜单与触发按钮偏离的问题。首帧按引擎提供的坐标能力选择浮层换算方式，不增加窗口监听。工作台检查说明行高，实测超宽窗口分栏往返拖动与设置菜单的对齐和命中，确保不写入用户偏好。

```frontend-journey-contract
{
  "schema": "frontend-journey-contract/v2",
  "task_id": "T-1531",
  "watched_paths": [
    "docs/features/t1531-desktop-scale.md",
    "frontend/src/app/layout.tsx",
    "frontend/src/components/shell/pre-hydration-scripts.test.tsx",
    "frontend/src/styles/creatoros-system.css",
    "frontend/src/lib/layout-scale.ts",
    "docs/verification/t1530/layout.mjs",
    "docs/verification/t1530/native.js",
    "docs/verification/t1530/native.rs",
    "docs/verification/t1531/verify.mjs"
  ],
  "copy_guard": { "forbid_internal_ids": true },
  "required_checks": [
    { "id": "workspace", "test_id": "工作台按窗口缩放文字与入口" },
    { "id": "assistant", "test_id": "助手跨屏保留草稿与发送按钮" },
    { "id": "position", "test_id": "定位消息区与操作仍可用" }
  ],
  "viewports": [
    {"width":1280,"height":800},
    {"width":760,"height":480},
    {"width":1920,"height":1080},
    {"width":3440,"height":900},
    {"width":3440,"height":1440}
  ],
  "required_conditions": ["常规窗口", "小窗口", "超宽屏", "输入保留"],
  "coherence_groups": []
}
```
