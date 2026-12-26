# 精简发布与创作空间的重复工作

2026-12-26 · T-1505 · 依据 [T-1501 调研](../research/t1501-interaction-performance.md) 与用户确认，直接实施并交付 Mac 和 Windows 实际对照。

## 目标和不变条件

发布与日报按需读，画布按活动状态刷新，旧视频恢复保持幂等，交付保留校验。

- 运营日报和发布页用已有轻量查询，核对非空日历、趋势、授权、分页、零值与未采集。保留旧总览的完整返回。
- 创作空间同轮只读需要的任务与资产，保留运行、取消、恢复、待确认、跨窗变化、终态、失效和必要重取。只在有活动时刷新，限制重叠。不能靠盲跳终态、隐藏失败或时间窗口缓存造成状态陈旧。
- 保留隐藏视频入口现状。历史成功任务恢复去掉重复读取与同值关联，各端检查归属、版本、幂等和活动写入，并发恢复不重复。若存在等价的原生归档校验加速，验证格式、内容、目录与错误处理后采用。导出预估与真实有效集对齐，实际下载和重试不削弱。

## 通过条件

先用失败样本锁定确定性问题，再跑针对性测试、契约、类型、跨层读取与真实页面回读。保持项目界面样式、有效操作、编辑确认、归属、持久化、完整列表、版本恢复和 Zod 校验。新增字段或读操作向后兼容，不能因优化让合法任务失败。保持原机器、并发和服务预算，不新增常驻任务、第三方依赖、额外模型调用或长期缓存。性能不成立或等价失败则单独回退该项。

整合交付执行 LED-047、LED-053、边界、语义、历史兼容及双端对照。取结果正确可操作为终点，另报整份收集、CPU 和内存。5,000 与 20,000 项完整读取争取 4 倍，500 版取号争取 20 倍。2 万首屏从原基准挑战百倍。按原调研的同机配对、样本数和区间要求判断百倍主张。保留慢样本、异常与不能验证项。使用隔离测试数据，不发布、不替换客户安装。

```frontend-journey-contract
{
  "schema": "frontend-journey-contract/v2",
  "task_id": "T-1505",
  "watched_paths": [
    "docs/features/t1505-delivery.md",
    "backend/src/application/queries/group-workspace.test.ts",
    "backend/src/application/queries/group-workspace.ts",
    "backend/src/modules/creative-canvas/creative-canvas.service.test.ts",
    "backend/src/modules/creative-canvas/creative-canvas.service.ts",
    "backend/src/modules/creative-canvas/creative-canvas.transport.ts",
    "backend/src/modules/production/material-export-native.test.ts",
    "backend/src/modules/production/material-export.test.ts",
    "backend/src/modules/production/material-export.ts",
    "backend/src/modules/production/production.contract.test.ts",
    "backend/src/modules/production/production.repository.ts",
    "backend/src/modules/production/production.service.test.ts",
    "backend/src/modules/production/production.service.ts",
    "backend/src/modules/production/production.transport.ts",
    "backend/src/modules/projects/projects.primary-asset.test.ts",
    "backend/src/modules/projects/projects.repository.ts",
    "backend/src/modules/projects/projects.service.ts",
    "contract/src/operations/creative-canvas.ts",
    "contract/src/operations/production.ts",
    "contract/src/resources/creative-canvas.ts",
    "frontend/src/app/(creator)/daily-report/page.tsx",
    "frontend/src/app/(creator)/publishing/page.tsx",
    "frontend/src/features/copilot/execution-task-card.test.tsx",
    "frontend/src/features/copilot/execution-task-card.tsx",
    "frontend/src/features/creative-canvas/canvas-editor.test.tsx",
    "frontend/src/features/creative-canvas/canvas-editor.tsx",
    "frontend/src/features/creative-canvas/canvas-task-views.ts",
    "frontend/src/features/creative-canvas/canvas-visual-groups.tsx",
    "frontend/src/features/production/production-workbench.test.tsx",
    "frontend/src/features/production/production-workbench.tsx",
    "frontend/src/features/production/use-production-delivery.ts",
    "frontend/src/features/publishing-center/publishing-center-page.tsx",
    "frontend/src/features/publishing-center/publishing-center-view-model.ts",
    "frontend/src/features/publishing-center/publishing-content-list.tsx",
    "frontend/src/features/publishing-center/publishing-group-scope.test.tsx",
    "frontend/src/features/publishing-center/publishing-group-scope.ts",
    "frontend/src/server/publishing-schedule-projection.test.ts",
    "frontend/src/server/publishing-schedule-projection.ts",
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
      "id": "publish",
      "test_id": "发布中心能查看计划和记录"
    },
    {
      "id": "daily",
      "test_id": "运营分析能查看日报和工作区"
    },
    {
      "id": "canvas",
      "test_id": "创作空间可打开并返回且无多余轮询"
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
    "发布记录",
    "运营分析",
    "创作空间"
  ],
  "coherence_groups": []
}
```
