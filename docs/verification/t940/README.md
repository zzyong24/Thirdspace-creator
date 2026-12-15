# T-940 桌面自动与增量更新验收记录

2026-12-15，在 macOS arm64 的独立工作目录验证。实现范围见[功能约定](../../features/t940-desktop-updates.md)，交付步骤见[发布手册](../../RELEASING.md#应用内更新)。

**本次验证了更新文件生成、传输和安装前保护。正式版跨版本安装、重启及数据保留仍待双端真机验收。** 未调用线上签名服务，未启动安装器，未替换已安装应用，未上传或发布更新。

```mermaid
flowchart LR
    A[旧版本机资源] --> B[复用相同的块]
    B --> C[下载重建指令和缺少的块]
    C --> D[重建原版完整安装包]
    C -->|损坏或无收益| E[取回完整安装包]
    D --> F[核对摘要和签名]
    E --> F
    F --> G[用户确认并等创作任务完成]
    G --> H[确认关库和旧服务退出]
    H --> I[平台安装和首启复核]
```

## 本机回环传输

固定 16 MiB 资源，变更一份脚本。Node 生成内容块、清单及签名，Rust 通过临时回环服务获取对象，分别用两把临时公钥验签。每次都核对服务端实际发送的对象正文与客户端计数，并将重建文件跟原始制品逐字节比对。表中单位为字节，未计清单、协议头和传输层开销。

| 测试包 | 完整包 | 正常增量 | 节省 | 破坏重建指令后的总传输量 |
| --- | ---: | ---: | ---: | ---: |
| macOS arm64，临时签名的应用归档 | 16,798,310 | 1,193,270 | 92.90% | 16,858,829 |
| Windows x64，NSIS 3.13 生成的安装包 | 16,825,245 | 1,175,466 | 93.01% | 16,867,960 |

- macOS 使用系统 `true` 的副本、临时应用目录和 ad hoc 签名，实际操作同一磁盘的原子交换并检查新文件。交换后验证出错的路径另有回退测试。没有执行正式 Developer ID、公证或系统升级后的重启。
- Windows 实际生成关闭外层压缩的 NSIS 容器并用 7-Zip 提取内嵌资源与签名。Windows 安装分支通过交叉编译检查，未在 Windows 运行安装器。
- 两个平台损坏测试均恢复原安装包。此前下载的损坏指令也占流量，所以总量会略高于直接下完整包。断网、暂停、续传、服务器忽略 Range、强 ETag 变化、磁盘错误及完整包校验失败另有独立回归。

### 取样复核

只读提取已安装资源解压流前 96 MiB，在临时目录用相同的稳定压缩方式构建两个样本，改动一段脚本并新增一个文件。每个样本 31 块，按指令与缺失块合计，不含各自 5,537 字节清单。

| 容器样本 | 完整字节数 | 需下载字节数 | 节省 | 重建比对 |
| --- | ---: | ---: | ---: | --- |
| macOS 模拟归档 | 38,225,920 | 16,939,689 | 55.69% | 相同 |
| Windows 模拟 MZ 文件 | 38,505,283 | 3,532,275 | 90.83% | 相同 |

这些数据只表示两个样本。首次从旧的压缩布局迁入、运行时大改或容器压缩差异都会降低复用率。客户端按本机可用数据估算，增量无收益时直接使用完整包。

## 集成验证

| 项目 | 当场结果 |
| --- | --- |
| 并行开发 | T-1505 至 T-1509 的候选提交分别通过隔离检查。合入后重跑联合回归 |
| 前端和本地服务 | 26 个文件、367 项通过。覆盖更新设置、创作草稿、附件、上传、导出、任务和服务生命周期 |
| 后端 | 6 个文件、47 项通过。覆盖执行任务、调度及恢复。前后端类型检查通过 |
| 发布与构建脚本 | 43 个文件、501 项通过。两个工作流的 YAML 通过严格解析，生成更新需显式选择 |
| 传输库 | 3 项单元和 14 项集成通过，Clippy 将警告视为错误后通过 |
| 桌面壳 | 336 项通过、0 项失败、13 项按原配置忽略。对 macOS 和 Windows x64 单独检查了发布专用代码分支，临时签名样本仅用于编译 |
| 生产构建 | Next 完成 34 个静态页面，保留 53 条打包警告。直接调用产物中两条 POST 处理函数，11 次请求检查通过 |
| 性能与工程约束 | LED-047 共 195 项通过，超时策略通过，模块边界维持既有 5 项，语义边界通过。70 个前端与打包文件按规则和报文与基线对照，217 项存量提示、未检出新增项 |

以上测试集有重叠，不相加。编译警告、忽略项和独立的正式发布验收均保留。

- 先复现预检意外初始化持久层的问题。修正后，服务未启动返回 503，真实内存 PGlite 初始化后可观察到导出开始和结束。编译产物另用内存服务替身验证缺失凭据、非本机来源、尚未就绪、任务忙碌、允许关闭与并发关闭，两个并发请求只关闭一次。没有对用户的数据库或共享服务执行关停。
- Ego Lite 的隔离页面使用真实更新组件和生产样式，模拟桌面通信。检查自动触发、暂停继续、暂缓、未保存时取消重启，320、375、520、700 像素宽度未观察到横向溢出。后续增加的过期回执和修复页分支由组件及原生测试验证。
- 旧授权样例有四项回归在修改前的桌面壳也能复现。恢复被历史任务改号改写的两处合成输入，原签名和生产授权逻辑未改。随后重跑桌面壳全套测试。

## 复测入口

在已安装项目依赖的隔离副本运行。桌面壳测试用空资源列表避免取用正式安装目录。若需实际生成 NSIS 测试容器，在 PATH 提供 `makensis`、`7zz`（Windows 使用 `7z`）并设 `CREATOROS_UPDATE_NSIS_SAMPLE=1`。在 macOS arm64 运行时会对临时样本执行签名和应用目录交换。

```sh
cargo test --locked --manifest-path frontend/src-tauri/update-transfer/Cargo.toml
TAURI_CONFIG='{"bundle":{"resources":[],"externalBin":[]}}' \
  cargo test --locked --manifest-path frontend/src-tauri/Cargo.toml --lib desktop_update -- --nocapture
pnpm --dir frontend exec vitest run scripts/desktop --maxWorkers=2 --retry=0
pnpm --dir frontend exec vitest run src/app/api/v1/local/update-ready \
  src/app/api/v1/local/update-close src/server/desktop-update-readiness.test.ts \
  src/server/persistence-client.lifecycle.test.ts src/server/desktop-update-stop.test.ts \
  src/components/shell/desktop-update-bridge.test.tsx src/features/settings/desktop-update-card.test.tsx \
  src/lib/desktop-update-client.test.ts src/lib/desktop-update-guard.test.ts --maxWorkers=2 --retry=0
node tools/timeout-policy/verify.mjs
node orchestrator/process/boundary-scan.mjs
node orchestrator/process/semantic-boundary-scan.mjs
```

其余任务命令按 [modules.config.json](../../../orchestrator/process/modules.config.json) 的 T-940、T-1505 至 T-1509 复核。资源取样单独按 [update-bundle.test.mjs](../../../frontend/scripts/desktop/update-bundle.test.mjs) 的显式开关运行。

## 仍待验证的交付条件

1. 首次由原渠道手动安装带本机制的正式版。在专用测试环境生成版本号更高的正式制品。当前本机预览包的内嵌 `server.app` 缺少完整的包签名，不能充当通过验收的更新包。将对实际归档复核开发团队、应用身份、Gatekeeper 和内嵌应用，不能只检查 DMG。
2. 经授权后将签名对象与清单放到对应渠道的 HTTPS 测试目录，核对真实 Range、ETag、回源、缓存失效和完整下载。未验证线上托管、可用带宽或厂商服务状态。
3. 在 macOS 与 Windows 分别跑实际升级、暂缓、退出时安装、重启、断网续传和安装失败恢复。对照升级前后的授权、账号、工作区、未发草稿与本地素材。验证备份与手动修复路径。当前只验证了 macOS 交换时的失败回退，未验证启动后异常自动回滚，也没有 Windows 系统级回滚承诺。
4. 正式放量需另行确认。此分支不改产品版本，不创建发布标签，不向现有用户投放更新。
