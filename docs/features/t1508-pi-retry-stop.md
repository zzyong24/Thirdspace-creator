# Pi 助手同一步连续失败三轮后暂停

2026-12-26。用户明确选择“同一步连续失败 3 轮后暂停，用户点继续才再试”。受控实测在 Mac 的正式 Pi 调度下，同一轮持续收到 429，六次实际请求、六条模型账本后仍安排下一次重试。窗口停止观察无法让后台停止收费尝试。

## 范围与规则

1. 只约束 AI 助手 Pi 聊天同一逻辑模型步骤的可恢复传输失败，包括持续限流、断线、超时和可重试 5xx。错误类型交替仍累计。已经有更严的预算、明确权限拒绝、用户取消、未知副作用、格式失败和模型设置错误按各自原规则处理。Codex、非聊天任务和用户批准的工具不获得新增调用权。
2. 在原任务和有序持久账本内计数。按根模型操作键和实际开始的执行轮次区分。一次授权内按原有设置可用的主备线路算一轮，物理请求数另记。仅回放、领取、订阅、零请求准备失败、子工具、成功的上一逻辑步骤不计入。正常成功不加查询。中断后可证明已发出但无业务副作用的同一步文本请求，按原恢复规则废弃时也要守住边界。所有未知外部操作继续只对账。
3. 前两轮在原有预算内退避。第三轮仍失败，使用既有等待用户处理状态并保存重试来源、原任务、进度及最早可重试时间。不再自动发起下一轮。重新挂载、点击观察、重复提交、重复点击及应用重启不得增加授权。仅用户在原任务明确点“继续”才允许同一步再试一轮。再次失败继续暂停。点击时未过服务端冷却则仍需等待。下一步重新计数。不能通过暂停再继续、切换模型或更换任务 ID 重置既有预算。
4. 原会话提示同一步连续失败已暂停，保留真实进度。刷新后提示与继续操作仍对应原任务，停止观察和重新发送不能替代继续。沿用已有命令和服务端归属、版本、原消息检查，禁止附加模型、浏览器和持久服务。原始服务商文本不交给用户。旧客户端仍可通过原任务继续。

升级前已有三次同一步失败的排队任务同样不能直接出网。通过既有账本识别尾调用，只有锁内明确继续且仅针对该次失败的许可才能放行，后续新失败不继承。已有审批回执的自动续接、只读观察和未知结果核对都不是手动继续；即使读取状态后恰好切换成暂停，在原任务命令事务内仍需拒绝这些旧意图。保留原有审批、备用配置和已有更严格的预算。

实时状态复用已查到的执行轮次。历史消息仅在缺轮次且确实显示暂停时读取一次原任务。不同页面中同一轮的“继续”共用命令请求号，持久端将其与锁内任务和轮次一起核对。旧命令回执只能回放，不能用于后续暂停。步骤没有成功前允许回读已完成历史和本步的主备调用，禁止跳过本步发起新的生成。

原调度路径的重试权限保持原样。若进程在结算后退出，只能在原模型输入、逻辑顺序、连贯的重试链和历史回执都可证明时进入手动暂停。无法核对的记录保留为结果未确认。

前两轮间同样可能发生进程退出。在原租约已经过期、运行中的 Pi 聊天刚将本轮主路或备路的末个根模型记为已废弃、还来不及写任务状态时，按相同证明恢复本轮的重试来源。仅当同一账号组、完整前缀和链路都成立时，按剩余预算及原冷却恢复。原调用无需重复结算，不把失败当成明确拒绝，不更换线路。达到三轮继续等待用户。已用尽总调用次数或冷却结束已到任务期限的任务直接按原预算终止，不显示无效的继续按钮。保留对暂停、取消、已知拒绝和结果未确认的专门处理。

已确认本轮执行任务时，页面按原状态事件区分排队、重试等待和执行。冷却期间保留停止操作，不能显示成模型正在思考，也不按本机时钟推断模型已开始工作。不得为此增加请求或定时器。内部回执的兼容用例随契约默认测试运行。

## 结算与断线

服务端指定的最短等待必须跟随可恢复调用的结算一起保存。内部工作进程回执允许附带有界的等待时长，旧回执仍可读取。只有已校验的 Pi 聊天根模型的失败结算能延长该任务的冷却，不能缩短等待、授权新调用或改变其他任务。覆盖主备重试，以及结算后到任务状态提交前进程退出且剩余租约短于服务端等待的情形。

普通对话核对原任务使用原会话的只读入口。读取失败可重新查询，不能进入自动重新生成，不能跳转到与原任务无关的定时作业页。

### 响应前断线的证据

两端正式 Worker 已复现。Pi 在完整读取请求后、收到响应头前掉线时丢失了网络错误类型。损坏的成功 JSON 与真实断线都可能被 SDK 表示成同一句连接错误。沿用锁定的 Pi 适配补丁，允许三种 HTTP 客户端为本次流调用传入独立的传输函数。在同一次 fetch 尚未返回响应时识别系统连接错误码。只保留当前错误的布尔标记，受管线路脱敏后沿用。禁止替换全局 fetch、解析错误文本决定授权、转发原始异常或启动额外请求。

仅在可废弃的 Pi 聊天根模型开流失败时消费该证据，记为 superseded 后交原步骤退避。不能冒充明确拒绝，也不能据此立即切到备用模型。收到响应后的断流、损坏的 JSON、用户取消、非聊天、外部工具与未知回执保留原规则。用回环 HTTP 检查自配与受管三种协议、完整和损坏的返回，双端验证 429、503、响应前掉线与三者交替时的三轮暂停、重启和手动继续。锁文件仅更新对应补丁的摘要和继承该摘要的依赖身份。

## 验收

先复现再修。两端使用隔离用户、本地固定模型和真实聊天提交、调度、工作进程和数据库，分别记录上游次数、模型账本、重启、取消、手动继续和冷却。用受控时间补齐重放、回执、切换步骤、失租、主备、限额、信号与并发边界。保留已完成结果和原有成功调用。页面在正式路由和隔离数据下点击发送，核对暂停、刷新、手动继续与结果，真实浏览器操作限 Ego Lite 原任务空间。计时对照不混入注入故障、假时间或暂停等待。

```frontend-journey-contract
{
  "schema": "frontend-journey-contract/v2",
  "task_id": "T-1508",
  "watched_paths": [
    "docs/features/t1508-pi-retry-stop.md",
    "frontend/src/app/api/chat/route.ts",
    "frontend/src/app/api/chat/route.test.ts",
    "backend/src/modules/ai-runtime/chat-production-runtime.ts",
    "backend/src/modules/execution/pi-chat-retry.ts",
    "backend/src/modules/execution/pi-chat-retry.test.ts",
    "backend/src/modules/execution/pi-chat-retry.integration.test.ts",
    "backend/src/modules/execution/execution-call-ledger.service.ts",
    "backend/src/modules/execution/execution-call-ledger.service.test.ts",
    "contract/src/internal/execution-worker.ts",
    "contract/src/internal/execution-worker.test.ts",
    "frontend/src/server/ai-runtime/live-chat-session.consumer.test.tsx",
    "backend/src/modules/execution/execution-worker-outcome.service.ts",
    "backend/src/modules/execution/persistent-task.service.ts",
    "backend/src/modules/execution/execution-generation-ports.service.ts",
    "backend/src/modules/execution/execution-generation-ports.service.test.ts",
    "backend/src/modules/execution/model-call-recovery.ts",
    "ai-worker/src/execution/durable-stream-model.ts",
    "ai-worker/src/execution/durable-stream-model.test.ts",
    "ai-worker/src/runtime/pi-provider.ts",
    "ai-worker/src/runtime/pi-stream-transport.ts",
    "ai-worker/src/runtime/provider-factory.ts",
    "ai-worker/src/execution/pi-chat-transport.test.ts",
    "patches/@earendil-works__pi-ai@0.80.7.patch",
    "pnpm-lock.yaml",
    "contract/src/provider-error-detail.ts",
    "frontend/src/lib/ai-error-humanize.ts",
    "frontend/src/lib/ai-error-humanize.test.ts",
    "frontend/src/server/chat-execution-stream.ts",
    "frontend/src/server/chat-execution-stream.test.ts",
    "frontend/src/features/copilot/ai-copilot-content.tsx",
    "frontend/src/features/copilot/chat-task-control.ts",
    "frontend/src/features/copilot/chat-task-control.test.ts",
    "frontend/src/components/ai/task-runtime-actions.tsx",
    "frontend/src/components/ai/task-runtime-actions.test.tsx",
    "frontend/src/features/copilot/ai-copilot-interactions.test.tsx",
    "docs/verification/t1502/verify-journey.mjs",
    "docs/verification/t1502/workflow-journey.mjs",
    "docs/verification/t1507/retry-probe.mts",
    "docs/verification/t1508/assistant-retry-journey.mjs"
  ],
  "copy_guard": {
    "forbid_internal_ids": true
  },
  "required_checks": [
    {
      "id": "hold",
      "test_id": "同一步第三轮失败，原会话显示暂停和可用的继续操作"
    },
    {
      "id": "reload",
      "test_id": "刷新后仍能看到暂停提示，未产生额外生成或新用户消息"
    },
    {
      "id": "resume",
      "test_id": "在原任务继续一次，恢复有效回答，未重复提交问题"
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
    "同一步三轮失败后暂停",
    "刷新保留停止提示",
    "手动继续原任务"
  ],
  "coherence_groups": []
}
```
