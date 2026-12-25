# CreatorOS 对 Intel Mac 和 macOS 13.0 的兼容性调研

**结论：支持 Intel 和支持 macOS 13.0 是两件事。** 即使今天在 Intel runner 打出 DMG，现有 Node 与安装声明都卡在 13.5，主界面依赖的系统 WebKit 也低于前端上游支持线。建议先验证官方 Node 22 和现有 WKWebView 的兼容路径，不改安装器来掩盖问题。

基线：`main` 的 `0a7cd08f6fd7d3bd09239c73181b2ac466014051`。本轮是源码、上游制品和版本契约调研，无 13.0 真机验收。目标及验收见 [T-1480](../features/t1480-intel-mac-ventura-13.md)。

`Intel 独立 DMG → 13.0 能启动 Node → 13.0 系统 WebView 能操作 → 内置浏览器和原生能力通过 → 公证后交付`

## 13.0 的阻塞

| 环节 | 证据与影响 |
| --- | --- |
| 安装声明和本地服务启动 | [Tauri 配置](../../frontend/src-tauri/tauri.conf.json#L40)和[运行时校验](../../frontend/scripts/desktop/macos-runtime-compat.mjs#L22)固定为 `13.5`；[正式 CI](../../.github/workflows/desktop-release.yml#L176)用 Node `25.9.0`，sidecar 直接复制构建进程的 `process.execPath`。[Node 25.9.0 的官方构建](https://github.com/nodejs/node/blob/v25.9.0/BUILDING.md#official-binary-platforms-and-toolchains)对 Intel 同样以 `13.5` 为最低部署目标。只改 Tauri 声明会被构建检查拒绝；绕过检查也不会改变二进制，旧系统可能在本地服务启动前就失败。T-586 已发生过旧系统 dyld 启动失败，见 [历史看板](../../BACKLOG-archive.md)。 |
| 主界面 WebKit | Tauri 的 [macOS WebView](https://v2.tauri.app/reference/webview-versions/)使用系统 `WKWebView`，不是包里的 Chromium。原版 Ventura 13.0 对应 [Safari/WebKit 16.1](https://webkit.org/blog/13399/webkit-features-in-safari-16-1/)，而 [Next 16](https://nextjs.org/docs/app/guides/upgrading/version-16#nodejs-runtime-and-browser-support)及 [Tailwind 4](https://tailwindcss.com/docs/compatibility#browser-support)的默认支持线是 Safari 16.4。项目实际使用 [Tailwind 4](../../frontend/package.json#L121)；[按钮](../../frontend/src/components/ui/button.tsx#L16)用到的 `color-mix()` 是 [Safari 16.2 才支持](https://webkit.org/blog/13966/webkit-features-in-safari-16-4/)。因此换 Node 后仍要核对生产 CSS/JS 的兼容输出和交互，不能用现代 Chrome 截图代替。 |

## Intel 侧的独立风险

- **构建和收包确有缺口。** [正式矩阵](../../.github/workflows/desktop-release.yml#L105)没有 Intel，[收包器](../../frontend/scripts/desktop/collect-user-installers.mjs#L38)会拒绝 `darwin-x86_64`。可用 GitHub 的 [`macos-15-intel`](https://docs.github.com/en/actions/reference/runners/github-hosted-runners)构建；该 runner 不能证明 13.0 可用。
- **采集与视频渲染的浏览器定位漏配。** [采集](../../ai-worker/src/runtime/browser/browser-launch.ts#L20)和[渲染](../../backend/src/modules/execution/video-render/executor.ts#L165)还扫旧 `chrome-mac`，而 [Playwright 1.60.0](https://github.com/microsoft/playwright/blob/v1.60.0/packages/playwright-core/src/server/registry/index.ts)使用 `chrome-mac-x64`。上轮将新版布局放进临时夹具，随包渲染定位返回 `null`，不代表所有兜底链都失败。独立的[工作台浏览器](../../frontend/src-tauri/src/workbench/browser.rs#L550)已识别 Intel。锁定的 [Playwright 1.60.0 系统要求](https://github.com/microsoft/playwright/blob/v1.60.0/docs/src/intro-js.md#system-requirements)是 macOS 14+；[锁定 Chromium 148](https://github.com/microsoft/playwright/blob/v1.60.0/packages/playwright-core/browsers.json)和工作台 Chrome 149 的浏览器版本在 Google [停止 macOS 12 支持](https://developer.chrome.com/release-notes/151)前。这说明系统要求和浏览器可执行文件是不同层，不说明 CreatorOS 在 13.0 的真实采集、登录和渲染已通过；先测现有 Chromium 路径，必要时再调整驱动版本。
- **HyperFrames 背景移除缺 Intel 绑定，不等于本地转写或普通渲染必败。** HyperFrames 0.7.54 锁定 [ONNX 1.27.0](../../pnpm-lock.yaml#L13440)，[npm 文件索引](https://unpkg.com/onnxruntime-node@1.27.0/bin/?meta)的 macOS 只有 `arm64`，[安装清单](https://unpkg.com/onnxruntime-node@1.27.0/script/install-metadata.js)也不会补装 x64。上轮核对了发布版 CLI：背景移除会动态加载 ONNX，未找到 CreatorOS 对该子命令的调用；普通视频走 `render`。Whisper 所用的 [ONNX 1.14.0](https://registry.npmjs.org/onnxruntime-node/-/onnxruntime-node-1.14.0.tgz)发布包实际有 Intel binding 和 dylib，仍要测随包加载、首次模型运行及抽音。
- **其他原生依赖暂未见 Intel 专属阻塞。** 锁文件有 Next SWC、Canvas、Sharp/libvips 的 x64 变体；锁定的 [Codex npm 资产](https://registry.npmjs.org/@openai%2fcodex/0.159.3-darwin-x64)、FFmpeg/FFprobe 和工作台 Chromium 有 Intel 版本或映射。主数据库是 [PGlite/WASM](../../backend/src/db.ts#L354)，不是旧 CI 注释里的 `better-sqlite3`。Tauri 插件、Keychain 和系统调用未发现必须使用 Apple 芯片的路径。存在 x64 版本不代表其最低 OS、动态库和实际功能都满足 13.0。

## 建议先做的验证

1. **先试官方 Node 22 LTS，限定为 Intel 候选。** [Node 22.22.3 官方构建](https://github.com/nodejs/node/blob/v22.22.3/BUILDING.md#official-binary-platforms-and-toolchains)的 `darwin-x64` 部署目标为 `11.0`；选择仍维护的 22.x 补丁并实测。官方 [Node 24.16.0](https://github.com/nodejs/node/blob/v24.16.0/BUILDING.md#official-binary-platforms-and-toolchains)仍是 `13.5`，且 [Node 25 已结束维护](https://nodejs.org/en/about/previous-releases)，不建议围绕自行重编 Node 25 做正式支持。锁定的 Next、Pi、Playwright、HyperFrames、Puppeteer、jsdom 等主要依赖的版本声明没有排除较新的 Node 22；但仓库根 `engines` 要求 25、前端要求至少 24，而且 V8 字节码与随包 Node 绑定。需按 Intel 配置审查完整生产依赖，用目标 Node 重新生成字节码并跑公共链，不能只换包内的 `node`。
2. **在原版 13.0 的 WKWebView 验证现有前端，再决定改动范围。** 检查实际生产输出的 CSS/JS；优先补构建目标、关键 CSS 回退和必要的 JS 兼容，保持同一界面和交互。若必须另换 WebView 或大范围改前端依赖，作为单独架构决策评审；不先承诺某个降级方案就能覆盖。
3. **以最终 DMG 为验收对象。** 补 Intel 收包和浏览器路径后，核对包内 Intel slice、最低系统版本、动态库、真实签名与公证。在无 Homebrew、无外置 Node/Chrome、未更新系统 WebKit 的 Intel 13.0 上跑完整关键链；保留 Apple 芯片、Windows 回归证据。缺真机证据只能称候选，不标支持。
