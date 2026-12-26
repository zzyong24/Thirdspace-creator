# T-1501 证据索引与复验说明

[返回结论](../../t1501-interaction-performance.md) · [统计表](summary.csv) · [逐文件 SHA-256](SHA256SUMS)

2026-12-26，基准 `03efbc8b396e5f9d75fbb2d772277c91f84095b7`。三组并行调查分别检查查找与内容管理、创作和保存、发布与交付。主会话负责独立页面取证、双端复跑、核对源码归属及反例。只使用已有授权的 Mac 和 Windows Orca 环境。未接客户账号、真实密钥、模型、渲染和发布。没有运行新旧两个产品版本，所有候选均为研究用对照。

## 如何读数

- `mac/` 和 `windows/` 以 Node 进程运行真实模块、原函数或组件。除明确记录的调用外，数据库来自内存迁移，内容为合成夹具。Windows 只复跑这类实验。`ui/` 为 Mac Ego Lite 的独立页面，`api/` 为同一临时环境的 HTTP 端点和限次复现。不要将模块用时当作整页延迟。
- 每条 JSONL 为一行 JSON。汇总以明细为准。中位数取排序后中间项，偶数取两项平均。P95 取升序第 `ceil(0.95 × n)` 项，小于 20 次留空。倍率除特别说明为两组中位数之比。CSV 包含 `platform,series,unit,n,p50,p95_if_n_ge_20,min,max`，含分阶段、计数、比例、字节和时间，不能把行数当独立实验次数。采样波动不保证未来复现相同绝对值。
- 配对比较在同一机型、同一输入和固定数据库快照下轮换顺序。对照读取走独立进程内的服务端口，未写回产品。进程 CPU 时间会受多线程、GC 和计时粒度影响，可能高于墙钟。没有测完整进程树的独立峰值或持续空闲资源。Mac 早期测量有代码索引等同机负载，后期检查也有系统交换占用。
- Mac 为 Apple M2 Pro，arm64、32 GiB、macOS 26.2，Darwin 25.2.0。Windows 为 Intel Core i5-1035G1，x64、8 个逻辑处理器、约 16 GiB，系统 10.0.26300。两端 Node 25.9.0、React 19.2.4、Next 16.2.9、PGlite 0.2.17、tsx 4.22.4、TypeScript 5.9.3。
- 比对范围是 [414 个受测文件和清单](windows/inputs.json)，按清单顺序将每行的相对路径、一个空格、原字节 SHA-256 小写十六进制，用换行拼接，无末尾换行，再取 UTF-8 字节 SHA-256。两端均为 [check.json](windows/check.json) 的值。未声称全盘一致。Windows 17 个测量文件回传后均按原端 SHA-256 校验。
- 可从当前目录执行 `shasum -a 256 -c SHA256SUMS`。外置研究归档 `research/creatoros-1501-20261226/交付/复算材料` 另有可按文本读取的测量命令、输入和统计脚本。复算从这些原始记录读取，输出到新的临时目录。在授权的外置工作区先核对盘身份。外部包不包含账户、数据库、工具链、签名材料、私有日志或安装包。

## 双端业务模块

| 数据文件，两端同名 | 样本和对照 | 主要源码位置 |
|---|---|---|
| assets.jsonl | 200、1,000、5,000、20,000 件图片，先热身，再按 9、9、7、3 对轮换。取 `phase=collect` 的 pairs。另有首个 200 条请求的独立样本。主表有效行均同一时间戳，另有共享、撤权、他人、已删除哨兵。对比返回字段和顺序 | `frontend/src/features/assets/assets-data.ts:271–349`、`frontend/src/lib/complete-pagination.ts`、`backend/src/modules/assets/assets.repository.ts:237–243,322–343` |
| breakdown.jsonl | 1,000、5,000 件，每档 1 轮热身、8 轮四路轮换。每轮查看 matched 并按 rounds.mode 分组。current、sqlPage、oneFileRead、joined 只在进程内提供对照，单页只复用同一批文件 ID。校验间隙 validateGap 是含调度上界，parseReplay 为重复验证同一响应，均未禁用校验 | `backend/src/modules/assets/assets.service.ts:248–257,405–426`、`assets.transport.ts:184–201`、`contract/src/client.ts:60–65` |
| peak.jsonl | 5,000 件，Mac 与 Windows 各 8 对独立 Node 进程，现状与 SQL 分页后单页复用文件交替。固定输入，生成内存数据后统一做两次测试用 GC。正式读取不强制 GC。在开始、每次主表与文件查询返回、每页处理后、操作结束采样，共 104 与 79 个观察点。rss0、highRss 为字节，beforeKiB 与 maxKiB 为操作前及操作结束时系统记录的进程累计峰值。采样不保证捕获短峰。digest 取完整有序结果的 JSON 字节，均在计时和内存读数之后计算。Mac 另有不主动 GC、仅测首尾的 peakPilot 8 对 | 路径同 breakdown。每种方案每个进程只收集一次。服务使用同权限和协议，逐组访问先后轮换。含新进程首次查询，独立于四路热测。分析脚本检查组别、行数、摘要和采样次数 |
| first24.jsonl | 1,000、5,000、20,000 条，1 次原版参考、1 次预热、21 次 timed。核对原版前 24 行和单一图片类型统计。25 行指 24 项和 1 项统计，仍读 48 行文件。未测筛选、标签、动态授权、编辑中插入、混合媒体或完整页面 | 上述仓储和服务。实际画廊顺序见 `frontend/src/features/assets/assets-sort.ts:10–16` |
| history.jsonl、stale.jsonl | 1、10、100、500 版，每版约 2,000 个汉字，含 HTML 和结构。当前指针位于中间。读取 6 轮预热后 32 轮，保存记录 20 次。log 为明细。whole 与 scalar 是事务中取号的同类独立查询，preflight 与 direct 比较定位指定稿件的工作量，save 是实际后端保存基线。stale 为两个版本基点的控制实验 | `backend/src/modules/artifacts/artifacts.repository.ts:326–374,428`、`artifacts.transport.ts:171–178`、`backend/src/schema/artifacts.ts:141`、`frontend/src/features/script/script-editor-data.ts:135–154,241–280` |
| canvas.jsonl | 真实刷新函数连接画布服务及内存库，任务与结果读取用 Map 和空结果替代。1、10、40、100 项，只 1 项运行，其余已取消且有 taskId。各 2 次预热、10 次正式。counters 内部调用与客户端端口不相加 | `frontend/src/features/creative-canvas/canvas-editor.tsx:98–122,144–146,174–195`。仅 Mac 的 nodes.jsonl 另核对 10、100、300 节点状态及通知，未计 DOM |
| radar.jsonl | 每件 512 字逐字稿和三个指标时点。200、2,000、5,000 件，各 4 个场景，预热后各 9 次。reads 为驱动返回的行。另有空来源、空转化、空项目引用，不能外推复杂账号。未验同时间指标跨页无遗漏 | `backend/src/modules/intelligence/intelligence.service.ts:3808–4040` |
| search.jsonl | 2,000 文档，统计 dim=256、type=all 下的全命中及字面量少命中。每种 12 轮，pageMs 与 totalMs 分开。full 顺序计算两次分面，reuse 同次复用，narrow 再减少分面字段。每轮重置合成历史，响应仍做 schema 校验 | `backend/src/modules/query-services/query-services.service.ts:319–329,417–468`、`backend/src/modules/search/search.repository.ts:185–217,244–250`、`frontend/src/features/search/search-facets-panel.tsx:84` |
| knowledge.jsonl | 真实 KnowledgeLibrary 的 React 静态渲染显示 20 项。每档 6 轮预热、31 次测量。目录统计 counts 对 onePass 是单独计算。10,000 条、500 目录时全部 filter 访问 511 万次，其中统计约 510 万次，余为标题匹配。HTML 计数对照相同 | `frontend/src/features/knowledge/knowledge-library.tsx`、`knowledge-library-data.ts:99–112` |
| publication.jsonl | 每项目 1 发布、4 天快照，10 条在日期窗内。每档 2 轮预热、31 轮。按 first 模拟版本失效、next 紧随复读分开。full 与 lean 轮换并比对工作区和最终页面投影。lean_no_hidden_trend 属于去掉被覆盖趋势的条件估计。日历等子数据为空，未测实际浏览器 | `frontend/src/app/(creator)/publishing/page.tsx:54–75`、`backend/src/application/queries/group-workspace.ts:35–53,102–104`。Mac 的 projection.jsonl 另看缓存体积边界，未纳入主收益 |
| render.jsonl、link.jsonl | 旧组件由 JSDOM 挂载，实际函数与受控端口隔离。GET 20 毫秒、其余 10 毫秒时截在 100 回包，未决读取也计入 calls。5 毫秒的 210 回包组受调度影响。失败、待确认、运行中各 3 组在约半秒内均无 PATCH，窗口短于 4 秒轮询。link 为独立 PGlite 服务实验，人工时钟，不以它衡量耗时 | `frontend/src/features/production/production-workbench.tsx:1177–1307,2243–2262`、`copilot/execution-task-card.tsx:131–180`、`backend/src/modules/projects/projects.service.ts:1592–1614`、`backend/drizzle/0092_page_read_revision.sql:6–17` |
| crc.jsonl、bundle.jsonl、order.jsonl、transport.jsonl | 256 KiB 校验 3 种输入，每种 31 对。纯组包 21 对，另用反序每档 9 对，服务每档 11 对。保留归档内容、头和目录，逐字节核对。对象存储是内存复制，脚本与决策为合成。stock 与 native 的 maxRSSKiB 来自同一进程。Mac 另有 fresh 每轮变化输入和 invalid 中 6 个诊断负例，不能宣称产品自带这些保护 | `backend/src/modules/production/material-export.ts:36–46,115–118,539–555`、`production.service.ts:661`、`frontend/src/features/production/use-production-delivery.ts:170–207,223–240`。入口以 `docs/features/t1464-hide-video-production.md` 为准 |

## Mac 交互、API 和页面复验

本机使用单独源码快照、同锁文件依赖、隔离 HOME 与应用数据。仅监听本机，空白账号组，关闭调度与后台驱动，不连模型。先预热路径，再在同一 Ego Lite 任务页串行测量。页面测量中的 rAF 为浏览器下一动画帧回调，未用高速相机。RSC 为页面数据响应。截图是临时合成项目和资料，宽高按 CSS 像素、设备缩放因子 1。没有把开发构建的热更新、严格模式额外请求或本机网络速度当成发行版基线。

| 记录 | 从空白隔离组复现和读数 | 核查位置 |
|---|---|---|
| ui/navDesktop、navSmall、navWide、navPop | 首页、总览、雷达、选题、项目、知识库、素材、创作空间、发布、运营分析、自动化 11 个入口，交替正反顺序，不点击当前页。1440×900 12 轮，800×600 与 3440×1370 各 8 轮，100 项目组 1440×900 再 12 轮。click 为可信点击，next、visible、painted 均从点击计。skeleton 为首次检出，间隔用 visible 减 skeleton。rsc 数组为相对开始、响应头、响应结束及编码体字节。requests 是短观察窗，不做完整请求普查 | `frontend/src/app/(creator)/loading.tsx`，Next 随附 React DOM 开发源码 `react-dom-client.development.js` 中的 `FALLBACK_THROTTLE_MS` 仅作查证线索 |
| ui/layouts | 上述路由加搜索和设置。1440×900、800×600、1366×768、3440×1370。检查文档与主区横向差、当前可见且不在可滚横向容器内的交互控件。排除宽小于 12 或高小于 10 的控件，横向差超过 4 像素才标记。画布拖动、键盘焦点、所有文字截断和系统 DPI 不在范围 | `frontend/src/styles/creatoros-system.css:248–299`。mac/layout-chunks.json 读取本次生产构建的创作布局 entryJSFiles，16 个文件各计一次，非实际下载 |
| ui/saves、recover、toggle | 空项目输入短稿，按保存后监听 dirty、saving、saved。seq=0 另列。分镜正文补一句，再切纯文本和分镜。失败首条宽高由 1440×900 的前后截图佐证，剩余两条含尺寸。第四次先显式保存，刷新核对。随后在富文本依次追加 15 个不同编号的段落，单次保存后再继续，刷新核对编号各 1 次。ms 为按下到状态确认，next 为首次动画帧，paint 为确认后首帧，rsc 的三项为请求开始、响应结束、编码体字节 | `frontend/src/features/script/script-structure-view.tsx:151–195,229–236,416–442`、`script-rich-editor.tsx:367–382`、`script-version-restore.tsx:78–94`。Mac 历史失败摘要见 history-failures.txt |
| api/pagination、routecase | 正式接口查第 1、2 页，每页 100，另取第 2 页 1 项。hash 为 ID 序列短摘要。旧链接目标检索已验证 404。限次实验只提取原布局解析函数，接重复页或正常分页的替代数据端口，正文调用原模块。取 100 条实测数据、截短到 99 或 0、另加一条成 101，目标存在或不存在，2 种读取 × 2 个函数 × 2 种目标 × 4 种规模。第 5 次读取由代理中断。没有在运行中的真实页面制造挂起 | `frontend/src/app/(creator)/projects/[projectId]/layout.tsx:56–79`、`frontend/src/features/projects/project-route-data.ts:9–21`、`backend/src/modules/projects/projects.transport.ts:245–257`、`projects.repository.ts:386–397` |
| ui/ranks、rankTest、recentUI、articleSteps、api/recent、articleOrder | 100 个项目，排序先走 rankTest 试跑一轮，正式 16 轮，每轮播放、标题、点赞、更新，交替播放和点赞顺序。ready 从可信选项点击到 URL、排序文案、首行可见和占位消失。未插入真实发布。更新第 1 个样本并设平台，查看首页、项目第一页与第十页。两篇文章用 0/1 表示 A/B，核对当前选择、URL 和顶部链接后点击 | `frontend/src/features/projects/projects-page.tsx:139–194,456–461,524–526,832–900`、`frontend/src/fixtures/selectors/index.ts:128–131,174–189`、`frontend/src/features/projects/project-workspaces.ts:11–23`、`frontend/src/components/navigation/project-stage-stepper.tsx:119–162` |
| ui/asset2、asset200、asset201、asset1000、asset1000b、folder、midpages | 100 个项目，通过公开上传流程提交编号文本。在 2、200、201、1,000 份时交替用 Enter 检索最早两份，每档 24 次，最后一档补 36 次。result 为唯一按钮中心命中，detail 为选中且详情标题一致，均从可信 Enter 开始。2 份后把最早一份只挂给 1 个项目，达 25 份时按项目对照两页。达 200 份时选 4 再下一页 | `frontend/src/features/assets/assets-page.tsx:233–267`、`assets-interactive-region.tsx:85–133,405–449,757–839` |
| ui/switch、phase | 空内容雷达，输入后选择“点赞最多”。交替快选和等第一请求完成再选各 12 次，另按 10、17、24 个动画帧间隔各 6 次。at 为实际事件间隔。输入事件为可信事件，排序使用 Ego 的 selectOption，选择事件 isTrusted 为 false。每次核对实际发出的两次查询及最终选项 | `frontend/src/features/intelligence/intelligence-workbench.tsx:384–423,530–545,1245–1274` |
| ui/globalUI、scopeKb、kwd、api/knowledgeSource | 手工合成 26 条资料，含 23 条同词、1 条只在正文命中。点击唯一结果、“查看全部”和按 ID 直达，另对比 all 与 ALL。A 组选专属空文件夹，切入有 1 条资料的 B 组，检查计数、清除筛选与切回 A。未测归档后的检索更新 | `frontend/src/features/search/search-page.tsx:449–472`、`frontend/src/features/knowledge/knowledge-library.tsx:182–222,558–572`、`frontend/src/components/shell/account-switcher.tsx:25–34,187–201` |
| api/group0、group1、group10、group100 | 同组、相同日期窗 2026-12-19 至 25。经公共 dispatch 分别取 groupOverview、groupWorkspace、dailyReport。6 种先后次序，预热 6 轮后每档 30 轮。两个 workspace 去掉 generatedAt 后深比。每轮将两个分支分别加同一 report.ms 再统计 | `frontend/src/app/(creator)/daily-report/page.tsx:16–17`、`frontend/src/app/(creator)/overview/page.tsx:12`。实际页面有进程内缓存 |

截图保留在外置交付目录的“交互截图”中。探针遇到的开发服务预热、自动化选择器调整或未满足前置条件的试跑不计入正式速度样本。正式序列中的慢样本未剔除。结论是下一步的测试假设，未做功能发布认证。
