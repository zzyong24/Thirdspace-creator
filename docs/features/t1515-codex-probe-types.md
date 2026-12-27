# 让直连检测兼容现有前端构建

[主任务](t1514-windows-account-routing.md) 的首个候选 `487494d90` 在 [Verify 生产构建](https://github.com/zzyong24/Thirdspace-creator/actions/runs/52104537052/job/161113070017) 报 TS2737。前端类型检查也会加载 worker 的源文件，它使用 ES2017 目标。独立 worker 编译可用的大整数语法会在这里失败。已取消[该轮打包](https://github.com/zzyong24/Thirdspace-creator/actions/runs/52104544565)，未交付。

本地完整前端类型检查还发现 Next 为环境类型添加了必填的 `NODE_ENV`，引发 `spawn` 重载错误和后续类型错误。只在 `ai-worker/src/execution/codex-direct-check.ts` 中更换大整数常量的构造方式，明确原生探针子进程的环境类型。仍然只传 `SYSTEMROOT`。保留每一项检查、128 KiB 上限、大整数文件标识精度、现有目标版本、构建和自动测试设置。无新增依赖、契约或配置变化。

```text
前端类型检查 → 引用执行器文件 → ES2017 能解析 → 运行时仍按大整数校验
```

[同次全量 worker 检查](https://github.com/zzyong24/Thirdspace-creator/actions/runs/52104537052/job/161113070593) 还发现 `ai-worker/src/execution/worker-runtime.test.ts` 的 V2 文字预检用例仍断言 5 个实参。该场景已预留、无图，必须逐项核对完整的 7 个实参，包含不省略自动技能指令与 `fresh-text` 用途。保留原调用次数、等待用户、凭据拒绝、结算和不进入模型的断言。在同目录 `codex-direct-check.test.ts` 增加大文件标识精度回归。

先在当前提交复现，再跑前端类型检查和带类型检查的生产构建、双端检测和装配测试、超时策略和边界回归。新候选重新执行 Verify、打包、安装与实机验证。旧计时按原提交封存，另列最终包回归，保留失败记录。
