# T-1508 Pi 助手同一步连续失败三轮后暂停

在空业务库配置本机受控 Pi 端点，每种尺寸通过实际聊天界面发送一次。每次先返回 3 次 429，核对暂停后刷新仍停在原轮。只点一次继续，收到正确答案。超宽屏在 15 秒冷却内确认了排队状态。逐次间隔与请求数见[服务回读](observation.json)。没有接入外部模型或客户数据。

在提交 `8666f1fad` 上以独立数据库启动本机服务，通过 Ego Lite 操作。覆盖 1440×900、800×600、3440×1370，共 9 个检查点，每项检查路由忙碌状态、横向溢出和显示文字。项目验收命令逐项对照显示文字。未写入客户资料或发布到外部平台。

详见[界面回读](visible-copy.json)和[失败样例](red.txt)。性能和资源结论另见[双端对照](../t1502/results.html)，开发服务读回未计入生产耗时。

本页核验界面操作和实际显示内容。Windows 的 LED-053 中有一项 HyperFrames 命令行测试无法完成执行前隔离检查。快速只读对账还报告了范围外的 T-1434 官网历史回执摘要不符，以及看板大小和 T-1420 行长警告，详见[联合回归与限制](../t1502/regression.md)。

```frontend-validation
{
  "schema": "frontend-validation/v1",
  "task_id": "T-1508",
  "contract_path": "docs/features/t1508-pi-retry-stop.md",
  "commit_sha": "8666f1fad0ce34ea55241677f683faa8ae763b50",
  "contract_sha": "81cc40125f42",
  "observed_at": "2026-12-26T18:46:56.083Z",
  "run": {
    "verify_key": "t1508-workflow:e2e",
    "command": "node docs/verification/t1502/verify-journey.mjs --task T-1508 --reuse",
    "exit_code": 0,
    "output_ref": "docs/verification/t1508/visible-copy.json"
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
        "id": "96ce60dd3846",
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
      "evidence_ref": "docs/verification/t1508/visible-copy.json"
    },
    "journey": {
      "status": "pass",
      "evidence_ref": "docs/verification/t1508/assistant-retry-journey.mjs"
    },
    "experience": {
      "status": "not-requested",
      "evidence_ref": "由真实页面执行和回读。没有用户体验签收或 Windows 原生窗口的人工验收。"
    }
  },
  "checks": [
    {
      "id": "hold",
      "test_id": "同一步第三轮失败，原会话显示暂停和可用的继续操作",
      "result": "pass",
      "evidence_ref": "docs/verification/t1508/visible-copy.json · 同一步第三轮失败后暂停"
    },
    {
      "id": "reload",
      "test_id": "刷新后仍能看到暂停提示，未产生额外生成或新用户消息",
      "result": "pass",
      "evidence_ref": "docs/verification/t1508/visible-copy.json · 刷新仍保留暂停和原问题"
    },
    {
      "id": "resume",
      "test_id": "在原任务继续一次，恢复有效回答，未重复提交问题",
      "result": "pass",
      "evidence_ref": "docs/verification/t1508/visible-copy.json · 手动继续后原对话收到有效回答"
    }
  ],
  "coverage": [
    {
      "condition": "同一步三轮失败后暂停",
      "result": "pass",
      "evidence_ref": "docs/verification/t1508/visible-copy.json · 同一步第三轮失败后暂停"
    },
    {
      "condition": "刷新保留停止提示",
      "result": "pass",
      "evidence_ref": "docs/verification/t1508/visible-copy.json · 刷新仍保留暂停和原问题"
    },
    {
      "condition": "手动继续原任务",
      "result": "pass",
      "evidence_ref": "docs/verification/t1508/visible-copy.json · 手动继续后原对话收到有效回答"
    }
  ],
  "visible_copy": {
    "artifact_path": "docs/verification/t1508/visible-copy.json",
    "artifact_sha256": "26c8b8e0577a248e18d6842b1f92c0fd925d8a7f699911313b16b668904c320d"
  },
  "tdd_red_ref": "docs/verification/t1508/red.txt",
  "open_defects": [],
  "status": "pass"
}
```
