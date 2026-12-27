# T-1508 Pi 助手同一步连续失败三轮后暂停

使用正式设置和聊天界面，在空业务库配置本机受控 Pi 上游。核对同一步三轮失败后暂停，刷新保留原问题和继续入口，用户手动继续后在原对话收到回答。[逐次请求数](observation.json)仅反映本机受控场景。

本轮使用 Mac 的 Ego Lite、独立数据目录和提交 `f2ec1cbaf`。共核对 9 个[页面状态](visible-copy.json)。[运行记录](observation.json)保存采集时间、浏览器版本和已脱敏的账号组标识。旧版打包、计时与原生客户端结论不随本次复验更新。

```frontend-validation
{
  "schema": "frontend-validation/v1",
  "task_id": "T-1508",
  "contract_path": "docs/features/t1508-pi-retry-stop.md",
  "commit_sha": "f2ec1cbaf13d63031aafcd62491d02120e53c42b",
  "contract_sha": "81cc40125f42",
  "observed_at": "2026-12-27T16:49:57.925Z",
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
        "id": "791ee713dbc0",
        "role": "由本次独立数据库写入、页面重新读取的账号组，标识已脱敏"
      }
    ]
  },
  "levels": {
    "logic": {
      "status": "pass",
      "evidence_ref": "docs/verification/t1517/regression.md"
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
      "evidence_ref": "本次记录来自独立数据库和 Mac Ego Lite。未在客户原机人工验收。"
    }
  },
  "checks": [
    {
      "id": "hold",
      "test_id": "同一步第三轮失败，原会话显示暂停和可用的继续操作",
      "result": "pass",
      "evidence_ref": "docs/verification/t1508/visible-copy.json · 同一步第三轮失败后暂停 1440"
    },
    {
      "id": "reload",
      "test_id": "刷新后仍能看到暂停提示，未产生额外生成或新用户消息",
      "result": "pass",
      "evidence_ref": "docs/verification/t1508/visible-copy.json · 刷新仍保留暂停和原问题 1440"
    },
    {
      "id": "resume",
      "test_id": "在原任务继续一次，恢复有效回答，未重复提交问题",
      "result": "pass",
      "evidence_ref": "docs/verification/t1508/visible-copy.json · 手动继续后原对话收到有效回答 1440"
    }
  ],
  "coverage": [
    {
      "condition": "同一步三轮失败后暂停",
      "result": "pass",
      "evidence_ref": "docs/verification/t1508/visible-copy.json · 同一步第三轮失败后暂停 1440、同一步第三轮失败后暂停 800、同一步第三轮失败后暂停 3440"
    },
    {
      "condition": "刷新保留停止提示",
      "result": "pass",
      "evidence_ref": "docs/verification/t1508/visible-copy.json · 刷新仍保留暂停和原问题 1440、刷新仍保留暂停和原问题 800、刷新仍保留暂停和原问题 3440"
    },
    {
      "condition": "手动继续原任务",
      "result": "pass",
      "evidence_ref": "docs/verification/t1508/visible-copy.json · 手动继续后原对话收到有效回答 1440、手动继续后原对话收到有效回答 800、手动继续后原对话收到有效回答 3440"
    }
  ],
  "visible_copy": {
    "artifact_path": "docs/verification/t1508/visible-copy.json",
    "artifact_sha256": "8e83a8905ea3c3178b78adf0a6e635f007067c9df052c29e5005b7ec6ff23b1b"
  },
  "tdd_red_ref": "docs/verification/t1508/red.txt",
  "open_defects": [],
  "status": "pass"
}
```
