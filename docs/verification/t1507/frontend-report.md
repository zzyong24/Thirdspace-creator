# T-1507 缩短模型首段有效回复等待

打开助手历史面板，核对输入草稿。进入账号定位并选择从零开始，核对预填文字、模型设置入口和发送按钮。此组交互没有向模型发起生成。实际发送计时在生产构建单独进行。

在提交 `8666f1fad` 上以独立数据库启动本机服务，通过 Ego Lite 操作。覆盖 1440×900、800×600、3440×1370，共 9 个检查点，每项检查路由忙碌状态、横向溢出和显示文字。项目验收命令逐项对照显示文字。未写入客户资料或发布到外部平台。

详见[界面回读](visible-copy.json)和[失败样例](red.txt)。性能和资源结论另见[双端对照](../t1502/results.html)，开发服务读回未计入生产耗时。

本页核验界面操作和实际显示内容。Windows 的 LED-053 中有一项 HyperFrames 命令行测试无法完成执行前隔离检查。快速只读对账还报告了范围外的 T-1434 官网历史回执摘要不符，以及看板大小和 T-1420 行长警告，详见[联合回归与限制](../t1502/regression.md)。

```frontend-validation
{
  "schema": "frontend-validation/v1",
  "task_id": "T-1507",
  "contract_path": "docs/features/t1507-response-time.md",
  "commit_sha": "8666f1fad0ce34ea55241677f683faa8ae763b50",
  "contract_sha": "2f5d32502c1c",
  "observed_at": "2026-12-26T18:50:47.096Z",
  "run": {
    "verify_key": "t1507-workflow:e2e",
    "command": "node docs/verification/t1502/verify-journey.mjs --task T-1507 --reuse",
    "exit_code": 0,
    "output_ref": "docs/verification/t1507/visible-copy.json"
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
        "id": "39a3af418c24",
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
      "evidence_ref": "docs/verification/t1507/visible-copy.json"
    },
    "journey": {
      "status": "pass",
      "evidence_ref": "docs/verification/t1507/assistant-journey.mjs"
    },
    "experience": {
      "status": "not-requested",
      "evidence_ref": "由真实页面执行和回读。没有用户体验签收或 Windows 原生窗口的人工验收。"
    }
  },
  "checks": [
    {
      "id": "engine",
      "test_id": "无凭据时打开助手，模型状态和输入区不被遮挡",
      "result": "pass",
      "evidence_ref": "docs/verification/t1507/visible-copy.json · 模型未配置提示"
    },
    {
      "id": "draft",
      "test_id": "输入中文，查看真实空历史，返回后仍能继续编辑",
      "result": "pass",
      "evidence_ref": "docs/verification/t1507/visible-copy.json · 打开历史后草稿保留"
    },
    {
      "id": "positioning",
      "test_id": "从零开始定位，核对预填并确认整段操作不产生聊天请求",
      "result": "pass",
      "evidence_ref": "docs/verification/t1507/visible-copy.json · 定位预填"
    }
  ],
  "coverage": [
    {
      "condition": "模型未配置提示",
      "result": "pass",
      "evidence_ref": "docs/verification/t1507/visible-copy.json · 模型未配置提示"
    },
    {
      "condition": "打开历史后草稿保留",
      "result": "pass",
      "evidence_ref": "docs/verification/t1507/visible-copy.json · 打开历史后草稿保留"
    },
    {
      "condition": "定位预填",
      "result": "pass",
      "evidence_ref": "docs/verification/t1507/visible-copy.json · 定位预填"
    }
  ],
  "visible_copy": {
    "artifact_path": "docs/verification/t1507/visible-copy.json",
    "artifact_sha256": "47c7cdafa75a7b24e06a8cef589d536972909720ec2f1fbc66cae4ec962cde65"
  },
  "tdd_red_ref": "docs/verification/t1507/red.txt",
  "open_defects": [],
  "status": "pass"
}
```
