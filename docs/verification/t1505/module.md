# T-1505 模块验证记录

2026-12-26，macOS，Node 25.9.0，Vitest 4.1.8，起点 `5f620dedf`。各次测试均单进程调度，使用测试替身、内存库和合成文件，未连接客户系统、未渲染、未发布。

## 修复前复现

| 本机时间 | 用例与现象 |
| --- | --- |
| 11:42、11:43 | 三次同值并发恢复返回三个更新时间。无权资产也未被拒绝。 |
| 11:46:21 | 任务切换后旧回调仍收到回复。已关联的历史成片重复 PATCH 两次。 |
| 11:48:47 | 发布趋势没按筛选限制数据源，轻量工作区读取空对象报错，日历只读第一页。 |
| 11:51:02、11:51:56 | 归档两条目调用内置 CRC 零次。缺少只读估算服务和重试链接，跨页估算失败。 |
| 11:55:39、11:56:07 | 原列表无可选任务摘要。取消历史多次读取详情，跨窗变化或撤权后可能保留旧结果。 |
| 12:00:54 | 慢读取中聚焦丢失终态，首次导出新建产出后丢失下载链接。两例于 12:01:26 回归通过。 |

## 回归

工作区根目录运行以下命令。完整集和筛选集有交叉，不能相加计算测试数。

```sh
(cd frontend && node ./node_modules/vitest/vitest.mjs run src/features/creative-canvas/canvas-editor.test.tsx --maxWorkers=1)
(cd frontend && node ./node_modules/vitest/vitest.mjs run src/features/copilot/execution-task-card.test.tsx src/features/production/production-workbench.test.tsx src/server/publishing-schedule-projection.test.ts src/features/publishing-center/publishing-group-scope.test.tsx src/features/daily-report/default-report-range.test.ts src/server/material-export-pagination.test.ts src/features/creative-canvas/canvas-material-picker.test.tsx --maxWorkers=1)
(cd backend && node ./node_modules/vitest/vitest.mjs run src/modules/production/material-export.test.ts src/modules/production/material-export-native.test.ts src/modules/production/production.service.test.ts --maxWorkers=1)
(cd backend && node ./node_modules/vitest/vitest.mjs run src/modules/creative-canvas/creative-canvas.service.test.ts --maxWorkers=1)
(cd backend && node ./node_modules/vitest/vitest.mjs run src/modules/production/material-export.test.ts src/modules/production/material-export-native.test.ts src/modules/production/production.service.test.ts src/modules/creative-canvas/creative-canvas.service.test.ts src/modules/projects/projects.primary-asset.test.ts -t '同一资产并发|任务列表按需|素材|导出|估算|内置 CRC|未知大小|crc32|buildStoreZip|aggregateMaterialExport|exportMaterials' --maxWorkers=1)
git diff --check
```

- 12:03:58 画布 54/54。100 条取消历史只发一次列表请求，详情与文件请求均为零，真实旧协议保留按需请求。另验 41 条历史、暂停与人工核对、受限访问和重入。
- 12:04:11 其余七个前端文件 80/80。历史恢复只读一次执行任务，同值 PATCH 为零。JSDOM 不支持真实导航，只验证下载链接、文件名及重试入口。
- 11:52:34 素材包及制作服务 37/37。105 条关联的 104 个独立资产分 100、4 两批，估算 102 份共 306 字节，与实际 ZIP 中素材目录一致。另有两项归档和一项缺失。未计入说明与目录开销。
- 11:56:50 画布服务 26 项通过，1 项依赖专用 PostgreSQL 锁观察环境跳过。12:01:54 后端筛选 26 项通过，39 项未运行。覆盖新端点经真实合同客户端和 transport、项目拒绝访问、三次并发恢复只产生一次活动和一次页面版本变化、写活动冲突后事务回滚。
- 变更前后按同一 ESLint 配置逐文件对比，前端原 25 条错误，当前 16 条，均来自原文件同一规则和行内容。未宣称整仓全绿。

## 集成边界

工作区查询、北京时间末日、资产归属和批量元数据需组合根及共享查询接线。11:49:37 组页面路由测试的旧日报断言仍预期调用总览，实为零次，合并时更新为轻量端点并复核。测试时共享的四个操作登记文件由主线装配。上述结果只证明模块行为，双端实际耗时、资源、浏览器、共享接线和全仓检查独立验收。
