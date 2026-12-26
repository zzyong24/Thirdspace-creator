# 素材分页、项目归属与全流程性能验收

2026-12-26 · T-1502 · 依据 [T-1501 调研](../research/t1501-interaction-performance.md) 与用户确认，直接实施并交付 Mac 和 Windows 实际对照。

## 目标和不变条件

按权限分页和取当前页，修正失效链接、更新排序与平台，联合 T-1503 至 T-1505 复测双端。

- 素材原列表保留所有调用方。将归属、共享、状态与准确排序放在分页前，复用同一次服务读取中已核对的文件，回填后以新值为准。旧游标、标签、归档、视频和混合类型需保持原结果。项目关联先限定再分页，保留空项目。新增兼容的画廊读取，按同一授权与读取版本返回完整统计、项目范围、当前页和所需详情。保持描述、标签、大小写、使用关系、归档恢复、导出及全部入口，深页有返回、当前位置和跳页。权限失效清空旧内容。合规旧版有安全读取路径时保留，不通过提前放弃或错误降级实现提速。
- 统一项目布局和正文对 ID、历史标题的解析。拒绝访问与暂时失败不走标题猜测，重复页、无进展和切组须终止。保留第 101 个以上项目和旧全量接口，同名不能误选。最近更新基于更新时间和稳定次序，目标平台用真实值。指标排序检查所属作品与快照的完整口径，保留未采集与真实零值。
- 集成 T-1503、T-1504、T-1505，检查正式构建导航等待、模块开销及资源。只在证据支持时隔离慢面板或延迟加载隐藏能力，保留离开保护、可访问性和入口，避免增加预取或常驻工作。原助手的结构化输出、重试和恢复预算不放宽。

## 测试数据保护

存储设置测试的迁移端口与用户目录都要隔离。验证根目录时保留原始路径的系统目录语义，探测写权限只清理本次独占创建的文件。粗剪旅程在写入前只读核对本轮媒体根，继承旧库、链接或跨盘路径均不能触发真实目录迁移。

## 通过条件

先用失败样本锁定确定性问题，再跑针对性测试、契约、类型、跨层读取与真实页面回读。保持项目界面样式、有效操作、编辑确认、归属、持久化、完整列表、版本恢复和 Zod 校验。新增字段或读操作向后兼容，不能因优化让合法任务失败。保持原机器、并发和服务预算，不新增常驻任务、第三方依赖、额外模型调用或长期缓存。性能不成立或等价失败则单独回退该项。

整合交付执行 LED-047、LED-053、边界、语义、历史兼容及双端对照。取结果正确可操作为终点，另报整份收集、CPU 和内存。5,000 与 20,000 项完整读取争取 4 倍，500 版取号争取 20 倍。2 万首屏从原基准挑战百倍。按原调研的同机配对、样本数和区间要求判断百倍主张。保留慢样本、异常与不能验证项。使用隔离测试数据，不发布、不替换客户安装。

```frontend-journey-contract
{
  "schema": "frontend-journey-contract/v2",
  "task_id": "T-1502",
  "watched_paths": [
    "docs/features/t1502-library.md",
    "backend/src/application/queries/project-list-covers.test.ts",
    "backend/src/application/queries/project-list-covers.ts",
    "backend/src/application/queries/project-list.test.ts",
    "backend/src/application/queries/project-list.ts",
    "backend/src/modules/analytics/analytics.repository.integration.test.ts",
    "backend/src/modules/analytics/analytics.repository.ts",
    "backend/src/modules/analytics/analytics.service.ts",
    "backend/src/modules/assets/assets-first-version.integration.test.ts",
    "backend/src/modules/assets/assets-gallery.integration.test.ts",
    "backend/src/modules/assets/assets-gallery.ts",
    "backend/src/modules/assets/assets.backfill-ownership.test.ts",
    "backend/src/modules/assets/assets.contract.test.ts",
    "backend/src/modules/assets/assets.repository.ts",
    "backend/src/modules/assets/assets.service.ts",
    "backend/src/modules/assets/assets.transport.ts",
    "backend/src/modules/material-links/material-links.repository.ts",
    "backend/src/modules/material-links/workspace-parent-write.integration.test.ts",
    "backend/src/modules/projects/projects.contract.test.ts",
    "backend/src/modules/projects/projects.transport.ts",
    "contract/src/cli-policy.ts",
    "contract/src/index.ts",
    "contract/src/observability-registry.json",
    "contract/src/observability.ts",
    "contract/src/operations/assets.ts",
    "contract/src/operations/projects.ts",
    "contract/src/pages/group-workspace.ts",
    "contract/src/resources/assets.ts",
    "contract/src/workspace-operation-scope.ts",
    "contract/tests/endpoint-bootstrap.test.mjs",
    "contract/tests/modules/assets.test.ts",
    "contract/tests/registry.test.ts",
    "frontend/src/app/(creator)/assets/page.tsx",
    "frontend/src/app/(creator)/layout.tsx",
    "frontend/src/app/(creator)/navigation-loading.tsx",
    "frontend/src/app/(creator)/projects/[projectId]/layout.test.tsx",
    "frontend/src/app/(creator)/projects/[projectId]/layout.tsx",
    "frontend/src/app/(creator)/projects/[projectId]/page.tsx",
    "frontend/src/app/(creator)/projects/[projectId]/review/page.tsx",
    "frontend/src/app/(creator)/projects/page.tsx",
    "frontend/src/app/(creator)/template.tsx",
    "frontend/src/components/resources/asset-card.tsx",
    "frontend/src/components/resources/asset-detail-panel.tsx",
    "frontend/src/components/resources/asset-thumbnail.tsx",
    "frontend/src/components/resources/types.ts",
    "frontend/src/components/shell/app-shell.tsx",
    "frontend/src/components/shell/header-global-search.test.tsx",
    "frontend/src/components/shell/header-global-search.tsx",
    "frontend/src/components/shell/primary-navigation-boundary.test.tsx",
    "frontend/src/components/shell/primary-navigation-boundary.tsx",
    "frontend/src/components/shell/use-primary-navigation.test.tsx",
    "frontend/src/components/shell/use-primary-navigation.ts",
    "frontend/src/features/assets/assets-data.test.ts",
    "frontend/src/features/assets/assets-data.ts",
    "frontend/src/features/assets/assets-gallery.ts",
    "frontend/src/features/assets/assets-interactive-region.test.tsx",
    "frontend/src/features/assets/assets-interactive-region.tsx",
    "frontend/src/features/assets/assets-page.test.tsx",
    "frontend/src/features/assets/assets-page.tsx",
    "frontend/src/features/assets/assets-sort.test.ts",
    "frontend/src/features/assets/assets-sort.ts",
    "frontend/src/features/assets/assets-toolbar-search.tsx",
    "frontend/src/features/copilot/chat-script-draft-card.test.tsx",
    "frontend/src/features/copilot/chat-script-draft-card.tsx",
    "frontend/src/features/draft-workbench/blind-predict-row.test.tsx",
    "frontend/src/features/group-workspace/group-page-routing.test.tsx",
    "frontend/src/features/group-workspace/platform-metrics.ts",
    "frontend/src/features/projects/project-list-data.test.ts",
    "frontend/src/features/projects/project-list-data.ts",
    "frontend/src/features/projects/project-output-home.tsx",
    "frontend/src/features/projects/project-route-data.test.ts",
    "frontend/src/features/projects/project-route-data.ts",
    "frontend/src/features/projects/project-title-choices.tsx",
    "frontend/src/features/projects/projects-page.test.tsx",
    "frontend/src/features/projects/projects-page.tsx",
    "frontend/src/features/projects/projects-toolbar.tsx",
    "frontend/src/features/projects/quick-create-work.test.tsx",
    "frontend/src/features/projects/quick-create-work.tsx",
    "frontend/src/features/projects/read-all-projects.test.ts",
    "frontend/src/features/projects/read-all-projects.ts",
    "frontend/src/features/topics/topics-interactions.test.tsx",
    "frontend/src/features/topics/topics-interactive-region.tsx",
    "frontend/src/fixtures/selectors/assets.ts",
    "frontend/src/fixtures/selectors/index.ts",
    "frontend/src/lib/contract-client-owner.test.ts",
    "frontend/src/lib/contract-client.server.ts",
    "frontend/src/server/persistence-client.ts",
    "frontend/src/types/view-models.ts",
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
      "id": "gallery",
      "test_id": "打开素材库，检索并核对选中详情"
    },
    {
      "id": "pages",
      "test_id": "翻页和项目范围保持正确，能返回原页"
    },
    {
      "id": "projects",
      "test_id": "更新的项目和真实平台一致，旧链接有界结束"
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
    "当前项目",
    "检索",
    "多页"
  ],
  "coherence_groups": []
}
```
