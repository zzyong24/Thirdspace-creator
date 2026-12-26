# T-1505 精简发布与创作空间的重复工作

从非空的发布计划切换到发布记录，检查运营分析能区分尚未采集和真实零值。打开创作空间，观察空画布无多余的任务查询，再返回画布库。

在提交 `8666f1fad` 上以独立数据库启动本机服务，通过 Ego Lite 操作。覆盖 1440×900、800×600、3440×1370，共 9 个检查点，每项检查路由忙碌状态、横向溢出和显示文字。项目验收命令逐项对照显示文字。未写入客户资料或发布到外部平台。

详见[界面回读](visible-copy.json)和[失败样例](red.txt)。性能和资源结论另见[双端对照](../t1502/results.html)，开发服务读回未计入生产耗时。

本页核验界面操作和实际显示内容。Windows 的 LED-053 中有一项 HyperFrames 命令行测试无法完成执行前隔离检查。快速只读对账还报告了范围外的 T-1434 官网历史回执摘要不符，以及看板大小和 T-1420 行长警告，详见[联合回归与限制](../t1502/regression.md)。

```frontend-validation
{
  "schema": "frontend-validation/v1",
  "task_id": "T-1505",
  "contract_path": "docs/features/t1505-delivery.md",
  "commit_sha": "8666f1fad0ce34ea55241677f683faa8ae763b50",
  "contract_sha": "4637311d5b65",
  "observed_at": "2026-12-26T18:53:43.573Z",
  "run": {
    "verify_key": "t1505-workflow:e2e",
    "command": "node docs/verification/t1502/verify-journey.mjs --task T-1505 --reuse",
    "exit_code": 0,
    "output_ref": "docs/verification/t1505/visible-copy.json"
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
        "id": "e951994b26bd",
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
      "evidence_ref": "docs/verification/t1505/visible-copy.json"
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
      "id": "publish",
      "test_id": "发布中心能查看计划和记录",
      "result": "pass",
      "evidence_ref": "docs/verification/t1505/visible-copy.json · 非空排期与发布记录"
    },
    {
      "id": "daily",
      "test_id": "运营分析能查看日报和工作区",
      "result": "pass",
      "evidence_ref": "docs/verification/t1505/visible-copy.json · 运营分析区分未采集和真实零值"
    },
    {
      "id": "canvas",
      "test_id": "创作空间可打开并返回且无多余轮询",
      "result": "pass",
      "evidence_ref": "docs/verification/t1505/visible-copy.json · 创作空间空闲停查并返回"
    }
  ],
  "coverage": [
    {
      "condition": "发布记录",
      "result": "pass",
      "evidence_ref": "docs/verification/t1505/visible-copy.json · 非空排期与发布记录"
    },
    {
      "condition": "运营分析",
      "result": "pass",
      "evidence_ref": "docs/verification/t1505/visible-copy.json · 运营分析区分未采集和真实零值"
    },
    {
      "condition": "创作空间",
      "result": "pass",
      "evidence_ref": "docs/verification/t1505/visible-copy.json · 创作空间空闲停查并返回"
    }
  ],
  "visible_copy": {
    "artifact_path": "docs/verification/t1505/visible-copy.json",
    "artifact_sha256": "01a9907c28bd9348139ad8075305524bd2f7a0a5dc43ea2346d465da81c5724d"
  },
  "tdd_red_ref": "docs/verification/t1505/red.txt",
  "open_defects": [],
  "status": "pass"
}
```
