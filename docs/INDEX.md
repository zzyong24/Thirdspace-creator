# CreatorOS 文档导航

## 开发入口

- 从[项目规则](../AGENTS.md)进入，按[任务看板](../BACKLOG.md)的具体任务查阅 SPEC 和验收记录。[开发指引](development/README.md)列出本地启动与检查方法。
- [产品定位](产品定位.md)界定产品方向。[功能规格](features/)保存现行功能的范围及验证要求。[阶段清单](../orchestrator/ARTIFACT_MANIFEST.yaml)记录阶段和检查要求。
- [系统架构](../orchestrator/SYSTEM_ARCHITECTURE.md)说明服务之间的调用边界。第 4 节的 308 条违规是 2026 年 6 月 29 日的历史基线。在仓库根目录运行 `node orchestrator/process/boundary-scan.mjs` 查看当前结果。[验证记录](verification/)按任务保存测试方法和适用版本。

## 核查 / 对齐

- **[product-audit/](product-audit/)** —— 产品与实现对齐核查。见 [product-audit/INDEX.md](product-audit/INDEX.md)、[product-audit/ALIGNMENT.md](product-audit/ALIGNMENT.md)。

## 产品 / 工作流

- [CreatorOS-产品评审与工作流重设计.md](CreatorOS-产品评审与工作流重设计.md)
- [CreatorOS-七步整合设计.md](CreatorOS-七步整合设计.md)
- [CreatorOS-module-and-workflow-map.md](CreatorOS-module-and-workflow-map.md) —— 功能模块与端到端链路地图。

## 使用 / 配置指南

- [CreatorOS-新用户0到1标杆路线.md](CreatorOS-新用户0到1标杆路线.md) —— 新用户完整产品使用手册：讲清工作区逻辑、全功能入口、逐步操作、状态判断、异常恢复和 83 个配图位(T-528/T-540)。
- [model-configuration-guide.md](model-configuration-guide.md) —— 模型配置教程(用户向)。
- [desktop-activation-guide.md](desktop-activation-guide.md) —— 桌面激活授权接入指南(T-147 P5)。
- [all-skill-prompts.md](all-skill-prompts.md) —— 全部内置提示词(skill 模板)导出快照。

## 数据 / 存储 / 运行时(历史设计,以现行 SPEC + 代码为准)

- [CreatorOS-data-model.md](CreatorOS-data-model.md) —— 数据地图:现状、全链路与修复后目标。
- [CreatorOS-运行时协同设计.md](CreatorOS-运行时协同设计.md) —— 运行时协同设计(历史稿)。

## 桌面端 / 部署 / 变更

- [desktop-architecture-rfc.md](desktop-architecture-rfc.md) —— 桌面端架构 RFC(另见 specs/2026-07-05-desktop-app-architecture-overview.md)。
- [DEPLOYMENT.md](DEPLOYMENT.md) —— 部署说明。
- [桌面构建、发布与更新](RELEASING.md)
- [客户端与数据保护历史设计](PROTECTION.md)

## 查找旧记录

- [已归档任务](../BACKLOG-archive.md)与[旧版规格索引](superpowers/specs/INDEX.md)可用于追溯历史决定。旧审查结果见[审核台账](superpowers/specs/REVIEW_LEDGER.md)。
- [历史资料索引](archive/README.md)收录早期页面计划、旧发行手册和项目快照。更早的执行拆解见[历史计划](superpowers/plans/)。

## 工程笔记 / 调研 / 交接 / 安全 / 素材(子目录)

- **[engineering-notes/](engineering-notes/)** —— 实施踩坑册([pitfalls.md](engineering-notes/pitfalls.md))+ 基建配置(CDN 等)。
- **[research/](research/)** —— 调研归档(盘点/对比/核查/源码蒸馏,按 `YYYY-MM-DD-<topic>-research.md` 命名)。
- **[tasks/](tasks/)** —— 任务详情长文(如 [T484.md](tasks/T484.md)、[T510.md](tasks/T510.md))+ 落地交接单。
- **[handoffs/](handoffs/)** —— 跨会话/跨仓交接单。
- **[security/](security/)** —— 安全审计(白盒桌面安全审计等)。
- **[marketing/](marketing/)** —— 营销物料(产品介绍视频 brief / 口播稿)。
- **[licenses/](licenses/)** —— 第三方依赖许可证留存(如 HyperFrames Apache-2.0)。
- **[assets/](assets/)** —— 文档配图与可交互 HTML(orchestrator 地图/环图、贡献活跃度 SVG)。

---

新增任务时，请在[看板](../BACKLOG.md)中链接任务对应的 SPEC。新增通用开发入口时再更新这份索引。
