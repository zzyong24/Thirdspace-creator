# 缩短模型首段有效回复等待

2026-12-26。延续 [T-1497](t1497-assistant-performance.md) 的首段口径。按用户最新优先级，核对真实慢点，分别测量两台机器上模型请求发出前、上游首段抵达、消息送达和页面可读的等待。

## 设计与边界

核对 Codex 和现有其他引擎的生产执行链。优先去掉重复工作和无意义的等待，不换用户指定模型、执行引擎、凭据或推理配置。保留完整上下文、工具、授权边界、Zod、严格结构化输出、错误和恢复预算。不得用提示、占位、工具回执或不完整结构化输出当作有效回答。不得启动额外常驻进程、预付模型请求或以无限重试换成功率。若需变更架构、持久化归属或对外契约，先独立评审。

核对首次传入与按原线程、原回合只读回查的最终状态。能核实的同一条正式拒绝回执必须保留诊断。不同线程、不同回合、未确认结果和供应商原文均不能据此伪造诊断或取得再次生成权。以本地受控上游复核限流、连续错误工具参数和刷新后的请求数。

隔离实测发现，已收到最终 429 的 Codex 聊天在应用启动时仍会重入队列，临时线程被回收后，正式限流提示被查询失败覆盖。仅在持久任务自动恢复时保留已有的原生聊天明确停止回执及未决账本。保持未收到明确回执时原有的安全对账、取消、任务中心显式核对和已确认工具结果。验证两次启动扫描后不再领取已停止的回合，无新增生成或工具，正文事件流仍报告原原因。只在 `persistent-task.service.ts` 的自动扫描入口增加这一判断，不改表结构、消息格式或授权。

## 验收

固定请求和版本，先复现再优化。对照用户可见的首段、热发送和首发，核对最终回答、轮次、模型请求和取消重放。受控上游、真实模型和页面数据分别记录，报告中位数、P95、异常、调用量和资源。两台机器复测能独立运行的公共链路，核对原有契约、超时门和资源边界。使用隔离数据，保留最小可复验证据，及时清理可重建的中间文件。

```frontend-journey-contract
{
  "schema": "frontend-journey-contract/v2",
  "task_id": "T-1507",
  "watched_paths": [
    "docs/features/t1507-response-time.md",
    "ai-worker/src/execution/chat-worker-run.test.ts",
    "ai-worker/src/execution/chat-worker-run.ts",
    "ai-worker/src/execution/codex-account-precheck.test.ts",
    "ai-worker/src/execution/codex-app-server.ts",
    "ai-worker/src/execution/codex-native-turn.test.ts",
    "ai-worker/src/execution/codex-native-turn.ts",
    "ai-worker/src/execution/codex-status-entry.ts",
    "ai-worker/src/execution/codex-status-probe.test.ts",
    "ai-worker/src/execution/external-chat-images.test.ts",
    "ai-worker/src/execution/external-chat-images.ts",
    "ai-worker/src/execution/external-chat-tools.ts",
    "ai-worker/src/execution/topic-worker-input.ts",
    "backend/src/modules/ai-runtime/chat-assembly.test.ts",
    "backend/src/modules/ai-runtime/chat-assembly.ts",
    "backend/src/modules/ai-runtime/chat-turn-preparation.ts",
    "backend/src/modules/ai-runtime/local-codex-status-handoff.public.test.ts",
    "backend/src/modules/execution/chat-submission.fixture.ts",
    "backend/src/modules/execution/chat-worker-dispatcher.test.ts",
    "backend/src/modules/execution/execution-call-ledger.service.test.ts",
    "backend/src/modules/execution/execution-call-ledger.service.ts",
    "backend/src/modules/execution/execution-chat-route.service.test.ts",
    "backend/src/modules/execution/execution-chat-route.service.ts",
    "backend/src/modules/execution/execution-chat-tool-ports.service.ts",
    "backend/src/modules/execution/execution-lease.service.test.ts",
    "backend/src/modules/execution/execution-lease.service.ts",
    "backend/src/modules/execution/execution-stream.service.test.ts",
    "backend/src/modules/execution/execution-stream.service.ts",
    "backend/src/modules/execution/execution-worker-call-ports.service.ts",
    "backend/src/modules/execution/execution-worker-outcome.service.test.ts",
    "backend/src/modules/execution/persistent-task.service.ts",
    "backend/src/modules/execution/codex-chat-stop-recovery.test.ts",
    "backend/src/modules/execution/index.ts",
    "backend/src/modules/execution/model-worker-dispatcher.ts",
    "backend/src/modules/settings/channel-model-credential.repository.test.ts",
    "backend/src/modules/settings/settings.repository.ts",
    "backend/src/modules/settings/settings.service.test.ts",
    "contract/src/assistant-engine-tool-policy.ts",
    "contract/src/assistant-operation-catalog.ts",
    "contract/src/internal/execution-worker.ts",
    "contract/src/provider-error-detail.ts",
    "contract/tests/worker-catalog.test.ts",
    "frontend/src/app/api/chat/route.test.ts",
    "frontend/src/app/api/chat/route.ts",
    "frontend/src/features/copilot/ai-copilot-interactions.test.tsx",
    "frontend/src/server/chat-execution-stream.test.ts",
    "frontend/src/server/persistence-client.ts",
    "docs/verification/t1497/app-harness.mjs",
    "docs/verification/t1497/verify-model-flow.mjs",
    "docs/verification/t1507/click-round.mjs",
    "docs/verification/t1507/desktop-round.mjs",
    "docs/verification/t1507/faults.mjs",
    "docs/verification/t1502/seed-workflow.mjs",
    "docs/verification/t1502/verify-journey.mjs",
    "docs/verification/t1502/workflow-journey.mjs",
    "docs/verification/t1507/assistant-journey.mjs"
  ],
  "copy_guard": {
    "forbid_internal_ids": true
  },
  "required_checks": [
    {
      "id": "engine",
      "test_id": "无凭据时打开助手，模型状态和输入区不被遮挡"
    },
    {
      "id": "draft",
      "test_id": "输入中文，查看真实空历史，返回后仍能继续编辑"
    },
    {
      "id": "positioning",
      "test_id": "从零开始定位，核对预填并确认整段操作不产生聊天请求"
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
    "模型未配置提示",
    "打开历史后草稿保留",
    "定位预填"
  ],
  "coherence_groups": []
}
```
