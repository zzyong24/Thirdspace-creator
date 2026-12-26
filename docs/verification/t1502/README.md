# CreatorOS 四组工作流的复测方法

[本轮交互图表](results.html) · [助手数据表](assistant.csv) · [其他工作流数据表](comparison.csv) · [回归与例外](regression.md) · [浏览器稳定性](../t1506/README.md) · [模型与点击](../t1507/README.md) · [三轮暂停](../t1508/README.md)

## 本轮实际范围

用户把重点转向浏览器自动化和模型响应，素材专项保留已跑完的两万条首屏与计数。不足整批的完整读取、不同机器上不同规模的页面试测不参与双端结论。以下完整矩阵仍可用于单独复测。`performance.html` 是空模板，实际交付的是 `results.html`。

四组其他流程在相同的基准 `03efbc8b3` 与候选 `cf16f8077` 上对照。Mac、Windows 均用 Git 归档和运行目录各算一次 SHA-256。依次取 `ai-worker/src`、`backend/src`、`contract/src`、`frontend/src` 的文件，排除文件名含 `.spec.`、`.test.` 的项，统一为 LF，按路径字节顺序拼接各项的相对路径、空格与内容摘要，以换行分隔。基准 2,123 个文件，摘要 `61f99fa5c734aa89a2598c40a6192c1508455b435042d3832547825bda3a8e8b`。候选 2,140 个文件，摘要 `18936c526b0f52afc9117e147413e3d1d89437978038c3fd34a25788a663c293`。前端点击和真模型另测，不能从业务模块的耗时推算。

复跑时在两台机器分别准备基准与对应的候选源码，使用同一锁文件。先按下文的模块命令加 `--from a20-first --until a20-first`，两侧前缀取 `mf`、`wf`。然后切换到四组工作流的候选。在 Mac 使用以下命令，Windows 将 `mn10` 改为 `wn10`。把两边的日志与原始样本按文件名放入同一结果目录，保留原始字节，逐个运行 `summarize-pairs.mjs`，最后指定空产出目录。

```sh
D=docs/verification/t1502
node "$D/benchmark-matrix.mjs" --base "$R/prod-a" --candidate "$R/prod-b" \
  --out "$R/results" --prefix mn10 --from author --until deliver \
  --baseline 03efbc8b396e5f9d75fbb2d772277c91f84095b7 \
  --revision cf16f8077a3030d3decaad057210aafd29e24f5a
for input in "$R/results"/{mf,wf}-a20-first.jsonl "$R/results"/{mn10,wn10}-{author,project,discover,deliver}.jsonl
do
  node "$D/summarize-pairs.mjs" --format module --in "$input" --out "${input%.jsonl}-stat.json"
done
mkdir "$R/verified"
node "$D/focused-report.mjs" "$R/results" "$R/verified"
```

汇总程序核对提交、平台、冷热分组、每组样本数、顺序、输入摘要、输出等价和进程结束标记。它只读本轮确定的五个批次，任一缺失就停止。完整矩阵入口仍需全部样本。复跑浏览器与模型前，先看各自说明，不能用未隔离的用户目录运行测试。

也可直接复算本轮图表。创作工作区内保留 `research/creatoros-1502-20261226/inputs.tar.gz`，含 30 份工作流计数、计时和执行回执，压缩后 790,542 字节，SHA-256 为 `e8804671680d5490b9bbd17036b56f89446c985731eaf18d723f29e24e282fda`。逐文件摘要见 [sources.json](sources.json) 的 `inputs`，助手及浏览器样本在本仓库。先核对压缩包，再解到独立空目录。以下步骤不会启动模型或浏览器。

```sh
mkdir "$R/inputs" "$R/recomputed"
tar -xzf "$R/inputs.tar.gz" -C "$R/inputs"
node docs/verification/t1502/focused-report.mjs "$R/inputs" "$R/recomputed"
for file in sources.json results.html assistant.csv comparison.csv
do
  cmp "docs/verification/t1502/$file" "$R/recomputed/$file" || exit 1
done
```

覆盖 T-1502 至 T-1505。前期实测和目标见 [T-1501](../../research/t1501-interaction-performance.md)。所有命令从仓根执行。下面的变量只指向专用实验目录。准备两个已安装同一锁文件依赖的源码副本，分别放在 `$R/prod-a` 和 `$R/prod-b`，禁止使用客户的运行目录、账号、素材或远程模型。每次换版本都要使用新的结果文件名。

## 比什么

| 数据来源 | 起止范围 | 没有计入 |
| --- | --- | --- |
| `paired.mjs` | 一次实际业务调用或指定计算。保留校验、查询、映射、排序等调用内工作 | 造数、强制 GC、结果摘要、跨进程调用、渲染 |
| `real-gallery.mjs` | 项目页点击素材中心，或素材页按回车提交搜索，从真实事件时间戳到目标卡选中、可命中、数量和详情正确后的下一帧 | 起始页加载、录入搜索词、用户思考时间、文件预览和下载 |
| `menu-latency.mjs` | 11 个菜单各自从真实点击到目标路由、正文地标和可见内容成立，排除骨架和错误页 | 后续可选面板、下载、导出 |
| `app-usage.mjs` | 同一个隔离服务进程内部 HTTP 请求到响应结束、进程生命周期、十秒定期样本 | 浏览器时间、中继链路、未参与实验的桌面壳 |
| `sample-macos.py`、`sample-windows.ps1` | 约一秒一次读取独立服务及其仍存活子进程的累计计数和工作集 | 两次采样之间即退出的进程和瞬时尖峰 |
| `delivery-components.mjs` | 在组件中触发真实逻辑，核对合成返回下的端口调用数、页面状态和确认行为 | 真实网络时间、模型和平台执行、页面渲染帧率 |

页面另作一次独立输入验证。打开后点击第二张卡并核对选中项和详情标题，搜索后按 Home 核对输入框光标。每轮保留失败和耗时，不用加载文字、HTTP 首字节或后台任务已排入队列替代操作完成。菜单、卡片和页面服务耗时来自不同计时器，不相加、不按百分位相减。

## 固定版本与数据

- 原基准 `03efbc8b396e5f9d75fbb2d772277c91f84095b7`。模块使用 `eb8fc62a1e99a61c2794cf5f9e9155ce3db6d121`。页面使用 `4d790b3138a008db48c8da70651f388e1d1cb63b`，在模块版本上只修改了素材页、搜索栏及对应的界面用例。主实验源码和实测版本按结果文件中的 `revision` 核对。独立构建目录须核对从基准至候选的所有源码变更和删除项，不能只信命令行的版本号。节点运行时使用 Node 25.9.0。基准和候选在同一台机器交替运行，使用相同的依赖、并发和数据。独立热身不纳入统计。
- 原基准能写入两万条文件，但在重启重建搜索索引时失败。将该次失败单列。两万条的**页面**对照使用 `8b47d6f7dac3200ae6d277ed89210b646f222527`，只对原基准应用了事务内千条分批写索引的修复。可在原基准副本仅替换 `backend/src/modules/search/search.seed.ts` 为 `aa007fecf` 中的同一文件，Git 对象应为 `953143ce07038c18c3c6cf47caabbd8f1f613767`。这个构建放入 `$R/prod-a1`。26 条页面和所有模块都用原基准。
- 模块场景使用 PGlite 和固定输入。素材主场景使用同时间戳，并含跨组共享、撤销、异主和回收项。页面场景从公共上传端口逐条创建有实际文件的合成文档，经过校验和停机后复制给两侧。两平台时间戳、随机 ID、文件树摘要可不同，同一平台每对必须相同。两万条只测素材，26 条另有章稿、项目、知识库、发布等样本。
- `CREATOROS_DESKTOP=1` 生产构建使用实际 standalone 服务和独立的测试握手。服务分别确认缺少握手返回 403、握手正常返回 204。禁用对外服务、调度器及常驻后台驱动，使用独立存储。空闲测试只反映这种运行方式。桌面壳、安装器、更新下载和真实账号同步不包含在内。

## 业务模块

模块实验先将 `$R/prod-b` 固定在 `MODULE`。下面以 Mac 为例。Windows 的模块前缀改成 `wf`。

```sh
D=docs/verification/t1502
A=03efbc8b396e5f9d75fbb2d772277c91f84095b7
MODULE=eb8fc62a1e99a61c2794cf5f9e9155ce3db6d121
B=4d790b3138a008db48c8da70651f388e1d1cb63b
mkdir -p "$R/results"
node "$D/benchmark-matrix.mjs" --base "$R/prod-a" --candidate "$R/prod-b" \
  --out "$R/results" --prefix mf --baseline "$A" --revision "$MODULE"
node "$D/summarize-pairs.mjs" --format module \
  --in "$R/results/mf-a20-first.jsonl" --out "$R/results/mf-a20-first-stat.json"
node "$D/delivery-components.mjs" "$R/prod-a" base 100 > "$R/results/component-a.ndjson"
node "$D/delivery-components.mjs" "$R/prod-b" candidate 100 > "$R/results/component-b.ndjson"
```

可用 `--print` 核对每项完整命令，`--from` 和 `--until` 选定两端都包含的子段。每项的 `*.log` 保留启动和断言结果，项目项另存旧链接访问、同名匹配等行为。只有完整批次、每对输出摘要相同且未出错，才能进入统计。

每项热测 100 对，3 次独立进程启动，分配 34、33、33 对。各次启动先热身 2 对。另有 20 对新进程首轮。多场景共进程时，只有首个场景是该进程的首次调用。两万和五千条的首屏、全量各自启动。每个版本的每次测量前在独立进程内执行相同 GC，计时窗口内发生的 GC 保留。版本取号是独立 SQL，对比完整保存时另测真实写入。ZIP 的 CRC、内存打包和实际文件验证分别报告。

## 页面与服务

模块全部结束后才把 `$R/prod-b` 更新至 `B`，重建应用。每端重建前都检查相对原基准的 181 个产品路径，含移除的旧文件。所有结果与测试日志均在独立的实验目录下保留。

```sh
mkdir -p "$R/lab" "$R/results"
for v in prod-a prod-a1 prod-b
do
  (cd "$R/$v" && CI=1 CREATOROS_DESKTOP=1 NEXT_TELEMETRY_DISABLED=1 pnpm -C frontend build) || exit 1
done
node "$D/app-service.mjs" "$R/prod-a" "$R/lab/test-msc" start 0
```

在第二个终端等待上一步输出 READY，再在同样的环境中执行下列操作。停止后需等到 CLOSED。每轮都使用新目录。26 条样本将 `test-msc` 换成 `test-ma`，参数用 `26 all`。Windows 对应 `test-wsc`、`test-wa`，把样本放在与脚本参数相同的实验根目录。

```sh
node "$D/seed-workflow.mjs" "$R/lab/test-msc" start 20000 gallery
touch "$R/lab/test-msc/start.stop"
# 等服务退出后复制。保留 SOURCE 的 hash 作为下面的 SNAP。
node "$D/copy-gallery.mjs" "$R/lab/test-msc" start test-msa7 test-msb7
```

示例为 Mac 两万条。将 `SPACE`、`SPACE_ID` 设为已有 Ego Lite 专用空间的名称和编号。按本机规则先执行 `ego-browser skill`。仅复用该任务空间内的唯一验收页 p1。生产服务按 AB 或 BA 顺序启动并等待就绪，页面操作完成后才关闭。依次在三个终端启动采样、服务和操作。记录进程结束状态。

```sh
python3 "$D/sample-macos.py" "$R/lab" test-msa7 test-msb7 mg 0 23
node "$D/app-pair.mjs" "$R" "$R/lab" test-msa7 test-msb7 mg 0 23 "$SNAP" \
  8b47d6f7dac3200ae6d277ed89210b646f222527 "$B" 0 0
node "$D/ego-batch.mjs" --root "$R" --platform darwin --size 20000 --label mg --prefix mg-page \
  --space "$SPACE" --space-id "$SPACE_ID" --snapshot "$SNAP" --first 0 --count 23 \
  --control 8b47d6f7dac3200ae6d277ed89210b646f222527 --candidate "$B"
```

浏览器视口为 1440 × 900。每侧点击顺序固定为项目页进入素材、选择下一张、搜索字面标签 `孤峰_10%`、验证光标。26 条加 `--menu` 并改为原基准、对应数据摘要及独立前缀。每对再走各侧 11 个菜单。两个版本的先后顺序逐对交替。冷测表示重启服务后的首次该操作，搜索跟在打开之后，浏览器和操作系统的缓存不清空。两万条在第 21 次启动后两侧都静置 625 秒，验证连续 600 秒无测试请求的公共窗口。两边首末采样的重叠须满 600 秒，每边至少 61 次采样，相邻间隔须小于 20 秒，中间漏采会单独标记。

Windows 使用同一套 Node 脚本，树采样用 `sample-windows.ps1`。先完成性能计数器的首次读取，等 `TREE_READY` 和第一个 `.tree.jsonl` 都已出现再运行服务，避免启动期间漏采。Mac 的 Ego Lite 经隔离中继访问对应 Windows 实例，保持同一空间、视口和测量脚本。Windows 上每次启动后，将 `pair-<轮次>.ready.json` 按字节核对为本地结果目录的 `w-pair-<轮次>.ready.json`，同步对应种子清单，使用 `--platform win32 --first <启动编号> --count 1 --a <A端口> --b <B端口>`。确认批次成功且本地写出 done 后才向对应实例传递完成标记。中继只转发到本次隔离实例，连接配置不随报告交付。**服务端在 Windows 实机运行，浏览器渲染在 Mac 上。** 两台机器的绝对页面时间不能直接评判原生系统快慢。

### 单独检查渲染器内存

在计时实验结束后另开一对进程，使用同样的快照和构建。服务与页面驱动的启动序号从 0 开始、启动次数为 1。给 `ego-batch.mjs` 单独指定 `--label mheap --prefix mheap --first 0 --count 1 --memory-pairs 20`，不要加菜单参数。每次完成交互验证后再在专用页面收集垃圾，记录前后堆、节点和监听器。另有 2 对预热。相同的测试可将前缀及标签换为 `wheap`。两侧共享同一浏览器，这些数据用于检查保留对象，不计入耗时和原生进程树。

```sh
node "$D/renderer-memory.mjs" "$R/results/mheap-memory.jsonl" "$R/results/mheap-memory.json" 20
```

## 汇总与复核

```sh
node "$D/summarize-pairs.mjs" --format gallery --platform darwin --expected-pairs 20 --require-search \
  --in "$R/results/mg-page-cold.jsonl" --out "$R/results/mg-page-cold-stat.json"
node "$D/summarize-pairs.mjs" --format gallery --platform darwin --expected-pairs 100 \
  --require-search --warm-per-launch 2 --in "$R/results/mg-page-hot.jsonl" --out "$R/results/mg-page-hot-stat.json"
node "$D/service-stats.mjs" --root "$R/lab" --label mg --a test-msa7 --b test-msb7 --count 23 \
  --gallery "$R/results/mg-page-cold.jsonl" --gallery "$R/results/mg-page-hot.jsonl" --out "$R/results/mg-page-service.json"
node "$D/tree-stats.mjs" --root "$R/lab" --label mg --a test-msa7 --b test-msb7 --count 23 \
  --out "$R/results/mg-page-tree.json"
node "$D/native-navigation.mjs" --root "$R/lab" --prefix "$R/results/mg-page" \
  --out "$R/results/mg-page-native.json"
```

菜单使用 `--format menu` 和对应的 `*-menu.jsonl`，去掉 `--require-search`。含菜单的服务记录多一次素材路由，不按两次点击强行归因。去掉两项 `--gallery`，该项服务报告应为 `partial`，仍核对进程与每条实际请求。随后用 `native-navigation.mjs` 对齐。对照每一轮 A、B 起始 HTML 在同一台服务机的先后，必须与浏览器实际访问顺序相符。每组含预热核对 126 对，若中继接反则无法出表。项目页先有用于准备的 HTML 请求，部分轮次还会在打开素材前刷新一次列表。只在起始页、素材、选题、项目、资料库、素材的请求顺序严格一致，且刷新也成对成功时，才能将开页刷新和选题后的项目点击分开。整轮传输额外统计服务收到过本地请求的所有 HTTP 连接，包括握手探针、请求与响应头、预取、主体和关闭时仍在途的数据。首次拒绝无握手的 403、`/favicon.ico` 返回的 404 各自单计，另列其他 4xx、5xx 和未完成请求。浏览器窗口内的请求数和服务整轮请求数分开读，不能相加。整轮热测合计包括 6 对预热和 100 对实测，不包含客户端到中继的额外协议开销。服务自身 RSS、堆和 CPU、独立树采样、浏览器活动分别列示。Windows 进程 I/O 字节可能含非磁盘 I/O。Mac 磁盘计数为内核记录的实际磁盘活动，零值不能证明没访问文件。初次 Mac 测量 `mf` 记录了原机计时刻度，独立复算时仅这组需加 `--legacy-mac-timebase 125/3`。其余采样器自动读取并校验时基。

统计采用最近秩分位数，分别计算两侧 P50、P95 后取旧值除以新值。热测在同一启动内对整对样本有放回重抽，冷测对独立启动配对重抽，重复一万次。区间只反映本次条件下的波动。分母为零不报告无限倍。两个平台同一任务的两处分位数和区间下限都达到 100 才算该任务有百倍证据。单条 SQL、减少行数和字节数不代表整条工作流。峰值、失败、慢样本、异常重跑及不可测项另列。

### 生成双端结果

完整模块实验的两个前缀为 `mf`、`wf`，页面实验使用 `mg-page`、`wf-page`（两万条）和 `mn-page`、`wn-page`（26 条）。每个模块和页面数据文件都用上述统计脚本生成 `-stat.json`。保留模块运行日志。每批的服务、采样和路由统计使用同一批原始记录。先对两侧分别检查原始文件摘要，再在同一个结果目录汇总。

```sh
mkdir "$R/report"
node "$D/measurement-report.mjs" --root "$R/results" --revision "$B" --module-revision "$MODULE" \
  --template "$D/performance.html" --out "$R/report"
node --test "$D"/*.test.mjs
```

结果页离线读取内嵌测量值，CSV 提供单位、两种先后次序、样本数、区间和未展示的指标。`extra.assetRows` 与 `extra.fileRows` 统计相关 SQL 返回给驱动的行数，同次连接查询可同时出现于两列。两列不相加，也不推断底层扫描行数。`fsRead`、`fsWrite` 为内核计数变化。页面 `heapEnd` 以字节记录，模块 `heapEndKiB` 以 KiB 记录。清单保留输入与 CSV 的 SHA-256、构建身份和资源覆盖范围。新输出目录必须为空。原始请求、失败样例与诊断批次按独立文件名保留，试跑和修复前的批次不拼接进主实验。

`measurement-sources.json` 的每个模块在 `peaks` 记录 23 对启动。`beforeKiB` 是首次测试或预热前已达到的进程历史峰值，包含造数与装载。`finalKiB` 是最后一次测量结束时的历史峰值。未突破旧峰值时两者相等，无法据此判断某个操作瞬时分配了多少内存。`spread-check.mjs` 从原始记录复算同版本、同先后次序下相邻两次的绝对差。只在各自的热启动内比较，冷测在连续的独立启动之间比较。

```sh
node "$D/spread-check.mjs" "$R/results" mf-a20-first wf-a20-first mg-page-hot wf-page-hot
```
