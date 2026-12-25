# T-1497 助手响应、界面与稳定性

按用户本次确认实施 [T-1496](../research/t1496-performance.md) 并提供同负载实测。重点核实结构不符时真实的自动调用次数和原因，区分模型生成、工具参数校验、执行重试与断线后的只读观察。优先使用现有模型端支持的约束，保留本地权限、结构、语义边界和所有能力，避免重复提交、同错空转和无效付费。无明确可用结果时如实呈现失败。保留用户主动修正与恢复机会。

复用既有调度、事务、消息事件流和 UI。对照验证空闲唤醒、订阅读取、Codex 可信正文与最终结算、长历史打开和输入。对不可证明安全、无收益或增加资源的做法保留原路径并记录依据。不得泄露私有推理或未确认候选，不新增长驻进程、并发槽位、外部请求或依赖，不改变业务数据归属。保留定位、工具、审批、搜索、复制、滚动位置和断线恢复。

基准为 507a8df57。先复现再实现，留红测及相同输入的改前改后原始数据。验收覆盖 Worker、backend、frontend、真实本地执行链、错误与恢复、普通和超宽屏浏览器旅程、类型、LED-047、LED-053、物理边界及对账。供应商真实延迟、隔离固定回包、浏览器测量及现场复验分别报告。未授权发布或替换用户安装。

## 实施条件与验收

独立只读评审为有条件通过。评审指出持续任务、外层调度和助手工具都有重复调用入口，并要求保护旧任务序号、端点兼容性和消息归属。采用以下约束进行验证。

- 一个结构化节点首答后最多修复两次格式，格式修复和业务完整性检查分别计数。空稿只补一次。内容过滤、用户取消、未决结算不得转成格式修复。旧任务超过上限的已发生请求仍能按原回执读回，不能据此授权额外模型调用。
- 新聊天任务冻结工具失败策略。同一任务、同一结构化工具和等价输入已有不可重试失败与模型结算记录时，复用回执。更正输入可以成功。连续三次无副作用的格式失败后，Pi 收起工具，Codex 再次索取工具时打断原回合。根据已结算的可信工具回执核对末尾连续三次不合规，即使模型正常结束也要明确标记部分完成。保留已有审批、同参失败协议、原任务对账和恢复入口。
- 回归 [T-1265 中的 400 事故](t1265-codex-structured-output-schema-compatibility.md)。只有已登录、无已知地址覆盖且本次返回官方兼容模型身份时，才向本地 Codex 传递完整支持的严格结构。原始字段、默认值、业务细化和接收校验保持不变。协议选择不发试探请求。
- 两个执行槽继续使用原领取、任务归属、租约和终态事务。事件通知只触发按原游标读取。验证重复提交、领取交错、慢消费者、首段合并、关闭、取消、断线和旧任务。原生 Codex 只有完成回合且取得结算回执才提交。推理或未确认正文不计入加速。
- 冷启动按真实 worker 的 IPC 就绪时间、进程 CPU 和常驻内存计，验证研究工具按需加载后仍能识别同一个浏览器拦截回执。ACP 取消发生在原回合，连接关闭后保留中止原因。
- 保留所有历史、工具与确认卡。普通及超宽窗口分别核对 10、100、500 条历史的首段、完整排版、可操作性、键盘、滚动、拖动和峰值长任务。比较原始请求、成功率、回执和资源占用。

完整页面剖析发现，Worker 每次调用前的租约核验都会将聊天输入完整传回宿主。只读预检只取准入所需字段，工作区和父任务在加锁前、后均复查，准备任务沿用完整来源校验。业务写入继续在同一事务与原行锁内获取完整输入。覆盖取消、过期、换租约、父任务暂停、损坏凭据和结算。

工具目录只在同一任务、尝试、租约的一次装配内共用冻结读，装配前后对账，分发独立副本。单次装配结束即释放共享状态，之后的执行与审批、其他租约、分页和结算均读实时数据。验收验证引用隔离、取消、跨租约、历史变化和结束后重读。

正式页面在全新临时数据目录创建真实账号组。分别记录固定回包实验与正式页面回读，注明系统和真机覆盖边界。

完整链路另覆盖外部宿主短工具。实测 skill.read 的错误参数此前在预留前抛出，Codex 只得到通用失败。对已授权的新任务，把未执行的参数错误在原事务内记为已结算失败，保存原参数摘要并隐藏错误原文，不调用审批或业务函数。同 ID 改参、旧任务、无权限、未知结果与已用完的调用预算仍按原规则处理。验证同 ID 重放、修正参数、连续三次错误后的第四个请求、终态提示与刷新。

刷新时复用已有最近任务读取，按会话、最末用户消息与最新执行状态严格匹配已停止原因，不新增轮询。任务状态投影只读归属、状态和错误字段。校验不能串会话、覆盖后续有效回复或再次启动生成。

故障注入补充了回复生成中途整页刷新。两版均能在第二次刷新找到已保存的正确回复，第一次刷新后却只显示原问题。只有服务器历史末条用户消息带有业务任务身份且与原执行匹配时才重接原回合。复用任务列表，缺项时对该任务单独核对一次。走现有只读观察接口，不能进入提交或继续执行分支。验证原结果只交付一次、无额外模型调用、无业务重放、已停止不复活、切换对话不串答、预填和附件不被消耗。

定位开场在本地固定回包上额外验证默认的从零开始预填、独立会话身份、回复和刷新。故障注入复现 Codex 明确返回 401 时只显示通用停止消息且刷新后提示消失。只认同线程、同回合最终失败回执中的结构化 HTTP 401 和 403，不解释错误文本。仍保留未决结算，刷新后按同一归属恢复提示、设置入口和任务入口，不自动继续。正常模型回包、临时错误和缺失凭据的旧状态仍走原路径。

对动态快照另测同名标识符和嵌套引用隔离，分别覆盖前次编译成功与失败。对照内置模板的校验、错误和归一化结果。用独立宿主进程关闭后重开同一个临时库，核实旧版到新版接手排队任务、双槽繁忙时断开观察、重复提交与最终回读。已取消的任务不得恢复，已完成的任务不能重复扣用量。

```frontend-journey-contract
{
  "schema": "frontend-journey-contract/v2",
  "task_id": "T-1497",
  "watched_paths": [
    "ai-worker/src/execution/chat-model-stream-events.test.ts",
    "ai-worker/src/execution/chat-generation-worker.ts",
    "ai-worker/src/execution/chat-model-stream-events.ts",
    "ai-worker/src/execution/chat-web-read-worker-lazy.test.ts",
    "ai-worker/src/execution/chat-web-read-worker.ts",
    "ai-worker/src/execution/chat-worker-run.ts",
    "ai-worker/src/execution/codex-account-precheck.test.ts",
    "ai-worker/src/execution/codex-acp-worker-run.test.ts",
    "ai-worker/src/execution/codex-acp-worker-run.ts",
    "ai-worker/src/execution/codex-app-server.ts",
    "ai-worker/src/execution/codex-external-chat-native-run.test.ts",
    "ai-worker/src/execution/codex-native-turn.test.ts",
    "ai-worker/src/execution/codex-native-turn.ts",
    "ai-worker/src/execution/external-chat-worker-run.ts",
    "ai-worker/src/execution/intelligence-generation-worker.test.ts",
    "ai-worker/src/execution/intelligence-generation-worker.ts",
    "ai-worker/src/execution/intelligence-worker-bundle.test.ts",
    "ai-worker/src/execution/persistent-stream-writer.ts",
    "ai-worker/src/execution/research-read-error.ts",
    "ai-worker/src/execution/research-worker-tools.ts",
    "ai-worker/src/execution/worker-entry.ts",
    "ai-worker/src/execution/worker-runtime.ts",
    "ai-worker/src/nodes/structured-node.test.ts",
    "ai-worker/src/nodes/structured-node.ts",
    "ai-worker/src/prompt/schema-bridge.test.ts",
    "ai-worker/src/prompt/schema-bridge.ts",
    "ai-worker/src/runtime/chat/chat-pi-loop.protocol.test.ts",
    "ai-worker/src/runtime/chat/chat-pi-loop.ts",
    "ai-worker/src/runtime/codex-output-schema.ts",
    "ai-worker/src/runtime/codex-provider-json-output.public.test.ts",
    "ai-worker/src/runtime/codex-provider.ts",
    "backend/src/integration/chat-generation-worker.test.ts",
    "backend/src/modules/ai-runtime/chat-production-runtime.ts",
    "backend/src/modules/ai/chat-receipt-projection.test.ts",
    "backend/src/modules/ai/chat-receipt-projection.ts",
    "backend/src/modules/ai/chat-turn-submission.service.ts",
    "backend/src/modules/ai/external-chat-call-tree.ts",
    "backend/src/modules/ai/execution-task-projection.ts",
    "backend/src/modules/ai/external-chat-turn.service.test.ts",
    "backend/src/modules/ai/external-chat-turn.service.ts",
    "backend/src/modules/ai/external-task-tool.service.test.ts",
    "backend/src/modules/ai/external-task-tool.service.ts",
    "backend/src/modules/execution/agentic-tool-binding.ts",
    "backend/src/modules/execution/chat-tool-stream-chunks.ts",
    "backend/src/modules/execution/execution-chat-generation.service.test.ts",
    "backend/src/modules/execution/execution-chat-generation.service.ts",
    "backend/src/modules/execution/execution-lease.service.ts",
    "backend/src/modules/execution/execution-lease.service.test.ts",
    "backend/src/modules/execution/execution-preparation-parent.ts",
    "backend/src/modules/execution/execution-scheduled-child.service.ts",
    "backend/src/modules/execution/execution-scheduled-child.service.test.ts",
    "backend/src/modules/execution/execution-call-ledger.service.ts",
    "backend/src/modules/execution/execution-call-ledger.service.test.ts",
    "backend/src/modules/execution/execution-worker-call-ports.service.ts",
    "backend/src/modules/ai-runtime/chat-production-composition.ts",
    "backend/src/modules/ai/chat-host-context.service.ts",
    "backend/src/modules/ai/chat-tool-assembly.test.ts",
    "backend/src/modules/execution/execution-stream.service.test.ts",
    "backend/src/modules/execution/execution-stream.service.ts",
    "backend/src/modules/execution/execution-worker-outcome.service.test.ts",
    "backend/src/modules/execution/execution-worker-outcome.service.ts",
    "backend/src/modules/execution/model-worker-dispatcher.test.ts",
    "backend/src/modules/execution/model-worker-dispatcher.ts",
    "backend/src/modules/intelligence/intelligence-generation-bridge.ts",
    "backend/src/modules/intelligence/topic-preview-runner.test.ts",
    "backend/src/modules/intelligence/topic-preview-runner.ts",
    "contract/src/internal/chat-worker.ts",
    "contract/src/internal/execution-worker.ts",
    "contract/src/provider-error-detail.ts",
    "frontend/src/components/overlays/overlay-controller.tsx",
    "frontend/src/components/overlays/overlay-routing.test.tsx",
    "frontend/src/features/copilot/ai-copilot-content.tsx",
    "frontend/src/features/copilot/ai-copilot-interactions.test.tsx",
    "frontend/src/features/copilot/chat-task-control.test.ts",
    "frontend/src/features/copilot/chat-task-control.ts",
    "frontend/src/lib/ai-error-humanize.ts",
    "frontend/src/server/ai-runtime/live-chat-session.consumer.test.tsx",
    "frontend/src/server/chat-execution-stream.test.ts",
    "frontend/src/server/chat-execution-stream.ts",
    "docs/verification/t1497/app-harness.mjs",
    "docs/verification/t1497/verify-journey.mjs",
    "docs/verification/t1497/verify-model-flow.mjs",
    "docs/verification/t1497/loopback.mts",
    "docs/features/t1497-assistant-performance.md"
  ],
  "copy_guard": {
    "forbid_internal_ids": true
  },
  "required_checks": [
    {
      "id": "open",
      "test_id": "空账号组从内容雷达打开助手"
    },
    {
      "id": "resize",
      "test_id": "超宽屏拖动后刷新回读尺寸"
    },
    {
      "id": "reset",
      "test_id": "恢复自动尺寸并跨屏"
    },
    {
      "id": "positioning",
      "test_id": "定位对话预填及发送区可见"
    },
    {
      "id": "compose",
      "test_id": "组合输入保留，打开历史后草稿和交互可用"
    }
  ],
  "viewports": [
    {
      "width": 1440,
      "height": 900
    },
    {
      "width": 800,
      "height": 600
    },
    {
      "width": 3440,
      "height": 1370
    }
  ],
  "required_conditions": [
    "空账号组",
    "窗口拖动后刷新",
    "最小窗口",
    "超宽屏",
    "草稿保留",
    "中文组合输入"
  ],
  "coherence_groups": []
}
```
