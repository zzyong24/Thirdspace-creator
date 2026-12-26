# T-1504 让检索、雷达与知识库保持最新选择

打开正文命中的知识库条目，再切换账号组检查旧组文件夹和选中项是否清理。在内容雷达输入检索条件并立即选择排序，核对最后一次选择和结果。

在提交 `8666f1fad` 上以独立数据库启动本机服务，通过 Ego Lite 操作。覆盖 1440×900、800×600、3440×1370，共 9 个检查点，每项检查路由忙碌状态、横向溢出和显示文字。项目验收命令逐项对照显示文字。未写入客户资料或发布到外部平台。

详见[界面回读](visible-copy.json)和[失败样例](red.txt)。性能和资源结论另见[双端对照](../t1502/results.html)，开发服务读回未计入生产耗时。

本页核验界面操作和实际显示内容。Windows 的 LED-053 中有一项 HyperFrames 命令行测试无法完成执行前隔离检查。快速只读对账还报告了范围外的 T-1434 官网历史回执摘要不符，以及看板大小和 T-1420 行长警告，详见[联合回归与限制](../t1502/regression.md)。

```frontend-validation
{
  "schema": "frontend-validation/v1",
  "task_id": "T-1504",
  "contract_path": "docs/features/t1504-discovery.md",
  "commit_sha": "8666f1fad0ce34ea55241677f683faa8ae763b50",
  "contract_sha": "92087d3497ea",
  "observed_at": "2026-12-26T18:52:48.351Z",
  "run": {
    "verify_key": "t1504-workflow:e2e",
    "command": "node docs/verification/t1502/verify-journey.mjs --task T-1504 --reuse",
    "exit_code": 0,
    "output_ref": "docs/verification/t1504/visible-copy.json"
  },
  "environment": {
    "surface": "desktop-web",
    "runtime": "Ego Lite · Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36",
    "viewports": [
      {
        "width": 1440,
        "height": 900,
        "result": "pass"
      },
      {
        "width": 800,
        "height": 600,
        "result": "pass"
      },
      {
        "width": 3440,
        "height": 1370,
        "result": "pass"
      }
    ]
  },
  "data": {
    "mode": "non-fixture",
    "witnesses": [
      {
        "id": "755578bd79cb",
        "role": "由本次独立数据库写入、页面重新读取的账号组，标识已脱敏"
      }
    ]
  },
  "levels": {
    "logic": {
      "status": "pass",
      "evidence_ref": "docs/verification/t1502/regression.md"
    },
    "surface": {
      "status": "pass",
      "evidence_ref": "docs/verification/t1504/visible-copy.json"
    },
    "journey": {
      "status": "pass",
      "evidence_ref": "docs/verification/t1502/workflow-journey.mjs"
    },
    "experience": {
      "status": "not-requested",
      "evidence_ref": "由真实页面执行和回读。没有用户体验签收或 Windows 原生窗口的人工验收。"
    }
  },
  "checks": [
    {
      "id": "query",
      "test_id": "正文命中能打开对应资料",
      "result": "pass",
      "evidence_ref": "docs/verification/t1504/visible-copy.json · 正文命中直达对应资料"
    },
    {
      "id": "scope",
      "test_id": "切组后资料计数、筛选与归属一致",
      "result": "pass",
      "evidence_ref": "docs/verification/t1504/visible-copy.json · 切组后清理原文件夹和选中项"
    },
    {
      "id": "latest",
      "test_id": "输入后快速选排序，最终保留最新意图",
      "result": "pass",
      "evidence_ref": "docs/verification/t1504/visible-copy.json · 输入后快速选择排序"
    }
  ],
  "coverage": [
    {
      "condition": "正文命中",
      "result": "pass",
      "evidence_ref": "docs/verification/t1504/visible-copy.json · 正文命中直达对应资料"
    },
    {
      "condition": "切组",
      "result": "pass",
      "evidence_ref": "docs/verification/t1504/visible-copy.json · 切组后清理原文件夹和选中项"
    },
    {
      "condition": "快速选择",
      "result": "pass",
      "evidence_ref": "docs/verification/t1504/visible-copy.json · 输入后快速选择排序"
    }
  ],
  "visible_copy": {
    "artifact_path": "docs/verification/t1504/visible-copy.json",
    "artifact_sha256": "4e6c255bbf93cb4d013bdabe62a0a39b9f270a8d5f7f90fafc4a19e7340e55a6"
  },
  "tdd_red_ref": "docs/verification/t1504/red.txt",
  "open_defects": [],
  "status": "pass"
}
```
