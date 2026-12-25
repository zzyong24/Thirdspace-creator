# 定位对话的前置检查与可选检索

2026-12-25 · T-1500。用户转来的两张照片中，定位对话先连续三次显示万有引擎未配置，随后四次显示网页操作失败，下方仍然有定位提案。照片中没有网页错误码，不能由此判断网络、目标页面或浏览器是否故障。沟通中明确万有引擎可选。沿用 T-707、T-1494、T-1495、T-1497 的定位和工具边界。

## 行为

- 进入定位对话时，通过已有账号组和模型来源状态检查这次真正使用的定位能力，区分尚在读取、明确未配置和需要实际提交验证。缺必需条件时保留草稿和有效的处理入口。平台登录、项目、现有作品、万有引擎和公开网页检索都不设为定位门槛。用户输入可以直接用于出候选，推测与事实分开。沿用原有采纳和从零开始隔离规则。
- 按当前用户的实际配置在服务端准备本轮定位工具。未配置或读取失败时不向模型提供万有引擎查询，也不由显式工具名补回。没有搜索端口时不让模型尝试搜集素材。保留已经配置的工具，执行时沿用现有归属、权限、凭据与结算检查，不主动试查付费服务。新一轮重新判断，不改写已保存的任务和回执。
- 公开搜索与平台查询独立。仅在定位请求内，同一网页搜索暂时失败不反复访问，同轮连续失败后暂停额外搜索，保留其他工具、回答和定位候选。成功后允许继续，取消不算失败。不得合成来源或把未执行写成成功。保留登录、权限、未知结果和用户明确操作所需提示。
- 同一回复内同类可选查询失败收起为一条中文说明，可展开核对不同原因，不重复展示相同的原因和处理建议。只按结构化工具身份、结果和错误码处理，不解析用户语言。保留成功结果、候选、采纳入口与其他错误的既有操作，历史回看同样适用。不改其他对话的工具策略和来源，不改公开契约、存储与密钥。

- Windows 实测补充了一个定位前置条件。账号组已清空，浏览器仍选中失效平台账号时，首个账号组应能创建。沿用现有用户域 `accountGroups.create` 契约，只去掉这次创建请求隐含的旧平台账号和旧组，不改登录、幂等键、已有组更新、采集、迁移和工作区数据的归属检查。失败保留输入，成功后沿用既有的首组选择流程。

## 验证

先在两种模型执行路径、网页搜索、模型状态、用户截图对应的消息部件上复现旧问题。覆盖配置切换、无配置、查询异常、参数变化、取消、不同任务与可用数据。真实页面在 Ego Lite 的独立测试数据目录走定位、输入、设置往返、刷新与跨屏。800×600 时三个起点按钮应能完整显示并命中。模型输出和网页故障另用本地受控数据测量，和真实页面回执分开。跑相关组件、服务、Worker、类型、物理边界、语义、LED-047 与超时策略检查，更新受影响的在用页面回执。另用隔离测试页重现旧账号选择下的首次创建，验证发送请求前后新组归属与刷新回读。仅保留脱敏证据，不上传或提交原始聊天和照片。

```frontend-journey-contract
{
  "schema": "frontend-journey-contract/v2",
  "task_id": "T-1500",
  "watched_paths": [
    "ai-worker/src/execution/chat-research-resources.test.ts",
    "ai-worker/src/execution/chat-research-worker.ts",
    "ai-worker/src/execution/chat-worker-run.ts",
    "ai-worker/src/execution/external-chat-tools.test.ts",
    "ai-worker/src/execution/external-chat-tools.ts",
    "ai-worker/src/execution/research-worker-tools.test.ts",
    "ai-worker/src/runtime/browser/browser-search-fallback.ts",
    "backend/src/modules/ai-runtime/chat-assembly-types.ts",
    "backend/src/modules/ai-runtime/chat-assembly.test.ts",
    "backend/src/modules/ai-runtime/chat-assembly.ts",
    "backend/src/modules/settings/integration-credentials.test.ts",
    "backend/src/modules/settings/integration-credentials.ts",
    "contract/src/chat-tool-labels.ts",
    "docs/features/t1500-positioning-readiness.md",
    "docs/verification/t1497/app-harness.mjs",
    "docs/verification/t1497/verify-model-flow.mjs",
    "docs/verification/t1498/settings-journey.mjs",
    "docs/verification/t1500/run-tests.mjs",
    "docs/verification/t1500/verify-journey.mjs",
    "docs/verification/t1500/verify-stale-workspace.mjs",
    "frontend/src/features/copilot/ai-copilot-content.tsx",
    "frontend/src/features/copilot/ai-copilot-interactions.test.tsx",
    "frontend/src/features/copilot/positioning-conversation.module.css",
    "frontend/src/features/copilot/positioning-lookup.tsx",
    "frontend/src/features/copilot/use-assistant-engine.test.tsx",
    "frontend/src/features/copilot/use-assistant-engine.ts",
    "frontend/src/lib/http-transport.test.ts",
    "frontend/src/lib/http-transport.ts",
    "frontend/src/server/persistence-client.ts",
    "frontend/src/server/prepare-chat-reply.test.ts"
  ],
  "copy_guard": {
    "forbid_internal_ids": true
  },
  "required_checks": [
    {
      "id": "start",
      "test_id": "空账号组打开定位对话，区分模型和可选查询"
    },
    {
      "id": "prefill",
      "test_id": "小窗从零开始预填，输入和设置入口可见"
    },
    {
      "id": "return",
      "test_id": "前往设置后返回，保留本组输入"
    },
    {
      "id": "refresh",
      "test_id": "刷新再看可选配置与新对话"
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
    "未配置",
    "小窗口",
    "返回保留草稿",
    "刷新读取"
  ],
  "coherence_groups": []
}
```
