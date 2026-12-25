# 全应用字体与界面回归

[实测报告](../../research/t1498-1499-results.md) · [交互图](../t1499/results.html) · [正式旅程](frontend-report.md) · [失败样例](red.txt) · [回归命令](regression.txt)

## 复现

从仓库根目录运行。Node 25.9.0、pnpm 10.32.1、已按锁文件安装的依赖和已配对的 Ego Lite。启动前确认同一档案的「CreatorOS 全局适配与更新回归」仅包含本任务创建的 p1 页。串行执行，避免覆盖前一条旅程的窗口尺寸。测试启动独立本机开发服务和空白数据目录，不使用客户数据库。

```sh
ego-browser skill
export CREATOROS_ASSISTANT_EGO_SPACE='CreatorOS 全局适配与更新回归'
node ai-worker/scripts/build.mjs
node docs/verification/t1498/verify-journey.mjs --reuse
node docs/verification/t1498/check-pages.mjs --reuse
node docs/verification/t1498/check-project.mjs --reuse
node docs/verification/t1498/check-appearance.mjs --reuse
node docs/verification/t1498/check-editors.mjs --reuse
node docs/verification/t1499/verify-journey.mjs --reuse
```

需要保存新一轮独立证据时给相应命令加 `--record`。这会覆盖同名本机记录。正式旅程要用同一提交的观察时间、账号组匿名编号和文件摘要更新回执，再跑 `frontend-validation.mjs validate --execute`。不要把历史数据换成新版本号。

## 逐项核验

| 检查内容 | Mac 本机 | Windows 服务 |
| --- | --- | --- |
| 账号组、跨屏切换、刷新、输入、设置 | [21 项](visible-copy.json) | [21 项](windows-service.json) |
| 首页、账号、作品、定位、雷达、选题、项目、知识、素材、画布、发布、报告、自动化、搜索、设置等 18 路由 | [126 组](page-layout.json) | [126 组](windows-page-layout.json) |
| 项目内稿件保存、AI 侧栏收放、缩小还原和拖拽 | [数据](project.json) | [数据](windows-project.json) |
| 深色紧凑与浅色舒适、重载后读回、可点击区域 | [6 组](appearance.json) | [6 组](windows-appearance.json) |
| 启动和错误页、设计与视频编辑器实例 | [24 组](native-layout.json) | 此组仅在 Mac 编译并运行 |

18 路由使用 760×480、800×600、1280×720（DPR 1.5）、1440×900、1920×1080、3440×1370、3840×2160（DPR 2）。记录的是窗口 CSS 像素。主区 `overflow` 检查横向越界，`clipped` 检查可操作控件，`errors` 记录运行异常。内容本来可以滚动的画布、时间轴与列表保留局部滚动。两套数据均无上述异常。两次动态产生的可见控件数有差异，检查范围以各自记录为准。

在 760×480 真实键入 24 个字符后保存并刷新，确认还是原项目。侧栏展开时发送区下沿在 454。宽屏拖动 150 个屏幕像素，渲染结果也应改变 150。启动、编辑器实验使用项目实际组件和样式，比较窗口尺寸变化前后排除时间字段的文档摘要。没有渲染或导出作品。

Windows 使用远程 Orca 机器内同一版本代码、隔离目录和本机服务，由同一台 Mac 的 Ego Lite 经临时固定证书的连接读取。连接只用于本轮测试，回执中不保存凭据、地址或私钥。两套数据覆盖不同服务和系统，页面排版均由 Mac 上的同一浏览器引擎完成。未验证用户的实体显示器、Windows WebView2 或 macOS WKWebView 的最终像素显示。

## 页面实拍

来自 Windows 开发服务与 Mac Ego Lite，使用隔离测试组。截图中的左下角开发标记和右侧翻译图标属于开发环境与浏览器。小窗快捷指令区可横向滚动。

[760×480 修复前](screens/win-rail-open-760.png) · [760×480 编导栏修复后](screens/win-project-rail-post-760.png) · [760×480 编辑稿件](screens/win-project-edit-760.png) · [3440×1370 深色助手](screens/win-ai-3440.png)
