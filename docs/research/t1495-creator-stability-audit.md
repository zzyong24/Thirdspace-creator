# CreatorOS 内容创作及数据看板审计

2026 年 12 月 12 日 · [T-1495](../features/t1495-creator-stability-audit.md) · 源码 `b5e211d9e` · [复现步骤](../verification/t1495/README.md) · [四个看板案例](../verification/t1495/overview.html)

**先保护正在写的稿，再校准复盘数字。** 采纳整稿后继续输入或者切项目，迟到的回执会影响此刻打开的编辑器。恢复旧稿后，审核提示可能套错版本。看板的误差有两个方向，同一作品可能被计两遍，采样较少的作品也可能被遗漏。用这些数字决定下次选题前，应当能核对作品清单、采集时间和单位。

这是检查结果，未改产品行为。专项 25 个场景中，3 个正常对照通过，22 个边界场景未通过。下文结合数据库和页面观测合并为 9 组，数量不代表故障发生率。**已复现**指在指定组件、真实查询或隔离开发页面上见到结果。**代码风险**指实现有缺口，未观察到完整用户后果。全部样本为合成数据。

<a id="findings"></a>

## 发现与建议处理顺序

| 顺序 | 影响 | 创作者能看到什么 | 验证位置 |
|---|---|---|---|
| [1 整稿采纳](#write) | 高，可能丢未保存输入 | 在甲点采纳，进入乙后看到甲的脚本 | 编辑器和整稿卡 |
| [2 自动起草](#draft) | 高，可能采纳错误候选 | 旧卡自动确认，或离开再回来一直没有初稿 | 起草组件和稿面 |
| [3 保存重试](#save) | 高，过期写入或无法续写 | 拒绝后再点保存无新请求，文章和图文重试沿用旧版 | 三种编辑器、SQL |
| [4 恢复版本](#restore) | 高，登记提示可能反转 | 正文 v1、标题 v3，阻断跟随错误版本 | 稿面、登记表、SQL |
| [5 作品计数](#identity) | 高，会夸大效果 | 一篇笔记被算成两篇，两次累计值被加在一起 | 入库、查询、总览 |
| [6 复盘范围](#review) | 高，影响归因和选题 | 两条发布只统计一条，评论可能来自筛选外 | SQL、复盘路由与汇总 |
| [7 指标表达](#metric) | 中，可能误判内容质量 | 小红书浏览变成播放，缺失点击率显示 0.0% | 页面和指标计算 |
| [8 月历与趋势](#calendar) | 高，可能误判漏发 | 辅助读取失败时，当月已发布数显示为零 | 月历、组筛选、查询依赖 |
| [9 稿面与首屏](#layout) | 中，小窗口影响输入 | 浮条遮住编辑区，已有数据的图排在空图后 | 两档视口实测 |

### 修复前怎样减少影响

- **写稿时**，尽量只用一个窗口编辑同一篇。采纳整稿前先保存，等确认完成并核对正文后再继续输入或切项目。如果已看到别的项目的内容，暂停保存，先核对项目与版本。
- **保存失败时**，先在本地另存一份手改内容，再查版本历史，确认哪一次写入成功。出现冲突时先对比当前版，避免刷新丢掉未保存输入。
- **恢复旧稿后**，按版本菜单和正文核对准备登记的内容，重新审阅选中的版本。只凭标题或阻断颜色无法确认审核对象。
- **排期和复盘时**，月历突然归零先核对平台和发布记录，跨月时单查次月 1 日。分析选题效果先看对应平台原始读数与更新时间，缺失或来源冲突时暂缓排名。

### 一条作品如何走到看板

```mermaid
flowchart LR
    I["选题 / 素材 / 雷达"] --> D["脚本与候选<br/>① ② ③"]
    D --> V["当前版本与审核<br/>④"]
    V --> W["文章 / 图文 / 发布物料"]
    W -->|平台发布后登记| P["发布记录"]
    H["历史作品导入"] --> P
    P --> S["发布快照与评论"]
    C["平台采集任务"] --> T["作品目录与指标"]
    S --> M["按账号、作品、指标合并<br/>⑤"]
    T --> M
    S --> R["项目复盘与评论<br/>⑥"]
    M --> O["总览与平台指标<br/>⑦ ⑨"]
    P --> K["发布月历<br/>⑧"]
    S -.表现读取故障会影响筛选.-> K
```

箭头表示数据关系。“已生成物料”“已登记发布”“已采到数据”是三个独立状态。下面每处建议都保留原来能正常完成的操作，并给出修后可复查的结果。

## 从创作者的操作看功能边界

| 想做的事 | 当前入口与实际能力 | 容易卡住的地方与建议 |
|---|---|---|
| 从线索开始 | [选题](../../frontend/src/features/topics/topics-interactive-region.tsx)和[雷达](../../frontend/src/features/intelligence/use-project-upgrade-queue.ts)可接入项目。可手动补 [TXT、MD、SRT、VTT](../../frontend/src/features/intelligence/intelligence-transcript-upload.ts#L3) | 区分已收录、可转写、待补原文。按[万有引擎边界](../features/t1494-everyinfra.md)，图文跳过转写，视频号解密仍有明确缺口。未用真实平台或付费接口测成功率 |
| 写口播稿 | 可手写、请求编导、采纳整稿、按版本恢复。普通保存对照通过 | 确认和保存过程中仍可输入，建议显示目标版本和等待状态，保留本地草稿、对比和撤销入口 |
| 从脚本再创作 | [生成文章和图文](../../frontend/src/features/draft-workbench/creation-flow-ctas.tsx#L39)以保存后的脚本为依据，可分别预览采纳和调整 | 在两个成稿上标明来自哪一版脚本。冲突后保留手改，允许对比新版本。文章、图文分别展示是否完成 |
| 排版、复制、导出 | 文章与图文有独立编辑器。[文件保存](../../frontend/src/features/reference-editors/save-editor-file.ts#L10)区分网页开始下载、桌面已保存和取消 | 保留这三个状态。真实系统文件、粘贴到目标应用的格式和剪贴板仍需安装态验证，见 [T-1419](../features/t1419-article-workbench-style-restoration.md) |
| 做视频 | 可使用视频素材、脚本与转写。[制作入口按需求隐藏](../features/t1464-hide-video-production.md)，[旧链接校验后返回项目](../../frontend/src/app/%28creator%29/projects/%5BprojectId%5D/production/page.tsx#L8) | 历史编译和渲染用例通过只能说明底层部分能力仍在。当前工作台不能承诺从脚本直达成片导出 |
| 准备发布、复盘 | 稿面可看发布物料、审阅，使用[抖音完整链接或视频编号登记已发布](../../frontend/src/features/draft-workbench/register-published-form.tsx#L91)，再从发布中心或项目进入复盘 | 明示具体支持的平台、登记和采样状态。用“准备物料”“登记已发布”“查看复盘”区分下一步，避免误以为已经代发 |

<a id="write"></a>

## 1　整稿确认回来时会覆盖当前编辑器

**已复现。** 在甲的整稿卡点击采纳，在等待确认的过程中继续输入。确认成功后，新输入消失，编辑器也退出未保存状态。第二种路径是在等待时卸载甲的卡并打开乙的编辑器，乙会显示“甲项目候选”。确认接口和路由由测试替代，实际运行的是整稿卡与 TipTap。[测试](../verification/t1495/draft.test.tsx)证明了编辑器内容错位，未证明乙的数据库记录被改写。

[采纳回调](../../frontend/src/features/copilot/chat-script-draft-card.tsx#L249)等待后广播 `artifactId: null` 的[整稿信号](../../frontend/src/features/script/script-write-signal.ts#L13)。[编辑器](../../frontend/src/features/script/script-rich-editor.tsx#L311)只在双方都有稿件 ID 时比对，随后直接换正文、标已保存。

**建议与验收。** 发起时记录账号组、项目、稿件、基准版本与本地编辑次数。返回后逐一核对，已切页或已输入时只提示有新版本，保留当前输入供对比。用快慢两种回执顺序、切页再返回、空白首稿和自动保存同时跑，确认不会跨项目改稿，也不会重复追加版本。

<a id="draft"></a>

## 2　自动起草可能误采纳旧卡，也可能漏发

**已复现，触发有条件。** [起草标记](../../frontend/src/features/draft-workbench/auto-first-draft-signal.ts#L13)只记项目和 10 分钟有效期。[新请求发出](../../frontend/src/features/draft-workbench/auto-first-draft.tsx#L23)后、取得新任务 ID 前，挂载同项目仍待确认的旧卡，[旧卡](../../frontend/src/features/copilot/chat-script-draft-card.tsx#L276)会调用一次确认，无需点击。此用例主动安排了旧卡挂载，未在真实历史会话测发生频率。

另外，在首次创建输出的请求返回前离页，回到空项目时本地“已开始”标记仍在，编导未收到请求。相反，[准备状态读取失败](../../frontend/src/features/draft-workbench/draft-workbench-data.ts#L596)会被[空稿判断](../../frontend/src/features/draft-workbench/draft-workbench-page.tsx#L207)当成没有登记，触发 `autoSend`。已确认登记的正常对照不会重复请求。见[起草测试](../verification/t1495/draft.test.tsx)和[工作台测试](../verification/t1495/workbench.test.tsx)，没有调用真实模型。

**建议与验收。** 只让与本次请求及输出匹配的确切任务消费自动采纳资格。准备状态未知时保留手动起草和重读入口。区分创建中、已发出和已确认，取消未发出的请求时释放标记。验证旧卡、延迟、断网重入和准备流程并发下，每次只发起对应的一次操作。

<a id="save"></a>

## 3　保存明确失败后难以重试，同时编辑时旧稿可成为当前版

| 操作与结果 | 原因和证据 |
|---|---|
| 脚本首次保存收到明确未写入的 400，修正后再点两次，仍只有第一次写入请求 | [脚本保存](../../frontend/src/features/script/script-rich-editor.tsx#L337)保留原请求，重试只查未知结果，[按钮回调](../../frontend/src/features/script/script-rich-editor.tsx#L429)未展示异常原因。[编辑器测试](../verification/t1495/draft.test.tsx) |
| 文章或图文“重新组织内容”收到明确 409，原标签页重新读取 v2 后再点，仍发送 v1 | [文章](../../frontend/src/features/article/article-workbench.tsx#L384)和[图文](../../frontend/src/features/projects/graphic-post-workbench.tsx#L93)都保留旧请求。[两组测试](../verification/t1495/works.test.tsx)覆盖相同操作 |
| 两次写入都基于 v1。带基准时第二次被拒绝，省略时旧稿成为当前版，其他版本仍在历史中 | [契约](../../contract/src/operations/artifacts.ts#L50)和[后端](../../backend/src/modules/artifacts/artifacts.repository.ts#L360)已支持冲突检查，[脚本请求](../../frontend/src/features/script/script-rich-editor.tsx#L367)省略 `expectedCurrentVersionId`。[SQL 的 editing](../verification/t1495/sql-baseline.json) |

**建议与验收。** 确定未提交的校验错误允许修正后新建请求。版本冲突先取回新版供对比，保留用户输入。只有响应丢失、可能已写入时才复用原请求查回执，确认前避免再次追加。已有脚本保存携带实际编辑基准。用两个窗口分别验证明确拒绝、响应丢失、恢复后继续输入和新版本冲突，历史不丢且正常保存仍只增加一版。

<a id="restore"></a>

## 4　恢复旧稿后，标题和审核沿用历史总数

**已复现。** 创建三版后恢复 v1，SQL 当前指针指向 v1。工作台正文、菜单选中项均为 v1，标题写 v3。向登记表分别传入两份阻断报告，v1 报告只提示，v3 报告却阻断。[工作台用例](../verification/t1495/workbench.test.tsx)检查了页面与登记表状态，未提交登记或外部发布。

[稿面数据](../../frontend/src/features/draft-workbench/draft-workbench-data.ts#L638)同时有版本总数和当前指针。[标题](../../frontend/src/features/draft-workbench/draft-workbench-page.tsx#L189)、[发布区](../../frontend/src/features/draft-workbench/draft-workbench-page.tsx#L387)用总数，[审核判断](../../frontend/src/features/draft-workbench/review-publish-gate.ts#L41)只比较“小于”。回滚后，总数与当前版本号不相等。

**建议与验收。** 按当前 ID 取实际版本号，审核按同一稿件、同一版本匹配。验证回滚、再编辑以及新旧两份报告同时存在。另有[版本分页](../../backend/src/modules/artifacts/artifacts.transport.ts#L171)问题，实测每页 1 条时第 1、2 页都返回全部三版。[现有读取](../../frontend/src/features/script/script-editor-data.ts#L144)只找第一页，修分页时需同步支持按 ID 读取当前版，验证超过 100 版后恢复首版仍能打开。

<a id="identity"></a>

## 5　同一作品的两份累计数据可能重复计数

**隔离数据库复现。** 先有历史导入发布，再经采集任务领取、分页提交、账号组查询读回。两端的用户、账号、平台、平台作品 ID `same-note` 和发布日期相同，目录的两个内部发布关联字段均未指向该发布。见[构造过程](../verification/t1495/dashboard.mts#L203)和[读数](../verification/t1495/sql-baseline.json)。

| 12 月 4 日发布的同一篇笔记 | 作品记录 | 浏览 | 点赞 |
|---|---:|---:|---:|
| 12 月 10 日历史快照 | 1 | 10 | 1 |
| 12 月 11 日目录采集 | 1 | 90 | 8 |
| 总览当前合计 | **2** | **100** | **9** |

这组样本可确认一篇作品。两次累计观测不能相加，也不能仅凭日期决定改用 90。**触发条件是两边都有记录且缺少内部关联**。生产中有多少这样的记录尚未测量。样本通过服务创建历史发布，未证明当前所有入口都会产生这种组合。

- [汇总去重](../../backend/src/application/queries/dashboard-collected-metrics.ts#L28)依赖内部发布引用。[账号组汇总](../../backend/src/application/queries/group-workspace.ts#L67)再将剩余目录贡献和历史快照相加。[旧导入回填](../../backend/src/modules/ingestion/ingestion.service.ts#L953)在该分支限抖音，[小红书目录](../../frontend/src/server/persistence-client.ts#L4876)独立采集浏览与点赞。
- [归属查询](../../backend/src/modules/platform-collection/platform-collection.service.ts#L957)还区分是否有可归属的采样证据。12 月 5 日实测 0，6 日只有来源缺值，覆盖数为 0 却显示“共 1 条作品有数据”，7 日仅有目录条目，按现有规则列为未确认归属，8 日没有作品。四天都可独立显示注入的账号粉丝数 123。**需要改清楚的是覆盖说明**，无采样时不能凭当前账号关系给历史作品指定归属。
- 正常降级值得保留。采集汇总临时失败时，历史 10 浏览仍可见，并有来源不可读提示。恢复后再次出现重复计数，说明单次刷新消不掉该问题。

**建议与验收。** 依[现有指标和归属约束](../features/t1356-bound-platform-data-visibility.md#L21)，在同一用户、账号、平台和有效归属范围内，用稳定作品 ID 核对内部关联，保留两份原始观测。仅合并同定义、同单位、同累计窗口的指标，冲突列为待核，不按标题猜测。正反两种入库顺序、已关联、仅目录、同名不同 ID、同 ID 不同账号、转组和隐藏发布都应分别验证。并列“已归属作品”“有浏览读数的作品”“缺值原因”，确认零值保留。

<a id="review"></a>

## 6　项目复盘先截断快照，图表与评论的筛选范围也不同

**数据库与前端分别复现。** 同一项目有 A、B 两条发布。A 的 100 条记录较新，最新读数 40，B 唯一一条较早，读数 60。[SQL](../verification/t1495/sql-baseline.json)显示第 1 页只有 A，第 2 页才有 B，逐发布取最新能拿到 40 和 60。[单账号复盘](../verification/t1495/review.test.tsx)只显示 40，也没有请求 B 的评论。

[数据库按时间分页](../../backend/src/modules/analytics/analytics.repository.ts#L280)，[页面只读取前 100 条](../../frontend/src/features/review/review-workspace-data.ts#L418)，随后才[按发布取最新值](../../frontend/src/features/review/analytics-review-view-model.ts#L245)。账号组的图表另走日报接口，不能把单账号误差直接套到组图表上。

[组复盘路由](../../frontend/src/app/%28creator%29/projects/%5BprojectId%5D/review/page.tsx#L105)给图表筛选到 A 时，传给页面的评论仍有 A、B。另一次 A 有 100 条各 1 赞的评论，B 有一条 1000 赞，[合并逻辑](../../frontend/src/features/review/review-workspace-data.ts#L706)凑足 100 条就停止，B 未入榜。[测试](../verification/t1495/comment-scope.test.tsx)证明的是同一项目内筛选范围错位，无跨用户读取证据。

**建议与验收。** 先确定有权查看且符合筛选的发布 ID，再取每条发布的最新快照。趋势历史可另行分页。图表、评论和复盘依据共用相同范围，按全范围排序后截取热榜。复测第 99、100、101 条，给 A 追加旧快照时 B 不应消失。切换平台后，图表和评论应同时更新，部分读取失败应标明覆盖不全。

<a id="metric"></a>

## 7　浏览、播放和未知值在不同页含义变了

**已复现。** [总览](../../frontend/src/features/group-workspace/platform-metrics.ts#L9)把小红书标为浏览。[发布中心](../../frontend/src/features/publishing-center/publishing-group-scope.ts#L12)没有浏览总卡，热榜把同一历史快照写成“小红书 · 10 播放”。[复盘指标](../../frontend/src/features/daily-report/report-metrics.ts#L18)把小红书的 `views` 归到视频，在[开发页面](../verification/t1495/layout.json)看到“视频播放比较”下有小红书。10 来自历史快照，总览 100 含双来源合计。两页的范围和单位均要核对。

另一个[专项样本](../verification/t1495/review.test.tsx)只有 41 次播放、实测 0 赞，没有评论、收藏、新增粉丝读数，点击率为空。[单账号指标计算](../../frontend/src/features/review/analytics-review-view-model.ts#L265)却把缺失项显示成 0 或 0.0%。**代码风险**还包括[漏斗](../../frontend/src/features/review/analytics-review-view-model.ts#L347)用点击率反推曝光、用收藏代替转化，而[无障碍说明](../../frontend/src/features/review/analytics-review-interactive-region.tsx#L397)固定按五段读出，实际数据只有三或四段。

**建议与验收。** 各页共用平台指标定义，小红书浏览、视频播放、文章阅读分别列示。每项显示覆盖数和更新时间，已测零保留 0，缺值用“—”并给原因。推算值和替代指标直写“估算曝光”“收藏”，无障碍描述按实际阶段生成。相同时间、来源、筛选下，卡片、热榜、图例和可读说明应能逐条对上。

<a id="calendar"></a>

## 8　月历会漏掉发布、重复计算跨月排期，组趋势也可能丢失

**已复现。** 同组两条发布，账号筛选后应有 A 一条。正常对照显示一条。分别让日趋势、快照、版本摘要读取失败，保持组概览可用，[三次结果](../verification/t1495/calendar.test.tsx)都显示“本月发布 0 条 · 排期 0 条”。原始月历已读到两条，记录未被删除。

[表现拼装](../../frontend/src/server/publishing-schedule-projection.ts#L351)出错后返回空表现列表，[组内过滤](../../frontend/src/features/publishing-center/publishing-group-scope.ts#L9)用这个列表决定月历可见集合，[月历](../../frontend/src/features/content-calendar/content-calendar-view.tsx#L218)按空集合显示零。应独立按有权访问的发布元数据做筛选，表现失败只影响指标。验收时 A 仍可见，B 始终不可见。无法确认范围时提示暂时无法核实，不能退回全组数据。

**排期还有两种计数偏差。** [跨年和分页测试](../verification/t1495/calendar-month.test.tsx)渲染了月历标题下的实际统计文字。

| 样本 | 当前结果 | 最小修复与验收 |
|---|---|---|
| 真实内存库分别创建 12 月 31 日、1 月 1 日排期 | 12 月显示 2 条，1 月仍显示 1 条。[页面查询](../../frontend/src/server/publishing-schedule-projection.ts#L323)以次月 1 日为结束日期，[存储查询](../../backend/src/modules/content-calendar/content-calendar.repository.ts#L243)含结束当天 | 保持现有含尾日契约，页面只查本月最后一天。复测闰年 2 月、12 月跨年，单条排期只计入一个月 |
| 模拟同月 501 条排期的分页返回 | 页面只显示 500 条。[调用方](../../frontend/src/server/publishing-schedule-projection.ts#L330)固定取第 1 页后丢弃总数 | 分页读全或显示已加载数量及继续加载入口。复测 499、500、501 条，读取中断应有不完整提示 |

**趋势丢失也已复现。** [第二个隔离组](../verification/t1495/dashboard.mts#L390)只有一条抖音发布，无平台和账号筛选，日期覆盖全部采样。三天累计播放 0、8、9，[日增量查询](../../backend/src/modules/analytics/analytics.repository.ts#L340)正确返回 8 和 1。[组概览](../../backend/src/application/queries/group-workspace.ts#L103)为减轻首页开销，趋势固定为空。[发布中心](../../frontend/src/app/%28creator%29/publishing/page.tsx#L54)用它[替换已有趋势](../../frontend/src/features/publishing-center/publishing-group-scope.ts#L14)，最后总播放 9、发布 1 条，趋势为空。见 [publishingTrend](../verification/t1495/sql-baseline.json)。应按选中的发布和日期范围单独读日增量，缺少相邻样本时留空。不能在有筛选条件时直接复用未筛选的全组趋势。

**依赖风险。** 只让[首页待办查询](../../backend/src/application/queries/group-workspace.ts#L48)失败，完整组概览随之失败，精简查询仍能返回。[日报页](../../frontend/src/app/%28creator%29/daily-report/page.tsx#L16)等仍依赖完整概览。建议按需读取筛选条件，让首页待办异常时其他页面仍能独立查询。

<a id="layout"></a>

## 9　窄屏稿面受遮挡，最有用的图出现较晚

[隔离页面测量](../verification/t1495/layout.json)使用 CSS 像素。两档宽度均未测到主区横向溢出，切换到小红书时能正确收窄指标类型。资料、审阅、发布三个面板都能打开。

| 视口 | 编辑区与浮动编导条重叠 | 总览图表容器顶边 | 直接影响 |
|---|---:|---:|---|
| 1440 × 850 | 0 | 861 | 指标卡首屏可见，图表起点在首屏以下 11 像素 |
| 1024 × 690 | 87.59 | 935 | 编辑区第 414 至 694 像素间，操作条占第 545 至 633 像素，中央命中操作条。图表起点低于首屏 245 像素 |

- [编导条](../../frontend/src/features/draft-workbench/draft-studio-canvas.tsx#L312)与编辑区重叠不代表所有文字都无法访问。建议矮窗口预留底部高度或就地折叠。测试滚到最后一行、中文输入法选词、选中文本和切换侧栏，光标所在行应能看清和点击。
- [总览](../../frontend/src/features/group-workspace/group-overview.tsx#L42)在只有小红书有读数时，全平台先列空的视频播放、文章阅读图，第三张才是有数的浏览。建议优先显示有读数的图，实测零也算有读数。缺指标的平台保留说明和筛选入口，避免让用户滚过多张空图。
- 小红书导入作品实际显示“系统会从抖音逐步补齐逐字稿”，[提示](../../frontend/src/features/draft-workbench/draft-workbench-page.tsx#L188)只看是否导入。页面同时出现“发布”和“已发布 · 看复盘”。[流式加载](../../frontend/src/features/draft-workbench/draft-workbench-data.ts#L631)先填空值，[顶栏按钮](../../frontend/src/features/draft-workbench/draft-workbench-page.tsx#L102)仍用首批值，详情另行加载。审阅状态和资料数也有同类代码风险。建议标题、按钮和面板复用同一份加载结果，按实际平台和转写能力提示。

## 看板如何支持创作决策

1. **先说这一屏在算什么。** 固定显示账号组、平台、账号、发布日期范围、数据更新至何时。把“期间发布作品截至采集时的累计表现”与“每日新增”分开。每张卡可以展开贡献作品，列出来源、采集时间、缺值原因和关联冲突。
2. **判断是否值得再做一期。** 同平台按发布后第 1、3、7 天比较，缺日不补零。下钻到作品和同范围高赞评论后，允许带着原文链接回到选题，保留人工选择。不同口径的浏览、阅读、播放单独比较。
3. **明确下一步动作。** 日历按计划、已排期、待处理、已登记、指标待更新区分。读取故障保留已核实记录，展示上次成功时间，允许只重试失败环节。若平台归属或重复状态未核实，先提供核对入口，避免鼓励重复发布。

参考了[麦田的项目说明](https://github.com/CzzzzzzJ/mdldm-maitian)，其中账号作品和创作项目可以分别查看，采集失败保留上次结果，复盘比较同一发布天数，查重不确定时提示人工核对。CreatorOS 可保留“上次成功”供查看，同时将本次不可用明确标为未知。[Postiz 的功能与自托管说明](https://github.com/gitroomhq/postiz-app)将排期、日历与分析能力分列，并注明分析接口需要对应权限。可借鉴这种提示方式，分别展示账号已绑定、允许采集、最近采集成功的状态。外部参考限于公开说明，未安装它们或用本地账号实测。

<a id="verification"></a>

## 验证结果与边界

- [复现说明、命令和分批结果](../verification/t1495/README.md) · [专项结果](../verification/t1495/component-baseline.json) · [数据库结果](../verification/t1495/sql-baseline.json) · [页面测量](../verification/t1495/layout.json)。专项失败是可重复核对的行为差异，独立运行，不纳入日常套件。25 项按场景计，同一场景可能有多个断言。
- 既有前端首批 1,903 / 1,905。复盘侧栏的[文字断言](../../frontend/src/features/review/analytics-review-page.test.tsx#L334)可重复失败，当前[折叠导航](../../frontend/src/components/shell/sidebar.tsx#L499)保留链接和可访问名称，不能据此说页面打不开。[恢复预览](../../frontend/src/features/script/script-version-restore.test.tsx#L119)首轮未及时消失，随后独立 5 轮全部通过。该现象与第 4 组稳定复现的版本号错误分开处理。
- 既有后端首批 591 / 592，抖音导入首例触及 15 秒预算，原预算单跑通过，未证实是生产超时。另两项需真实 PostgreSQL 的归档并发用例在独立临时实例通过。契约、Worker 和导航等聚焦批次见复现记录，不叠加重复用例。
- 工作区类型检查、诊断文件单独类型检查、超时策略、边界扫描和 `git diff --check` 均通过。边界仍有既有 5 项，前端 SDK 规则 4 项、跨模块仓储 1 项。macOS 未执行仅适用于 Windows 的真实命令入口用例。
- 快速对账未通过。既有 T-1434 前端收据的 `contract_sha` 与当前旅程契约不符，[T-1494 已记录](../features/t1494-everyinfra.md)。另有看板超过 30 KB 及 T-1420 行过长两项提示。没有改旧收据或补签发布验收。
- 安装版 CLI 初次返回 `CONNECTION_NOT_FOUND`，后续入口找不到应用内可执行文件。未改安装或登录状态，未使用真实账号、付费模型、剪贴板、真实文件导出或外部发布。开发页只保留已完成的测量，另一次编辑未取得完整的保存再读取记录。没有给 [T-1418 安装态性能](../features/t1418-creator-overview-read-performance.md)或 T-1419 签验，没有给出生产故障率或发布就绪结论。
