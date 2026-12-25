# T-1497 验证与复测

[结果与边界](../../research/t1497-results.md) · [首段等待分布](first-paragraph.html) · [原始数值](measurements.json) · [最终构建复测](final-check.json) · [用例首次失败摘录](red.txt) · [回归](regression.txt) · [正式页面验收](frontend-report.md) · [最终浏览器复测](browser-check.json)

## 只核算结果

在项目根目录运行 `node docs/verification/t1497/summarize.mjs`。测量所用产品为 `85085383b`，核算与补充测试脚本为 `9541675c8`。构建版 Worker 摘要和锁文件摘要在 `measurements.json` 的 `manifest`。脚本只读数字和状态。数组依次为 P50、P95，偶数中位数取中间两数的均值，P95 取升序中第 ⌈0.95 × n⌉ 个。主时间单位为毫秒，字段带 MiB、bytes、count 或比例时另计。百分比用未四舍五入的统计量计算。样本量不足 20 时 P95 等于最大值，详见原始序列。

输出的 `paired` 单列首段加速比和单侧 95% 下界。每轮按启动顺序将两版的相同组号配对，以进程为单位有放回抽样 10,000 次，固定种子 1497。每次合并选中组的热发送，按旧版分位数除以新版分位数计算，取比值的第 5 百分位。正式页只有 10 对进程，轻量组只有 4 对。区间只能描述本机的组间波动，不能推断其他设备或供应商。

核对报告开头两组完整页面的合计数，可执行以下只读命令。每次启动的第一条单独计，不算作热发送。

```sh
python3 - <<'PY'
import json
from pathlib import Path
data = json.loads(Path("docs/verification/t1497/measurements.json").read_bytes())
for version in ("before", "after"):
    runs = data[version]["positioning"] + data[version]["formal"]
    assert all(len(r["timings"]) == r["verified"] == r["requests"] == 11 for r in runs)
    rows = [s for r in runs for s in r["timings"][1:]]
    assert len(rows) == 200 and all(s["posts"] == 1 and s["trusted"] for s in rows)
    print(version, "两秒内", sum(s["first"] <= 2000 for s in rows),
          "总等待秒", round(sum(s["first"] for s in rows) / 1000, 2),
          "总字节", sum(s["bytes"] for s in rows))
PY
```

## 如何读实验

| 数据组 | 起止与断言 | 可比较的范围 |
| --- | --- | --- |
| formal | 在真实账号组设置页保存 Codex 并刷新确认，内容雷达打开放大助手。捕获受信任的发送点击，等同一轮完整算术答案段落有尺寸、在滚动区内且命中指针。每次新对话发送一条带序号的问题，刷新核对同组、唯一提问和唯一答复。每轮只允许一个聊天 POST 与一次上游请求。 | Next 开发服务器和原始应用页面、落盘 PGlite、实际装配工具和实际 Worker。上游为固定回包。每版十次进程首发单列，每个进程再做 10 次热发送，共 100 次热发送。 |
| frames | 在普通助手实验上额外观察点击至有效段落的帧间隔。clickFrameMs 是点击至下一次回调，maxIntervalMs 不含它，统计相邻回调的最大间隔。检查是否有 ≥50 毫秒的间隔和浏览器长任务，另计样式、布局和脚本。 | 独立 10 个启动各 11 次，逐次执行和刷新回读。记录回调会增加测量自身的工作量，单列，不计入主实验。后台回调间隔不能换算实际显示帧率。 |
| reload、stop、reloadStop | 本机上游已收到请求、尚未返回正文时，真实刷新页面或主动点停止。恢复后再刷新一次，检查会话、消息数和上游请求总数。 | 刷新和取消各一对。新版另测重新连接后取消，要求原连接关闭，不能冒充已取消。终止请求若已在上游执行，不能由浏览器推定未计费。 |
| positioning | 用相同 Codex 配置，从截图中的“完全从零开始”按钮取得预填，点击真实发送。首段必须提出关于工作经历和求助案例的完整问题。每轮核对会话身份唯一，刷新回读原组原会话。额外采集脚本、样式、布局时间和长任务。 | 每版 10 个进程各首发一次再发 10 次。DevTools 分项可能重叠，不能与主线程总量相加。 |
| authorization | 在定位对话中令上游明确拒绝这次模型请求，分别返回 HTTP 401、403。 | 核对总请求数、初始和刷新后提示、引擎设置与原任务链接、未出现假回复和自动重试。 |
| fault | 走与 formal 相同的正式页面和 Codex，在模型请求中确认冻结的 skill_read 定义。逐次返回数字类型的 skillId。旧版在第 5 次请求由实验服务强行结束，新版在第 3 次错误后给模型一次收尾机会，若再要求执行工具会打断原回合。停止和刷新后分别观察 4 秒。 | 每版一个完整页面故障案例。检查每次请求携带的真实回执数和类型，单击只发一次，刷新不重发，未确认任务保留核对入口。 |
| pi、codex | 在真实助手组件点击发送，经本地 HTTP、持久任务、Worker 和事件流返回同一段答案。断言请求数、账本、消息数和完成状态。 | 独立组件和轻量上游，省略正式账号配置、全量工具装配及 Next 开发流程。每组四个进程块，每块只把后 25 次并入热样本。 |
| service | 从服务端提交到首段可读与完成，核对一次请求、一个账本条目、两条消息。CPU 与 RSS 采自宿主 Node 进程，用量不含浏览器、Worker 和 Codex 子进程。 | 单引擎每版首发一次、热样本 30 次。 |
| queue | 两个执行槽空闲后错开入队。单独量从提交后通知到首个租约已领取的耗时。故意不启动模型。 | 13 次，各版偏移顺序相同。 |
| feed | 模拟 24 个带工具清单的聊天任务。读取 1、6、24 个执行状态，核对归属和顺序。 | 每档 40 次。只计后端任务状态投影，不含前端、网络与业务任务第一页查询。 |
| stream、lease | 在真实 PGlite 事务读取空事件页，另测租约准入与结算。完整回调断言全部工具仍在。 | 事件页每档 102 次。租约每档每模式 40 次，预检与回调交替。 |
| schema | 同一个合成结构执行 Zod、覆盖 Schema 编译及规范化，另测残缺括号。故障端点持续返回异常对象或空稿，观察 Worker 请求、账本端口回执和保存数。 | 端口为计数夹具，每种一轮预热加五轮，每轮在第 11 次预留前主动终止。旧版的 10 只表示到达实验保护线。 |
| strict | 锁定版本的 Codex 进程连接本机 Responses 服务。先验证自定义端点自动保留文本格式，再由测试显式传入一个闭合协议，核对请求体和是否重复拼入提示。 | 合成协议验证与模板静态盘点，未证明线上模型成功率。 |
| steady | 两版各两次启动，按旧、新、新、旧的顺序。使用同一个 Codex 本地服务脚本。每次先预热并让 Node 回收，随后每隔 3.4 秒发起一次，共 30 次。每次间隔结束前 50 毫秒记录宿主内存，最后再回收。 | 报告宿主进程的 CPU、堆、RSS 与进程存活期峰值。PGlite 在进程内，数字不含子进程、浏览器和 GPU。运行中不强制回收。时间偏移列在这个模式为实际提交起点。 |
| soak | 等间隔的长测。两个引擎各版各一个独立进程，1 次预热后每隔 4 秒发一次，共 180 次。每次重放相同提交，核对原任务、模型请求数、回执与完整答案。 | Python 3 的 `wait4` 记录进程退出时系统为宿主及其已回收子进程累计的 CPU，计入启动、预热、清理，用 181 次成功回复作分母。另约每 0.37 秒按父子关系统计宿主进程树的 RSS 和进程数。只记录总数，不存进程标识。共享页可能重复，短时峰值可能落在采样间隔内。不含浏览器和采样器本身。 |
| richwork | 另测 5 次超宽屏重排版对话的完整操作。每次打开 500 条，按 32 个键、中文组合输入、上下滚动、追加、重载和两次调宽。 | 各项开销分列。该组关心打开后实际使用的总量，不能代替单测打开成本。 |
| rich | 超宽屏的每条助理回复都含表格、自动链接和删除线。逐次核对三种标签数、最新正文和距底端位置，另报全量主线程时间。 | 与 ui 相同的 5 组，每组预热和计时合计 21 次打开，覆盖三种消息数。固定输入，未请求外部链接。 |
| ui、wheel、access | 从替换历史开始到全部消息行存在且输入框可命中、最新消息已排版、所有富文本完成以及随后帧。独立测量可信键盘输入、中文组合、上翻、增量、拖动、滚轮、顺序读屏、完整选区和查找。 | Ego Lite 真实渲染 React 组件。每档在两个视口各测 30 次。长任务为浏览器报告的 ≥50 ms 任务。滚轮每个视口测 6 组，每组 72 次。后台帧间距不等于显示器刷新率。 |
| ready | 从父进程启动到锁定构建的 Worker 发出 ready。交错 24 对；另做 8 对带探针的就绪 CPU、进程 RSS 和加载模块计数。 | 单独计启动，延迟加载后的首次实际使用另由首发和功能用例覆盖。 |

所有点击总耗时取同一页面的 `performance.now()`。first 要求完整有效段落，排除动画、进度、工具卡与用户回声。frame 或 raf 为随后的动画帧回调。两者都无法证明客户物理显示器已经扫描显示。上游读取完请求时立即提供正文，约 550 ms 后发出结束事件。formal 的 toUpstream、upstreamMs 和 afterUpstream 用同一台 Mac 的毫秒挂钟辅助定位，只作分段近似。codex 在结算后显示正文。不同人群与不同阶段的中位数不能相加。

ui 中的 TaskDuration 记录从一次页面开始重复打开前到该组全部排版完毕间的浏览器主线程工作时间。每个视口 5 组，每组 3 次预热、18 次计时，工作时间包括预热、卸载、校验和浏览器自身开销。workMs 另测每个视口和每档消息量的一次连续操作，覆盖切换历史、输入 32 键与中文、上翻、尾部增量、两次拖动及恢复。它是资源观察值，不能当作延迟分位数。retained 为每组后主动回收时的 JS 堆快照，不能代替整个桌面应用内存。

assemblyDiagnostic 是实施期间独立的分项实验。只在临时拷贝上给 `getChatTools` 中调用 `deps.resolveTools` 和读取其结果的位置记毫秒，在数据库事务入口计数。按同一挂钟统计闭开区间内启动的事务，可能包含后台工作。对比两版各四次正式页面发送的首轮和后三轮。此记录不计入最终正式页面样本。诊断探针已从运行目录移除。

### 准备阶段异常与候选方案

[补充模型授权提示前的构建记录](d68ea1ce7.json)保留了 d68ea1ce7 的 220 次完整页面发送、资源与服务测试、定位通路试跑和注入 401 时的失败样例。旧版在该轮里有两次在发送前访问开发站点的账号页返回 404，另有一次在模拟 401 的准备阶段返回 404。三个失败均发生在创建组之前。此后连续三个只读探测正常。最终两版的完整页面脚本只允许首次 GET 账号页明确为 404 时再读取一次，保留每次状态码。不会重试创建、提交、模型请求或刷新回读。两次 GET 都失败的启动单独保留在 `setupFailures`，之后重启开发站点，同组从头复测。`setup.initial404` 只统计最终进入正式测量的启动中第一次 GET 失败的次数。`setupDiagnostics` 保留一次失败的开发站点路由跟踪与 4 次仅 GET 的启动探测，不保留原始服务日志。

[探索期链路记录](preliminary.json)单独保留了完整页面前两组对照、两种引擎的早期轻量测量和补齐刷新订阅前后的失败与成功样本。previousFormal 的 20 对热发送中位数为 3,818 → 1,626 毫秒，页面主线程 P95 为 92.94 → 106.60 毫秒。该批次用于决定加测，不参与最终统计。beforeReattach 展示了上游正常完成后仍要再次刷新才能看到结果的现象。

[候选方案的原始样本](ui-experiments.json)保留独立实验，均不混入验收样本。early、beforeMarkdown 分别是两轮调优时的完整测量，各 30 次 500 条打开。浏览器后台状态变化时，同一基线中位数分别为 55.8 和 302.7 毫秒。没有足够数据归因，故每组都用相邻测得的旧版对照。

trial 是每项 24 次 500 条打开的隔离比较。old4、old5 使用旧消息组件。unchanged4 是分组排版但所有回复都启用 GFM 的中间版。nogfm、ng5 对不含必要触发符的文本省去 GFM 扩展，带数字的是每次处理的消息数。compact 合并延后排版组件和 Markdown 组件。cssgfm 把重复的样式组件改成原生标签。csscompact 同时用这两项。采用的实现将原生标签样式限定在助手正文，测试额外核对字号、字重、字体、颜色、行高和边距。普通历史与逐条带 GFM 的历史分别报告。以上候选数据只用于选择实现。

beforeFlat 与 beforeHistoryStop 分别记录合并正文容器前、补齐列表外停止提示前的整组实测，含两种宽度与表格负载。richTrial 各有 18 次超宽屏 500 条打开。Old9 和 Old9b 是相邻的两次基线，Base9 为分批排版，Flat9 合并正文容器，Cells9 简化表格单元格。64 将每批消息数减半，Once 一次性补齐排版，Last 和 LastFlat 等到最后一批才一起解除屏外布局跳过。最终保留完整 Markdown 和 128 条一批的可中断更新。各组页面状态和启动开销有差异，不能跨组挑最快值相除。

任务列表只有最近 24 条。整页刷新时只在末条用户消息含原任务标识且列表缺项时再查这一个任务。仅对身份完整的可观察回合重新订阅。被挤出的已停止回合恢复原因，后续收到更新或出现回复就停止显示。服务端仍校验原会话、消息、执行编号和当前权限。

## 重新采样主实验

使用两个隔离目录，旧版从 `507a8df57` 取得，新版取原始测量提交 `85085383b`。相同的 pnpm 锁文件、各自的工作区包解析、Codex 0.159.3 和本机已有依赖。将同一份本目录测试脚本拷入两个目录对应位置。分别在根目录运行 `node ai-worker/scripts/build.mjs`，检查各自的 `ai-worker/dist/execution-worker.cjs`。避免并行构建覆盖计时中的产物。

浏览器通过 `ego-browser skill` 和同一个任务空间的 p1 页工作。只连接临时本地服务。没有付款、用户授权变更、向外发消息或线上模型调用。按本机规则接入 Ego Lite，核对「CreatorOS 1497 优化验收」仍是本任务的工作空间，再从项目根目录执行下列 zsh 示例。如果该空间中途消失，先停止浏览器步骤并确认重建权限。OLD、NEW 和 RUN 分别指向旧目录、新目录和空的实验日志目录。复测前先核实旧目录没有指向新版代码的包链接。

```zsh
set -eu
v=docs/verification/t1497
ego-browser skill >/dev/null
for root in "$OLD" "$NEW"; do
  (cd "$root" && node ai-worker/scripts/build.mjs)
done
# 独立故障测试
(cd "$OLD/frontend" && node --import tsx "../$v/verify-model-flow.mjs" --reuse --schema-fault --baseline) >"$RUN/fault-before.log"
(cd "$NEW/frontend" && node --import tsx "../$v/verify-model-flow.mjs" --reuse --schema-fault) >"$RUN/fault-after.log"
# 每一版在独立服务中逐项完成。正式页按新版、旧版、旧版、新版运行。
for group in next frames; do
options=()
if [[ "$group" == frames ]]; then options=(--probe-frames); fi
for label in after-0 before-0 before-1 after-1 after-2 before-2 before-3 after-3 after-4 before-4 before-5 after-5 after-6 before-6 before-7 after-7 after-8 before-8 before-9 after-9; do
  root="$NEW"
  if [[ "$label" == before-* ]]; then root="$OLD"; fi
  (cd "$root/frontend" && node --import tsx "../$v/verify-model-flow.mjs" --turns=11 --reuse $options) >"$RUN/$group-$label.log"
done
done
for label in before-0 after-0 after-1 before-1 before-2 after-2 after-3 before-3 before-4 after-4 after-5 before-5 before-6 after-6 after-7 before-7 before-8 after-8 after-9 before-9; do
  root="$NEW"
  if [[ "$label" == before-* ]]; then root="$OLD"; fi
  (cd "$root/frontend" && node --import tsx "../$v/verify-model-flow.mjs" --turns=11 --positioning --reuse) >"$RUN/position-$label.log"
done
for label in after-401 before-401 before-403 after-403; do
  root="$NEW"
  options=()
  if [[ "$label" == before-* ]]; then root="$OLD"; options=(--baseline); fi
  (cd "$root/frontend" && node --import tsx "../$v/verify-model-flow.mjs" --reuse "--auth-fault=${label#*-}" $options) >"$RUN/auth-$label.log"
done
for label in reload-after reload-before stop-before stop-after; do
  root="$NEW"
  if [[ "$label" == *-before ]]; then root="$OLD"; fi
  options=()
  if [[ "$label" == reload-before ]]; then options=(--baseline); fi
  (cd "$root/frontend" && node --import tsx "../$v/verify-model-flow.mjs" --reuse "--${label%-*}" $options) >"$RUN/$label.log"
done
(cd "$NEW/frontend" && node --import tsx "../$v/verify-model-flow.mjs" --reuse --reload-stop) >"$RUN/reload-stop-after.log"
for mode in history wheel access rich richwork; do
  name="$mode"
  if [[ "$mode" == history ]]; then name=ui; order=(before after); else order=(after before); fi
  for version in $order; do
    root="$NEW"
    if [[ "$version" == before ]]; then root="$OLD"; fi
    (cd "$root" && node "$v/measure-browser.mjs" "$mode") >"$RUN/$name-$version.log"
  done
done
for block in 0 1 2 3; do
  engines=(pi codex)
  if (( block % 2 )); then engines=(codex pi); fi
  for engine in $engines; do
    order=(before after)
    if [[ "$engine" == "$engines[2]" ]]; then order=(after before); fi
    for version in $order; do
      root="$NEW"
      if [[ "$version" == before ]]; then root="$OLD"; fi
      (cd "$root" && node "$v/measure-browser.mjs" "$engine" $((block*25)) 25) >"$RUN/paired-$engine-$version-$block.log"
    done
  done
done
runCreatorProbe() {
  (cd "$1" && TSX_DISABLE_CACHE=1 pnpm --dir frontend exec tsx --tsconfig tsconfig.json "../$v/$2.mts" "${@:3}")
}
for check in stream lease feed queue chat chat-codex schema; do
  order=(before after)
  if [[ "$check" == lease || "$check" == chat || "$check" == schema ]]; then order=(after before); fi
  for version in $order; do
    root="$NEW"
    if [[ "$version" == before ]]; then root="$OLD"; fi
    if [[ "$check" == chat-codex ]]; then
      runCreatorProbe "$root" chat --codex >"$RUN/$check-$version.log"
    else
      runCreatorProbe "$root" "$check" >"$RUN/$check-$version.log"
    fi
  done
done
runCreatorProbe "$NEW" strict-probe >"$RUN/strict-final.log"
cd "$NEW"
for label in before-0 after-0 after-1 before-1; do
  root="$NEW"
  if [[ "$label" == before-* ]]; then root="$OLD"; fi
  (cd "$root/frontend" && TSX_DISABLE_CACHE=1 node --expose-gc --import tsx "../$v/chat.mts" --codex --steady) >"$RUN/steady-$label.log"
done
node "$v/cold-start.mjs" "$OLD/ai-worker/dist/execution-worker.cjs" ai-worker/dist/execution-worker.cjs 24 >"$RUN/cold-final.log"
for label in pi-before pi-after codex-after codex-before; do
  root="$NEW"
  if [[ "$label" == *-before ]]; then root="$OLD"; fi
  python3 "$v/process-usage.py" "$root" "${label%-*}" > "$RUN/soak-$label.log"
done
node "$v/collect.mjs" "$RUN" "$OLD" "$NEW" "$RUN/measurements.json"
node "$v/summarize.mjs" "$RUN/measurements.json"
```

正式跨屏验收独立运行。有当前版本的 `visible-copy.json` 后，用 `node docs/verification/t1497/verify-journey.mjs --reuse` 核对。首次采集需在验收产品提交后使用 `--record --reuse`，会更新收据。测试使用全新本地组，正式页面采用真实数据路径。模型链另用固定响应服务，不能把这类实验当作用户现场的联网推理。

## 最终构建的浏览器记录

[正式页面验收 T-1497](frontend-report.md) 和[跨屏复验 T-1495](../t1495/frontend-report.md)都以 `10e96e019` 为验收提交。两个旅程各自创建空账号组，不发模型请求，分别采集 9 条和 8 条可见文本及布局记录。主实验原空间已在连续发送测试期间消失。经用户同意，在同一档案恢复同名空间，使用其中的 p1 完成本轮复验，最后一轮按工具规则关闭临时页。

[浏览器补测](browser-check.json)单独记录两组各 11 次点击、五种故障、七张原图和图表复核。对照最终 Worker 摘要，以下命令只读本地记录，不访问浏览器。

```sh
python3 docs/verification/t1497/verify-browser.py
```

- `model.positioning` 是定位对话，`model.short` 对应主实验的 `formal`。每次独立启动后的第一条另计。校验字段和毫秒计时沿用主实验。只有 `positioning` 额外记录长任务，短答缺失的字段没有按零计算。
- `model.invalid` 注入连续错误的工具入参。`toolOutputs` 表示各轮模型收到的无效参数回执数。`auth401`、`auth403` 注入拒绝，`refresh` 在回答前刷新，`stop` 刷新重连后主动停止。`requests` 是本机模型端点累计收到的请求数，`posts` 是各页面中观测到的聊天提交或恢复观察请求数。诊断记录不保存提示原文。
- `layouts` 记录刷新回读后按 3440 × 1370、1440 × 900、800 × 600 切换的会话。`expanded` 是在超宽屏手动拖动短答面板后的结果。矩形依次为左上角横坐标、纵坐标、宽、高，单位为 CSS 像素。`screens` 记录原图名称、时间和摘要。
- 用本机静态服务打开 `first-paragraph.html`，在高 900、宽 1440、800、375、320 下依次点击四个场景，展开并收起逐次数据。每次要求仅当前面板可见，有两条曲线、100 行原始数据、无横向溢出。`chart.views[].series` 依次记录目标面板、中位数显示值、页面滚动宽度和展开列表的可视宽度、滚动宽度、可视高度、滚动高度。图表展示主实验数据，不包含本轮补测。
- `files_closed_utc` 记录测试日志的最后写入时间，图表与图片时间也来自文件修改时间，不用于计算响应时间。

在已经确认属于本任务的同名空间中复跑时，先按前文准备好本地依赖、构建版 Worker 和 Ego Lite。以下示例以项目根目录为起点，串行使用 p1。第一、二条命令核对当前提交的正式记录。后续命令独立测量实际页面与本地固定回包。它们不会生成或覆盖已归档的 PNG。

```sh
CREATOROS_ASSISTANT_EGO_SPACE='CreatorOS 1497 优化验收' node docs/verification/t1495/verify-journey.mjs
node docs/verification/t1497/verify-journey.mjs --reuse
(
  set -eu
  cd frontend
  verify_creatoros_assistant_model_flow() { node --import tsx ../docs/verification/t1497/verify-model-flow.mjs --reuse "$@"; }
  verify_creatoros_assistant_model_flow --turns=11 --positioning
  verify_creatoros_assistant_model_flow --turns=11
  verify_creatoros_assistant_model_flow --schema-fault
  verify_creatoros_assistant_model_flow --reload
  verify_creatoros_assistant_model_flow --reload-stop
  verify_creatoros_assistant_model_flow --auth-fault=401
  verify_creatoros_assistant_model_flow --auth-fault=403
)
```

## 最终构建的独立复测

[最终构建样本](final-check.json)另存本轮专项复测，主实验的原始数据、版本和分母不变。用 `python3 docs/verification/t1497/verify-final.py` 可以离线核对下列结果。摘要指向各自的 Worker 入口，脚本不会触发重新生成。

- `parity` 比较旧版和新版的 54 份动态模板，按模板构造基本样本、漏字段、错误类型和额外键，已分别对照原值和归一化后的值。另测 20,000 份含标点和 JSON 的文本，固定种子 1497。该组只核对程序结果，不评价文案质量。
- `templateProbe` 复用本机 Codex 和固定回包，为六个满足条件的模板各走兼容和严格两次传递，对照原始 Schema、收到的 JSON、是否传了两遍以及接收端判断。另用两个结构合规的反例核对 SDK 的 draft-07、已冻结的 2020-12 与代码业务校验。均为合成载荷，不能测出线上失败率。该实验会额外重复最小对象检查，结果分开保留。
- `schema` 在五对独立进程中各测 30 组 Zod 接收与拒绝、30 次编译、12 次异常括号提取。故障每种每进程一次预热和五轮记录，连续坏输出在第 11 次预留前由测量器强制停止，保护线只影响旧版。
- `queue`、`service`、`ready` 与主实验同口径。`idle` 在空库与两个聊天执行槽下先等待首轮空查，再等 1.5 秒。显式回收后观察 30.2 秒，计 CPU、事务、无结果的领取次数和凭据请求数。内存数组顺序为进程 RSS 和已用堆，单位 MiB。再等下一对空查返回即请求关停。仅代表当时调度器退出的等待时间。
- `steady` 专门核查 Codex 每轮结束时的内存。两版各两次交错运行，预热后每 3.4 秒提交一次，共 30 次。记录每次回复后和下一次提交前约 50 毫秒的宿主 RSS、全程进程峰值与回收后的堆。包含进程内数据库，不含 Worker 和模型子进程。
- `processTree` 在相同频率下另跑四个独立宿主。顺序改为新、旧、旧、新。计入子进程，`tree` 的每行分别为采样点的经过毫秒数、进程数量、所含进程 RSS 之和、其中宿主的 RSS。每次采样后等 0.37 秒，累加前后两点均值乘实际间隔，再除以首末间隔得到加权均值。进程启动与清理在窗口内。按独立进程组比较，不能把数千个相邻读数当成独立实验。
- `restart` 在临时落盘数据库上串行运行三个独立宿主进程，分别创建数据、重新接手、再次回读。Pi、Codex 均测旧版单独运行、新版单独运行、旧版创建新版接手。第一项已完成，第二项已取消，后四项排队。两槽均忙时关闭两个订阅，每个未完成任务再提交四次。之后分别对五项执行两次重放和回读。检查原任务身份、每轮独立答案、调用次数、结算条数、用户消息和回复数。每项 `counts` 的六个数为按序号划分的上游请求数。正常停机重启和订阅断开无法代表机器断电。

复测基准目录使用 `507a8df57`，新目录使用保留 Git 历史的副本，包含 `6b03898ba` 的应用代码、`673a9d91d` 的测试脚本、`measurements.json` 和 `final-check.json`，重新采集会覆盖副本中的后一个文件。两处均放入同版本的 `docs/verification/t1497`，按上方方法分别构建。用绝对路径指定 OLD、NEW 和空白的 RUN，以下命令在新版的独立复测目录执行。采集模式只会写入该副本的 `final-check.json`。

```zsh
set -eu
v=docs/verification/t1497
cd "$NEW"
for label in after-0 before-0 before-1 after-1 after-2 before-2 before-3 after-3 after-4 before-4;do
 root="$NEW"; if [[ "$label" == before-* ]];then root="$OLD";fi
 (cd "$root/frontend";node --import tsx "../$v/schema.mts") >"$RUN/isolate-schema-$label.log"
done
(cd "$NEW/frontend";node --import tsx "../$v/strict-probe.mts") >"$RUN/isolate-strict.log"
(cd "$NEW/frontend";node --import tsx "../$v/strict-probe.mts" --templates) >"$RUN/isolate-templates.log"
(cd "$NEW/frontend";node --import tsx "../$v/schema-parity.mts" "$OLD") >"$RUN/isolate-parity.log"
node "$v/cold-start.mjs" "$OLD/ai-worker/dist/execution-worker.cjs" ai-worker/dist/execution-worker.cjs 24 >"$RUN/final-ready.log"
for label in queue-before queue-after pi-after pi-before codex-before codex-after;do
  kind="${label%-*}"; name=chat;opts=()
  root="$NEW";if [[ "$label" == *-before ]];then root="$OLD";fi
  if [[ "$kind" == codex ]];then opts+=(--codex);fi
  if [[ "$kind" == queue ]];then name=queue;fi
  (cd "$root/frontend"; node --import tsx "../$v/$name.mts" "${opts[@]}") >"$RUN/final-$label.log"
done
cmp "$v/idle.mts" "$OLD/$v/idle.mts"
for label in before-0 after-0 after-1 before-1;do
  root="$NEW"
  if [[ "$label" == before-* ]];then root="$OLD";fi
  (cd "$root/frontend"; node --expose-gc --import tsx "../$v/idle.mts") >"$RUN/final-idle-$label.log"
done
cmp "$v/restart.mts" "$OLD/$v/restart.mts"
for suite in codex-after pi-before codex-before pi-after pi-upgrade codex-upgrade;do
  opts=()
  root="$NEW"
  case "$suite" in
    *-before) root="$OLD";;
    *-upgrade) opts+=("--seed-from=$OLD");;
  esac
  if [[ "$suite" == codex-* ]];then opts+=(--codex);fi
  (cd "$root/frontend" && node --import tsx "../$v/restart.mts" "${opts[@]}") >"$RUN/final-restart-$suite.log"
done
for label in before-0 after-0 after-1 before-1;do
  root="$NEW"
  if [[ "$label" == before-* ]];then root="$OLD";fi
  (cd "$root/frontend"; TSX_DISABLE_CACHE=1 node --expose-gc --import tsx "../$v/chat.mts" --codex --steady) >"$RUN/final-steady-$label.log"
done
cmp "$v/chat.mts" "$OLD/$v/chat.mts"
cmp "$v/loopback.mts" "$OLD/$v/loopback.mts"
python3 - "$OLD" "$NEW" <<'PY'
from pathlib import Path
from hashlib import sha256
import sys,json
d=json.load(open("docs/verification/t1497/final-check.json"))["manifest"]
for root,version in zip(sys.argv[1:],["before","after"]):
 assert sha256((Path(root)/"ai-worker/dist/execution-worker.cjs").read_bytes()).hexdigest()==d["worker"][version]
PY
for label in after-0 before-0 before-1 after-1; do
  root="$NEW"
  if [[ "$label" == before-* ]]; then root="$OLD"; fi
  python3 "$v/process-usage.py" "$root" codex --steady > "$RUN/tree-$label.log"
  echo "pass=$label"
done
python3 "$v/verify-final.py" "$RUN" "$OLD"
```

## 只读诊断脚本

使用 Node 26 和 PowerShell 7，项目根目录运行 `node docs/verification/t1497/diagnostic.mjs "$PWSH"`，其中 `PWSH` 指向 `pwsh` 的绝对路径。旧脚本在合成回执测试中将四种新错误码都显示为 `other`。调整后依次应看到 `write OK`、`cross OK`、`valid OK`。测试只把临时合成命令放进 PowerShell 的 PATH，使用独立的用户目录，不会操作本机真实账号。此次使用 macOS arm64 临时解压的 PowerShell 7.5.4，记录见 [regression.txt](regression.txt)。
