# 开发入口与失效实现核对

基线为 `14e0bf8f7`。代码清理在 `f6ecb1884`，架构文档引用修正在 `4cd11d666`。可从 Git 逐文件取回原文。

|核对项|调整前|调整后|
|---|---:|---:|
|指定入口中的本地 Markdown 文档链接|57 个中 6 个失效|88 个中 0 个失效|
|功能源码目录中的旧开发计划|6 份，635 行|0 份，原文在[历史索引](../../archive/README.md)|
|无调用的两个前端模块和三处文件的私有代码|100 行|0 行|
|创作上下文、转写、模型设置的定向回归|88 + 44 通过|88 + 44 通过|
|任务看板大小|40,888 B|29,407 B，写回新回执前|
|任务行|453|427 条在原看板，26 条完成记录原行已归档|

## 如何核对

1. 检索导入路径、符号、动态引用和构建入口。基线中 `TopicTaskControls`、`translateClientError`、`ACCOUNT_REQUIRED_MESSAGE` 只在其定义模块内出现。前端包未公开导出这两个模块。保留业务层仍在使用的错误处理。删除 `formatThesisNodes` 与其私有标签表、转写中无使用的失败标签表及多模态设置中未使用的常量。其他文件内同名的有效实现保留。
2. 在仓库根目录核对 `docs/INDEX.md`、`docs/RELEASING.md`、`docs/PROTECTION.md`、`docs/engineering/agent-rules.md`、`docs/development/README.md`、`docs/product-walkthrough-report.md`、`PROJECT_CONTEXT.md`、`orchestrator/SYSTEM_ARCHITECTURE.md` 和 `docs/archive/README.md`。检查 Markdown 行内链接的相对文件是否存在，不包含远程链接、锚点正确性或整库扫描。归档的 11 份资料保留原版本说明，修正搬迁所影响的相对链接。系统架构第 4 节由七份历史评审绑定，复原原文后在文档索引中标注其统计时间。
3. 通过 `backlog-compact.mjs --all --index --keep 5 --retain T-1529,T-1519,T-1517` 归档当时已完成的 26 行并外置 29 行详情。合并重复的空表头，未改任何任务状态。使用 `readBacklogTaskMetadata` 逐项比对保留行的 ID、顺序、标题、说明、审核、验收、状态、文档及解析结果。原归档前缀摘要一致，新归档含全部 26 条原行。比对记录见[看板核对](index-check.json)。
4. `node orchestrator/process/backlog-health.mjs` 校验通过。看板已小于 30 KiB 硬限制，仍有超过 15 KiB 建议值的提示。保留原有待办、暂停记录和回执。

以下命令在清理前后均通过。版本号、发布与更新说明的调整只涉及指引，没有触发新的发布。

```sh
pnpm --dir backend exec vitest run src/modules/ai-runtime/creative-context.test.ts src/modules/ai-runtime/transcribe-runner.test.ts src/modules/ai-runtime/transcribe-business-execution.service.test.ts --maxWorkers=1 --retry=0 --no-cache
pnpm --dir frontend exec vitest run src/features/settings/settings-page.test.tsx src/features/settings/channel-model-configuration.test.tsx --maxWorkers=1 --retry=0 --no-cache
```
