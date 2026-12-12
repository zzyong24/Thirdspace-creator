# T-1495 复现记录

适用于 `b5e211d9e`，2026-12-12。参见[审计报告](../../research/t1495-creator-stability-audit.md)和[四个看板案例](./overview.html)。全部数据均为测试样本。诊断文件放在独立目录，前后端日常测试不会自动加载这批有意保留的失败断言。

## 最短复现

在仓库根目录使用 Node 25 和 pnpm。实测为 Node 25.9.0、pnpm 10.32.1。依赖来自仓库锁文件。

```sh
pnpm --dir backend exec tsx --tsconfig ../frontend/tsconfig.json ../docs/verification/t1495/dashboard.mts
pnpm --dir frontend exec vitest run --config ../docs/verification/t1495/vitest.config.mts --maxWorkers=1 --retry=0
NODE_OPTIONS=--max-old-space-size=6144 pnpm --dir frontend exec tsc -p ../docs/verification/t1495/tsconfig.json --noEmit
```

第一条只打开内存 PGlite。建用户、组、账号、导入项目和发布，走采集任务领取、分页提交、汇总与查询接口。随后模拟读取出错及恢复，再追加脚本版本和第二条发布，独立检查版本和复盘。最后为趋势测试另建一组，使用前端路径配置加载真实的发布中心筛选逻辑。没有真实平台请求。输出与 [SQL 基线](sql-baseline.json)一致，命令成功只表示拿到结果。样本日期由程序注入，输出按北京时间的发布日期筛选。

第二条按预期行为写断言。当前源码退出码为 1，25 项中 3 个对照通过、22 个失败。完整运行两轮，逐项比对场景名、状态及每个断言的首行错误，结果一致。见[专项基线](component-baseline.json)。同一问题可能出现多条失败。修复后逐项重跑，切勿把已知异常改成正确期望。第三条单独检查诊断文件的类型，仓库默认类型检查不包含本目录。

| 文件 | 对照通过 / 暴露问题 | 测试边界 |
|---|---:|---|
| [draft.test.tsx](draft.test.tsx) | 1 / 6 | TipTap、整稿卡、首次起草和编辑信号用真实组件。替换路由、编导请求与客户端回执，按指定顺序完成异步操作 |
| [works.test.tsx](works.test.tsx) | 0 / 2 | 文章、图文分别收到明确的 409，保留标签页存储、重新挂载和读取 v2。检验下一次操作是否继续发送已拒绝的 v1。排版子组件与接口替身不进行真实生成 |
| [workbench.test.tsx](workbench.test.tsx) | 1 / 4 | 实际加载逻辑和稿面组件，简化布局。用三个版本、一个指向 v1 的指针测试标题与登记提示。只读登记表的状态，未填写或提交发布 |
| [review.test.tsx](review.test.tsx) | 0 / 3 | 真实复盘汇总和发布筛选。模拟按页查询服务，数据库的分页顺序另由 SQL 样本核实 |
| [comment-scope.test.tsx](comment-scope.test.tsx) | 0 / 2 | 真实项目复盘路由和评论排序，模拟账号组与查询端口。比较页面收到的发布 ID 和评论 ID |
| [calendar.test.tsx](calendar.test.tsx) | 1 / 3 | 用两条发布的模拟服务，运行实际服务端月历拼装、账号组过滤和日历组件。分别让日趋势、快照和版本摘要读取失败，组概览保持可用 |
| [calendar-month.test.tsx](calendar-month.test.tsx) | 0 / 2 | 在内存 PGlite 通过真实项目及组排期服务创建跨年两条记录。另模拟同月 501 条的分页接口。两例均执行发布中心查询并渲染月历组件的统计文字 |

## 把数值对回数据源

- 12 月 4 日的一篇小红书作品，平台作品 ID 为 `same-note`。历史导入快照为 10 浏览、1 赞。目录采集为 90 浏览、8 赞，两个关联发布字段都空。观察 `before`、`linked`、`typed`、`after[0]`。对同一作品的两个累计观察求和会高估。
- 12 月 5 日的 0 是实测。6 日只有 `sourceMissing`，7 日只有目录，8 日没有作品。模拟粉丝数 123 单独注入，验证账号指标与作品指标互不替代，不代表小红书正式采集支持此字段。
- `outage` 和 `recovered` 模拟采集汇总临时不可读和恢复。`fullOverviewBlockedByDashboard` 单独让首页待办查询抛错，对照精简查询与整页查询的依赖。
- `editing` 用相同初始版本先后提交两次。验证带基准时拒绝过时写入，省略时旧稿可成为当前版，历史稿仍在。随后恢复，按每页一条请求版本列表。
- `review` 从同一项目两次发布读取 101 条保留时间顺序的快照。第一条发布原有 1 条，再追加 99 条较新的快照。第二条发布只有 1 条更早的快照。分别读取前两页与逐发布最新值。
- `publishingTrend` 为独立抖音组创建一条发布，三天的累计播放分别为 0、8、9。实际执行每日新增查询和组概览查询，首页无关待办数据用空值替身。将查询结果传入发布中心实际筛选函数，仅提供相关字段。筛选前新增 8、1，筛选后趋势空，发布仍为一条，总播放为 9。

## 页面观测

[布局与可见文字](layout.json)来自当次本机开发服务、隔离 PGlite 和 Ego Lite。测试视口为 1440 × 850 和 1024 × 690，取页面实际元素边界和操作条中央的命中元素。用独立样本复核时，在第一条命令末尾加 `--browser` 可以只创建一个新的临时库，脚本不启动浏览器，不读已有库。它额外打印仅供本机开发实例使用的临时路径和合成 ID，跳过写入额外版本、101 条复盘数据和另建趋势测试组的步骤。仅在隔离实例中选择“数据核对”测试组，日期选 2026-11-13 至 2026-12-12。

1. 总览切换全部平台、小红书、全部平台。比较指标卡、平台图表与覆盖提示。全部平台的样本只有小红书有可用的浏览数。
2. 打开“导入作品与采集对账”，对照发布按钮、已发布标记、平台提示和资料、审阅、发布三个面板。比较 `script-prosemirror` 与 `studio-floating-ai-bar` 的边界，验证重合区的命中结果。
3. 打开发布中心和项目复盘，检查同一作品的单位。10 对应导入快照，不能直接与双来源汇总的 100 等同。

浏览器交互停止前完成了上述观测。另一次编辑流程只保留到输入和尺寸测量，未取得保存再读取的完整记录。恢复版本的结论来自专项组件与 SQL 测试。此次没有做安装版原生文件保存、真实剪贴板、生产账号、付费生成或平台发布。

## 既有回归

以下命令采用 zsh 或 bash 的花括号展开。各批次有重叠，不合并为全仓通过数。保持原超时，关闭 Vitest 自动重试。

```sh
pnpm --dir frontend exec vitest run src/features/{draft-workbench,group-workspace,dashboard,project-overview,article,projects,production,publishing-center,review,topics,content-calendar,reference-editors,script,intelligence,assets,creative-canvas} src/components/{analytics,shell} --maxWorkers=3 --retry=0
pnpm --dir frontend exec vitest run src/features/script/script-version-restore.test.tsx src/features/review/analytics-review-page.test.tsx src/features/copilot/chat-script-draft-card.test.tsx src/features/copilot/ai-copilot-content.test.tsx src/features/copilot/work-candidate-adoption.ui.integration.test.tsx --maxWorkers=1 --retry=0
pnpm --dir frontend exec vitest run src/features/copilot/ai-copilot-interactions.test.tsx src/features/knowledge/knowledge-dump-zone.test.tsx src/features/topics/topics-interactions.test.tsx src/components/overlays/overlay-routing.test.tsx src/lib/copilot-navigation.test.ts src/features/copilot/chat-tool-trace.test.tsx src/features/automations/run-controls.test.tsx src/features/automations/cadence.test.ts src/server/publishing-schedule-projection.test.ts src/features/daily-report/ src/features/draft-workbench/draft-workbench-page.bug8.test.tsx --maxWorkers=2 --retry=0
pnpm --dir backend exec vitest run src/application/queries/{group-workspace,dashboard-collected-metrics,dashboard-native-trend,dashboard-read-performance}.test.ts src/modules/{analytics,ingestion,platform-collection,projects,publishing}/ src/modules/execution/persistent-task.service.test.ts --maxWorkers=2 --retry=0
pnpm --dir backend exec vitest run src/modules/ingestion/ingestion.douyin.test.ts -t '校验源→fetch→createRun→ingestMetrics→completeRun' --maxWorkers=1 --retry=0
pnpm --dir backend exec vitest run src/modules/articles/ src/modules/graphic-posts/graphic-posts.integration.test.ts src/modules/creative-results/graphic-series.integration.test.ts src/modules/production/{material-export,production-v2-compile}.test.ts src/modules/execution/video-render/ src/modules/ai/project-transcription-submission.test.ts src/modules/intelligence/transcript-{runner,source-recovery.service}.test.ts src/modules/artifacts/artifacts.service.t730.test.ts --maxWorkers=1 --retry=0
pnpm --dir ai-worker exec vitest run src/execution/{durable-generation-model,external-chat-recovery,generation-replay,structured-worker-generation,chat-generation-worker}.test.ts src/runtime/{wechat-article-candidate,graphic-post-text,graphic-card-plan,transcript-postprocess}.test.ts src/prompt/creative-output-recovery.test.ts src/prompt/templates/{video-decisions,graphic-post-text,graphic-card-brief}.test.ts --retry=0 --maxWorkers=1
pnpm --dir contract exec vitest run --maxWorkers=2 --retry=0
```

| 批次 | 当场所见 |
|---|---|
| 前端 186 个文件 | 1,903 / 1,905。复盘侧栏文字与版本恢复预览各失败一次 |
| 前端聚焦 5 个文件 | 225 / 226。仅侧栏仍失败。后来单跑侧栏断言仍失败，恢复文件独立再跑 5 轮，每轮 4 / 4 |
| 导航、助手、运营分析、排期等 23 个文件 | 289 / 289，含 LED-047 对应文件 |
| 后端 49 个文件 | 591 / 592。抖音导入首例 21.692 秒触及原 15 秒超时，单例原预算复跑约 5.16 秒通过。使用模拟数据源和真实测试库 |
| 制作与创作服务 14 个文件 | 首轮 258 通过，2 项真实 PostgreSQL 条件测试跳过。之后用仓库的[临时实例工具](../t1246/round-2/unit/owned-pg-runtime.cjs)创建独立实例，按 `T1062 真实PG项目归档先提交` 筛选两个文件，两项均通过，临时实例释放成功 |
| Worker 13 个文件 | 124 / 124。使用测试模型或模拟响应 |
| 契约 92 个文件 | 599 / 599 |

```sh
git diff --check
node tools/timeout-policy/verify.mjs
node orchestrator/process/boundary-scan.mjs
NODE_OPTIONS=--max-old-space-size=6144 pnpm --workspace-concurrency=1 -r typecheck
node orchestrator/process/pmem.mjs sync
node orchestrator/process/reconcile.mjs --profile quick --read-only
```

控制面结果和既有问题见[主报告](../../research/t1495-creator-stability-audit.md#verification)。快速对账不会执行全部发布守卫。

任务完成后再同步一次，开放项回到原有的 278 条。`PROJECT.md` 仅有同步分支标记变化。进度检查最初把该文件内既有 T-709、T-640 的签名任务识别为本次新增复杂度。核对与基线一致后，撤回无关的分支标记变化，缩小本任务文件清单。未修改历史任务、签名配置、检查规则或复杂度账本。
