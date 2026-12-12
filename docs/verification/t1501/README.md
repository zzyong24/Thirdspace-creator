# 创作与看板联调验收

本地产品提交 `f43837814`。与 [T-1495 审计](../../research/t1495-creator-stability-audit.md) 使用同一组故障样本。修前 25 项中有 22 项失败，四条分支合入后 25 项全部通过。按文件名和场景逐项[核对运行结果](component-comparison.json)。[专项原件](../t1495/README.md) 保持不变。验收使用全新隔离库和合成内容。

## 用户会看到什么

| 原问题 | 当前行为 | 验证方式 |
|---|---|---|
| [整稿采纳晚到，覆盖新输入或别的项目](../../../frontend/src/features/copilot/chat-script-draft-card.tsx) | 对照项目、目标和编辑状态后再应用。切项目和等待期间的修改保留 | 真实 TipTap、候选卡和异步回执顺序 |
| [首次起草漏发或误用旧候选](../../../frontend/src/features/draft-workbench/auto-first-draft.tsx) | 仅消费这次创建的候选，准备失败不自动发消息，未发出的可恢复 | 旧候选、准备失败、中断恢复对照 |
| [保存被拒，反复发送旧请求](../../../frontend/src/lib/editor-save-errors.ts) | 已有稿件带版本基准。[文章](../../../frontend/src/features/article/article-workbench.tsx)、[图文](../../../frontend/src/features/projects/graphic-post-workbench.tsx)保留本地修改，冲突后可对照最新稿，确认后再保存为新版本。结果未知时先核实原请求 | 冲突、明确校验拒绝、网络异常、回读异常和排队中的保存 |
| [恢复旧版本后标题、正文、审阅不一致](../../../frontend/src/features/script/script-version-reader.ts) | 当前稿根据版本指针确定，历史按[新到旧分页](../../../backend/src/modules/artifacts/artifacts.repository.ts)。最新审阅不匹配时提示重新审阅 | 3 版逐页取数和 101 版恢复初稿，核对助手和端点的总数、空页与归属 |
| [同一作品跨来源重复累计](../../../backend/src/application/queries/dashboard-collected-metrics.ts) | 仅按明确引用或同账号、同平台、唯一稳定作品 ID 去重。保留发布快照的已有读数，用采集数据补缺项 | 真实隔离库核对重复、零、无读数、归属待确认和采集故障 |
| [复盘截断跨页读数，混入其他发布的评论](../../../frontend/src/features/review/review-workspace-data.ts) | 对已核实的发布集合取最新快照和热评。筛选无效时仍可看手动复盘 | 101 条采样，两条发布各自保留 40、60，复核评论与时间边界 |
| [浏览、播放、阅读混用](../../../frontend/src/features/daily-report/report-metrics.ts) | 分开标单位，真实零显示 0，缺失显示暂缺。首页说明覆盖范围 | 复盘、日报、发布中心、总览与首页回归 |
| [月历漏排期，组趋势丢失](../../../frontend/src/server/publishing-schedule-query.ts) | 跨年按月份计数，501 条排期取全。核实组范围后按发布 ID 读每日新增 | 两账号真实数据库，选中账号一次查询，错误账号零次趋势查询 |
| [矮屏操作条遮住稿面，已有数据的图靠后](../../../frontend/src/features/draft-workbench/draft-studio-canvas.tsx) | 编辑时操作条回到文档流，[总览](../../../frontend/src/features/group-workspace/group-overview.tsx)优先呈现已有读数的图表 | 见下方页面实测 |

## 数据口径

对照 [修前结果](../t1495/sql-baseline.json) 和 [修后结果](sql-after.json)。同一天的两次来源读数不能直接相加。依照 [T-1356](../../features/t1356-bound-platform-data-visibility.md) 保留已发布快照优先级，仅补缺失指标。样本中后来的目录值 90 和 8 仍然存在。此处展示 10 和 1 是现有来源优先级下的结果，不能据此判断最新平台累计值。

```mermaid
flowchart LR
  A["发布快照<br/>10 浏览 · 1 点赞"] --> C["核实同一作品"]
  B["目录采集<br/>90 浏览 · 8 点赞"] --> C
  C --> D["1 条作品<br/>10 浏览 · 1 点赞"]
  E["播放采样<br/>0 → 8 → 9"] --> F["按账号和发布日期筛选"]
  F --> G["每日新增<br/>8、1"]
```

- 采集链不可用时，作品总数显示未知，发布快照仍可读。读取恢复后与故障前相同。有作品、缺少读数的日期，保留作品数并说明暂无可用指标。没有归属依据的作品不计入账号组。
- 组趋势使用选中发布的播放增量。首页独立日趋势仍要求自己的数据源，未提供时留空。
- 旧调用方若主动省略可选版本基准，仍能追加旧内容。公开接口保持兼容。当前创作入口在编辑已有稿件时携带基准。服务只提供项目最近的审阅时，恢复旧稿不会凭空恢复历史审阅通过状态。

### 数据链路的复验

- 用同一段脚本在两个隔离库分别录入样本，输出的完整 JSON 一致。版本分页回滚、跨页复盘、采集暂时失败与恢复都参与比对。
- [历史指标读取](../../../backend/src/application/queries/dashboard-collected-metrics.test.ts)额外创建 300 个作品，每条 20 个历史读数。查询返回 301 个作品。两条作品查询分别只扫描一次目录，再按作品 ID 查指标索引。见[查询计划摘要](query-plan.json)。测试计时包含诊断查询，仅用于确认访问方式。
- [作品比较](../../../frontend/src/features/daily-report/report-native-comparisons.tsx)、[战报](../../../frontend/src/features/daily-report/share-model.ts)和 [CSV 导出](../../../frontend/src/features/daily-report/report-export.ts)按同一平台口径处理。数据正确性由组件和服务测试核验，没有通过网页下载或向外发送文件。

## 集成过程

并行前修复了[任务选择器](../../features/t1500-parallel-lookup.md)读取历史多模块记录时误拦截本次任务的问题。目标任务存在歧义或写入越界仍然拒绝。隔离工具回归 16 项全部通过。

四个隔离工作树从同一提交 `0e8316ad4` 开始。合入前一次性核对候选，106 条改动路径无交集。按排期、复盘、脚本、看板的顺序合入，每次在集成分支重跑任务包。合入前后逐分支比对 Git 补丁标识，均一致。见[提交、路径及命令](integration.json)。随后按 [T-1501](../../features/t1501-creator-integration.md) 串行处理共用调用方。

| 联调新增证据 | 修前观测 | 修后观测 |
|---|---|---|
| 助手读取 3 个版本 | 每页 1 条时总数变成 1 | 依次返回 3、2、1，末页后为空，仍报告总数 3。保留原内部全量读取顺序 |
| 读取 101 个版本 | 每页都要把全部正文传给应用 | 仓储只传当前页与同一语句快照的总数，恢复后第二页可读初稿，其他账号无权读取 |
| 双账号发布趋势 | 携带账号时先读全组再读目标，范围无效也读一次 | 经页面传递延后查询选项，只读核实后的发布 ID |
| 重复账号、非法日期与错位回执 | 无效筛选被丢弃，部分场景返回两条无关发布 | 阻止扩大查询，提供重置筛选入口，手动复盘仍可使用 |
| 翻月及相邻月份预取 | 重复账号在翻月链接中变成空数组 | 原参数按顺序保留，只有主动重置才移除，当前月份不变 |
| 首页覆盖文案 | 13 条作品中只有 8 条有数据，首页未说明 | 显示覆盖信息并单列 CreatorOS 发布记录。首次运行有 4 个测试在导入阶段超时，改为静态导入后复跑，仅覆盖断言按预期失败，修正后通过 |

## 页面实测

2026-12-13 用 Ego Lite 的 `ego-browser` 操作本地开发实例。合成样本与 [T-1495 的测试数据](../t1495/README.md) 同源。保留[实测数据](layout.json)，含浏览器窗口、元素矩形、命中测试、日期结果、重置链接和首轮读取记录。

| 项目 | 修复前 | 联调结果 |
|---|---|---|
| 总览图表距窗口上沿，1440 × 850 | 861 px | 537.66 px，首张显示有数据的浏览图 |
| 总览图表距窗口上沿，1024 × 690 | 935 px | 565.66 px，首屏可见图表开头，完整图表仍需滚动 |
| 1024 × 690 操作条遮挡编辑区 | 87.59 px | 0 px。两档窗口未聚焦、聚焦、长稿滚动、保存重开共 8 次测量均无重叠 |
| 首页、总览和发布中心的数据覆盖说明 | 同页显示两次 | 每页只显示一次。发布中心保留采集时间和热门内容说明 |
| 仅选小红书的作品比较，1024 × 690 | 日报三栏，浏览卡宽 291 px，另两栏没有适用指标 | 日报和项目复盘均只画浏览图，卡宽 912 px，保留其他口径不适用的原因 |
| 初次进入稿面与首页 | 开发模式重放挂载时，准备和趋势请求先中断一次，会话历史、任务和引导重复读取 | 准备、趋势、会话、任务和引导各返回一次 200。末次载入未再出现稿面发布区的 React key 警告 |

- 用合成稿输入 817 字，只点一次保存。状态从有修改切为已保存，按钮禁用。重开为 v2，默认显示分镜稿，第一段与原文一致。切回纯文本再次逐字核对，两档窗口滚到底都能命中最后一个字符。默认分镜沿用[现有设计](../../features/t1070-director-script-workflow/STRUCTURED_SCRIPT_INTEGRATION.md)。
- 全平台与小红书的 30 天总览都显示 3 条已采集、2 条有浏览数据、累计浏览 10。切换到 12 月 4 至 8 日，逐日分别为有读数 10、实测 0、有作品但缺读数、归属未确认、无作品。后三天都显示 `—`，覆盖说明不同。账号粉丝 123 不随作品日期重复累加。
- 发布中心从 2026 年 12 月翻至 2027 年 1 月再返回，两次均保留平台、小红书浏览 10 和原统计日期。重复账号参数时先提示无法核实，主动重置才清除筛选并保留当前月。非法日期或冲突参数在首页、日报、总览和复盘均未展示全组汇总。总览重置成功，复盘保留手动入口。
- 连接诊断中，开发服务曾报告 `ECONNRESET`。对应请求中，项目准备和日趋势都出现已取消读取，随后又成功读取同一范围。改动只处理仍未发出的首次读取，保留慢读重试、已发出的请求取消和旧响应隔离。未改动全局异常监测。客户端收到本地连通性接口的 200 后主动停止读响应体，仍可在网络事件中看到取消。临时项目没有审阅记录，`scriptReviews.getLatest` 返回未找到。测试未触发生成审阅。
- 组件回归先复现了重复文案、空比较图、严格模式重复读取及向已切换的旧组发送请求。切组测试分别覆盖初次请求尚未发出和已在途两种时机。后者先等到旧读取确实开始，再验证取消和迟到响应隔离。

### 验收边界

本轮没有连接真实创作账号、调用付费模型、上传文件、对外发送或发布。没有用桌面控制浏览器，未操作系统输入法候选框。页面验证使用开发实例。正式启动需要桌面壳的本机启动凭据，未绕过校验。这些记录不证明安装包性能、外部平台可用性或系统输入法行为。保留了任务标签页和现场，恢复了本次临时写入的工作区选择。只结束了本轮私有开发进程。

## 回归与工程检查

查看[命令、结果及修前失败批次](checks.json)。所有数量按本次各自的运行记录列出。不同批次会反复覆盖同一用例，不合计为全仓通过数。

| 范围 | 本次结果 |
|---|---|
| 原始复现 | 25 / 25 通过，修前失败的 22 个场景全部通过。两次独立建库的数据库样本结果一致 |
| 前端联合回归 | 214 个文件、2354 项通过，覆盖全部 37 个新增或修改的前端测试文件 |
| 采集、聚合、项目和发布 | 49 个文件、595 项通过 |
| 版本与助手工具、制作与创作服务 | 常规批次分别通过 168 和 258 项，各跳过 5 和 2 个需 PostgreSQL 的测试。另建临时实例，包含这 7 项的 11 个专项全部通过，实例已释放 |
| 契约与创作 Worker | 契约 599 项，Worker 124 项通过，模型调用使用替身 |
| 交互、导航与时限 | LED-047 对应的 195 项、导航等 300 项、恢复与编导等 235 项通过。超时策略扫描 2980 个文件，配套测试通过。macOS 上跳过 Windows 真实 cmd 入口 |
| 类型检查及构建 | 5 个工作区通过类型检查，生产构建成功，生成 32 个静态页面 |
| 代码检查 | 相对合入前的 `0e8316ad4`，112 个受影响前端文件的 ESLint 错误由 210 降至 204，警告由 76 降至 73，没有新增。边界扫描无新增，原有 5 条仍在。`git diff --check` 通过 |

构建仍有警告。Worker 打包时有 14 条关于 CommonJS 输出中 `import.meta` 不可用的警告。Turbopack 有 55 条文件追踪范围过宽的提示，另有 2 条浏览器可执行文件路径匹配范围提示。尚未据此验证安装包大小或桌面壳中的所有启动路径。

项目快速只读对账仍报 T-1434 的官网前端验收记录与当前流程契约哈希不一致。开始联调前就能复现，相关契约和旧记录未改。另有 BACKLOG 体积和 T-1420 行长度两条警告。本轮只对创作与看板变更验收，未执行全仓正式发布对账。

## 复验入口

从仓库根运行。集成测试的数据库是隔离样本。单项测试和后续回归有重叠，不应合计成独立场景总数。

```sh
set -o pipefail
node --test orchestrator/process/parallel-isolation.test.mjs
pnpm --dir frontend exec vitest run --config ../docs/verification/t1495/vitest.config.mts --maxWorkers=1 --retry=0
pnpm --dir backend exec tsx --tsconfig ../frontend/tsconfig.json ../docs/verification/t1495/dashboard.mts | node docs/verification/t1501/check-dashboard.mjs
pnpm --dir frontend exec vitest run src/features/group-workspace/ src/features/dashboard/ src/features/publishing-center/publishing-route.test.tsx src/server/publishing-schedule-projection.integration.test.ts 'src/app/(creator)/projects/[projectId]/review/review-route.test.tsx' --maxWorkers=1 --retry=0
pnpm --dir frontend exec vitest run src/features/daily-report/ src/features/draft-workbench/project-pipeline-panel.test.tsx src/features/draft-workbench/draft-workbench-page.performance.test.tsx src/features/draft-workbench/draft-studio-canvas.test.tsx src/features/draft-workbench/auto-first-draft.test.tsx --maxWorkers=1 --retry=0
pnpm --dir frontend exec vitest run src/features/copilot/ai-copilot-content.test.tsx src/features/onboarding/ --maxWorkers=1 --retry=0
env -u CREATOROS_T1074_ISOLATED_PG_URL -u CREATOROS_TEST_POSTGRES_URL DATABASE_URL='' pnpm --dir backend exec vitest run src/application/chat/assistant-system-root.integration.test.ts src/modules/artifacts/ --maxWorkers=1 --retry=0
pnpm --dir frontend exec tsc -p ../docs/verification/t1495/tsconfig.json --noEmit
node tools/timeout-policy/verify.mjs
node orchestrator/process/boundary-scan.mjs
NODE_OPTIONS=--max-old-space-size=6144 pnpm --workspace-concurrency=1 -r typecheck
```
