# T-1480 支持 Intel Mac 的独立安装包

## 用户目标

2026-11-20 用户取消原版 macOS 13.0 的硬要求，保留 **Intel（`x86_64`）Mac 可用**、验证后单独出包、现有 Apple 芯片与 Windows 不变。以可用 Intel 真机核验；不承诺未测过的旧系统版本，不推送或公开发布。

## 范围和边界

- 目标是独立 Intel DMG，不要求用户另装 Homebrew、Node 或 Chrome。沿用现有 Node 25、Tauri、系统 WKWebView，不增加 13.0 针对性的前端或运行时分支。先在用户提供的 Intel 主机验证固定 Node 和系统 WKWebView，再从隔离环境打包。
- 复用本地打包入口，设置 `CREATOROS_LOCAL_SKIP_INSTALL=1`；源码、工具链、构建 `HOME`、签名材料和输出目录隔离，防止覆盖 `Downloads` 下同名包或替换系统应用。从 DMG 取出的应用只在专用测试账号或已核验等效隔离环境运行，记录 app data 与浏览器配置路径，不读取或修改日常数据。本地候选仅用 ad-hoc 与开发验签根，不调用正式签名、公证、updater 制品或正式 workflow。保留运行时验签及权限边界，不修改现有正式矩阵、Apple 芯片和 Windows 制品。
- 不新增 HyperFrames 背景移除入口，不因它的未用依赖全局降级 ONNX。技术选型、已确认阻塞及上游证据见[调研](../research/2026-11-19-intel-mac-compatibility-audit.md)。

## 验收条件

- 对最终 DMG 和展开后的 sidecar 检查可执行文件、浏览器及 helper、`.node`、`.dylib`：实际加载的原生对象含 Intel slice，记录该 slice 的最低系统版本和动态链接闭包；安装声明与制品一致。
- 原生 Intel 验收绑定源码版本（有未提交修复时含变更摘要）和 DMG SHA-256，记录 CPU、系统版本与 build。在空白测试环境从该 DMG 取出应用并冷启动，核实包内 `x64` Node、sidecar 就绪、真实 WKWebView 首页和一次可观察交互；在隔离条件下再验证持久化、内置浏览器、采集、视频导出、本地转写与 Codex。未验证的功能和系统版本不标通过。Rosetta 编译可作构建工具，不能代替原生 Intel 验收。
- 正式对外可发的制品必须附 Developer ID、公证与 Gatekeeper 证据；本地开发制品不能冒称正式。Apple 芯片与 Windows 不重打、不替换，相关共享路径若改动须用原有测试保护。

写集：本 SPEC 与相邻评审回执、`BACKLOG.md`、任务控制面与 `docs/verification/t1480/`。对已复现的 Intel 浏览器目录缺口，可在独评通过后修改 `ai-worker/src/runtime/browser/browser-launch.ts`、`backend/src/modules/execution/video-render/executor.ts` 及邻近测试。新候选只在 `darwin/x64` 生效；通过采集和渲染的调用入口测试同目录多架构、目标缺失的原兜底顺序、Apple 芯片和 Windows 原有行为。用差异核对确认发布矩阵、锁文件和共用运行时未改，不要求重打其他平台的包。其他生产改动另明确证据和写集。历史 13.0 探针及新验证见 [记录](../verification/t1480/RESULT.md)。
