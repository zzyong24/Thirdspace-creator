# 让检索、雷达与知识库保持最新选择

2026-12-26 · T-1504 · 依据 [T-1501 调研](../research/t1501-interaction-performance.md) 与用户确认，直接实施并交付 Mac 和 Windows 实际对照。

## 目标和不变条件

修正切组与筛选竞态，命中直达、减少分面、目录统计和雷达读取开销。

- 知识库一趟统计分类和文件夹，切组清掉旧组专属筛选和选中项，保留文字查询及前后退。字面 all 可搜索。全文命中经归属复核直达目标，更多只展开同一搜索范围，支持正文命中、同名、撤权、归档。减少同一次搜索的分面查询与列投影，保持历史与结果顺序。
- 雷达合并输入与选择的最新意图，取消旧定时器，核对完整条件再接收回包，保护清空切组、详情和选择。缩窄候选及指标读取，提前终止空集，先处理逐字稿、来源、指标排序等相关条件再分页。覆盖同时间、缺失指标、隐藏来源和跨页。

## 通过条件

先用失败样本锁定确定性问题，再跑针对性测试、契约、类型、跨层读取与真实页面回读。保持项目界面样式、有效操作、编辑确认、归属、持久化、完整列表、版本恢复和 Zod 校验。新增字段或读操作向后兼容，不能因优化让合法任务失败。保持原机器、并发和服务预算，不新增常驻任务、第三方依赖、额外模型调用或长期缓存。性能不成立或等价失败则单独回退该项。

整合交付执行 LED-047、LED-053、边界、语义、历史兼容及双端对照。取结果正确可操作为终点，另报整份收集、CPU 和内存。5,000 与 20,000 项完整读取争取 4 倍，500 版取号争取 20 倍。2 万首屏从原基准挑战百倍。按原调研的同机配对、样本数和区间要求判断百倍主张。保留慢样本、异常与不能验证项。使用隔离测试数据，不发布、不替换客户安装。

```frontend-journey-contract
{
  "schema": "frontend-journey-contract/v2",
  "task_id": "T-1504",
  "watched_paths": [
    "docs/features/t1504-discovery.md",
    "backend/src/application/search-bootstrap.test.ts",
    "backend/src/application/search-bootstrap.ts",
    "backend/src/modules/intelligence/intelligence-item-list.ts",
    "backend/src/modules/intelligence/intelligence.service.test.ts",
    "backend/src/modules/intelligence/intelligence.service.ts",
    "backend/src/modules/query-services/query-services.service.ts",
    "backend/src/modules/query-services/query-services.transport.ts",
    "backend/src/modules/search/global-search.integration.test.ts",
    "backend/src/modules/search/search.repository.ts",
    "backend/src/modules/search/search.seed.test.ts",
    "backend/src/modules/search/search.seed.ts",
    "contract/src/operations/pages.ts",
    "contract/src/pages/global-search.ts",
    "frontend/src/app/(creator)/search/page.tsx",
    "frontend/src/components/shell/account-switcher.test.tsx",
    "frontend/src/components/shell/account-switcher.tsx",
    "frontend/src/features/intelligence/intelligence-workbench.test.tsx",
    "frontend/src/features/intelligence/intelligence-workbench.tsx",
    "frontend/src/features/intelligence/use-radar-items.ts",
    "frontend/src/features/intelligence/use-transcript-refresh.ts",
    "frontend/src/features/knowledge/knowledge-library-data.test.ts",
    "frontend/src/features/knowledge/knowledge-library-data.ts",
    "frontend/src/features/knowledge/knowledge-library.test.tsx",
    "frontend/src/features/knowledge/knowledge-library.tsx",
    "frontend/src/features/search/result-type-tabs.tsx",
    "frontend/src/features/search/search-facets-panel.tsx",
    "frontend/src/features/search/search-navigation.test.tsx",
    "frontend/src/features/search/search-page.tsx",
    "frontend/src/features/search/search-view-model.ts",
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
      "id": "query",
      "test_id": "正文命中能打开对应资料"
    },
    {
      "id": "scope",
      "test_id": "切组后资料计数、筛选与归属一致"
    },
    {
      "id": "latest",
      "test_id": "输入后快速选排序，最终保留最新意图"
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
    "正文命中",
    "切组",
    "快速选择"
  ],
  "coherence_groups": []
}
```
