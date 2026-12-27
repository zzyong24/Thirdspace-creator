# T-1520 并行任务选择复验

在有 334 个模块、461 个步骤的相同工作树上申请四个就绪步骤，改前 458.53 秒，改后 3 次中位 0.745 秒。两版都按顺序返回 T-1312、T-1309 的验收和 T-1520、T-1521 的实现。这个变化只涉及开发时选任务，不能推导出 AI 首字或应用启动的加速比。

|本地观察|耗时 ms|同步读文件次数|同步列目录次数|
|---|---:|---:|---:|
|原版一次|458531.867|93967|1798668|
|先排序并限制遍历目录，一次|17595.402|19261|1813|
|再对已被否决的候选提前停止，第一次|761.590|217|98|
|第二次|744.835|217|98|
|第三次|745.256|217|98|

使用 Apple M2 Pro，Darwin 25.2.0 arm64，Node v25.9.0。计时从加载 [调用量探针](count.mjs) 到进程退出，统计 Node 同步文件操作调用次数。系统缓存、工作树内容和调度都影响时间。旧版只有一次，未控制冷热缓存，约 615 倍是该样本与改后三次中位的比值。目录调用数量解释了差距。

## 复验

在独立的完整工作树中取 `eec77ef47`。用 `git diff -U0 9192852e5 eec77ef47 -- <路径>` 对下列两份文件分别查看差异。在复验副本中反向还原各自最后三块只读路径去重改动，即可重建测量输入。记录的 SHA-256 可用 `shasum -a 256` 核对。

|路径|输入摘要|
|---|---|
|orchestrator/process/modules.config.json|`0ceeafa188801c007cb292438b14ed21d47391d36b64b4496f5707f7929ad029`|
|orchestrator/progress.json|`a52406264ae088085533979dc9089ece2bb9084140cef1daa4d89408d6c504a5`|

保留相同看板、文件和目录。仅切换 `orchestrator/process/` 下的 `progress.mjs`、`governance-guard.mjs`、`parallel-isolation.mjs`，旧版取 `9192852e5`，新版取 `eec77ef47`。每轮在副本根目录运行以下命令，探针路径可改为本文件同目录的绝对路径。

```sh
node --import ./docs/verification/t1520/count.mjs orchestrator/process/progress.mjs batch --json 4 | node -e 'let d=JSON.parse(require("fs").readFileSync(0,"utf8")); console.log(d.tasks.map(t=>t.task))'
node --test orchestrator/process/parallel-isolation.test.mjs orchestrator/process/governance-guard.test.mjs orchestrator/process/progress.test.mjs
```

改前复现了无关多绑定阻止派发、单任务遍历无关目录、已取够后仍检查其他候选三项失败。第一轮仍有对已拒绝候选重复检查的失败。改后 57 项通过。多绑定目标、越权、依赖和冲突仍会拒绝。只有取候选时可以因首次否决停止，完整审核、实际领取及合入继续检查所有问题。本次四轮派发与合入用真实隔离工作树验证。
