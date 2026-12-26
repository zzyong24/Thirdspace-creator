# 保护分镜草稿与稿件版本

2026-12-26 · T-1503 · 依据 [T-1501 调研](../research/t1501-interaction-performance.md) 与用户确认，直接实施并交付 Mac 和 Windows 实际对照。

## 目标和不变条件

切稿不丢修改，当前作品导航不跳稿，按版本读取与取号保留冲突保护。

- 分镜和文本切换共享当前稿件的修改或提供明确的保存、留在原稿及安全取消路径。无保存确认不得报已保存，处理保存中追加输入、中文输入法、切换版本、保存失败与并发冲突。防止跨作品和跨组套用草稿。文章顶部导航与正文共用有效作品选择，打开第二个作品不退回首个。
- 版本号用现有索引取历史最大值，事务、锁、回滚、冲突及接口兼容保持。按当前指针精确读取正文，避免查一条返回全部正文。列表、历史预览、恢复、旧版数据仍可达。补齐页面基准版本或等效冲突保护。直接通过项目现有端口实现，跨模块写入与新操作装配交由整合者。

## 通过条件

先用失败样本锁定确定性问题，再跑针对性测试、契约、类型、跨层读取与真实页面回读。保持项目界面样式、有效操作、编辑确认、归属、持久化、完整列表、版本恢复和 Zod 校验。新增字段或读操作向后兼容，不能因优化让合法任务失败。保持原机器、并发和服务预算，不新增常驻任务、第三方依赖、额外模型调用或长期缓存。性能不成立或等价失败则单独回退该项。

整合交付执行 LED-047、LED-053、边界、语义、历史兼容及双端对照。取结果正确可操作为终点，另报整份收集、CPU 和内存。5,000 与 20,000 项完整读取争取 4 倍，500 版取号争取 20 倍。2 万首屏从原基准挑战百倍。按原调研的同机配对、样本数和区间要求判断百倍主张。保留慢样本、异常与不能验证项。使用隔离测试数据，不发布、不替换客户安装。

```frontend-journey-contract
{
  "schema": "frontend-journey-contract/v2",
  "task_id": "T-1503",
  "watched_paths": [
    "docs/features/t1503-authoring.md",
    "backend/src/modules/artifacts/artifacts.contract.test.ts",
    "backend/src/modules/artifacts/artifacts.repository.ts",
    "backend/src/modules/artifacts/artifacts.schema.ts",
    "backend/src/modules/artifacts/artifacts.service.ts",
    "backend/src/modules/artifacts/artifacts.transport.ts",
    "backend/src/modules/artifacts/script-draft-target.service.test.ts",
    "backend/src/modules/artifacts/script-draft-target.service.ts",
    "backend/src/modules/output-scripts/output-script-source.integration.test.ts",
    "backend/src/modules/output-scripts/output-scripts.service.test.ts",
    "backend/src/modules/output-scripts/output-scripts.service.ts",
    "contract/src/operations/artifacts.ts",
    "frontend/src/app/(creator)/shell-router.test.ts",
    "frontend/src/app/(creator)/shell-router.tsx",
    "frontend/src/features/projects/project-workspaces.test.ts",
    "frontend/src/features/projects/project-workspaces.ts",
    "frontend/src/features/script/ensure-script-artifact.ts",
    "frontend/src/features/script/script-editor-data.test.ts",
    "frontend/src/features/script/script-editor-data.ts",
    "frontend/src/features/script/script-rich-editor.test.tsx",
    "frontend/src/features/script/script-rich-editor.tsx",
    "frontend/src/features/script/script-structure-view.test.tsx",
    "frontend/src/features/script/script-structure-view.tsx",
    "frontend/src/features/script/script-version-read.ts",
    "frontend/src/features/script/script-version-restore.test.tsx",
    "frontend/src/features/script/script-version-restore.tsx",
    "frontend/src/features/script/script-view-switch.tsx",
    "frontend/src/features/script/script-write-signal.ts",
    "docs/verification/t1502/verify-journey.mjs",
    "docs/verification/t1502/workflow-journey.mjs",
    "docs/verification/t1502/seed-workflow.mjs",
    "docs/verification/t1497/app-harness.mjs"
  ],
  "copy_guard": {
    "forbid_internal_ids": true
  },
  "required_checks": [
    {
      "id": "keep",
      "test_id": "编辑分镜后切换视图不会静默丢稿"
    },
    {
      "id": "save",
      "test_id": "保存后刷新仍能找回稿件，检查版本"
    },
    {
      "id": "target",
      "test_id": "当前文章链接不切到其他文章"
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
    "切换视图",
    "刷新稿件",
    "多篇文章"
  ],
  "coherence_groups": []
}
```
