# T-1507 缩短模型首段有效回复等待

从助手进入历史面板并保留草稿。核对未配置模型时的提示和定位页的预填输入。首段计时由独立的受控模型实验提供。

本轮使用 Mac 的 Ego Lite、独立数据目录和提交 `a39187796`。共核对 9 个[页面状态](visible-copy.json)。[运行记录](observation.json)保存采集时间、浏览器版本和已脱敏的账号组标识。T-1540 调整了 Codex 状态排队测试，本次只重验界面操作，未发起模型请求。原有计时和原生验收记录保留。

```frontend-validation
{
  "schema": "frontend-validation/v1",
  "task_id": "T-1507",
  "contract_path": "docs/features/t1507-response-time.md",
  "commit_sha": "a391877962354d461f427137c873a2cced58e61b",
  "contract_sha": "2f5d32502c1c",
  "observed_at": "2026-12-28T11:02:32.888Z",
  "run": {
    "verify_key": "t1507-workflow:e2e",
    "command": "node docs/verification/t1502/verify-journey.mjs --task T-1507 --reuse",
    "exit_code": 0,
    "output_ref": "docs/verification/t1507/visible-copy.json"
  },
  "environment": {
    "surface": "desktop-web",
    "runtime": "Ego Lite · Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/160.0.0.0 Safari/537.36",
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
        "id": "0f43f1b9b917",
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
      "evidence_ref": "docs/verification/t1507/visible-copy.json"
    },
    "journey": {
      "status": "pass",
      "evidence_ref": "docs/verification/t1507/assistant-journey.mjs"
    },
    "experience": {
      "status": "not-requested",
      "evidence_ref": "本次记录来自独立数据库和 Mac Ego Lite。未在客户原机人工验收。"
    }
  },
  "checks": [
    {
      "id": "engine",
      "test_id": "无凭据时打开助手，模型状态和输入区不被遮挡",
      "result": "pass",
      "evidence_ref": "docs/verification/t1507/visible-copy.json · 模型未配置提示 1440"
    },
    {
      "id": "draft",
      "test_id": "输入中文，查看真实空历史，返回后仍能继续编辑",
      "result": "pass",
      "evidence_ref": "docs/verification/t1507/visible-copy.json · 打开历史后草稿保留 1440"
    },
    {
      "id": "positioning",
      "test_id": "从零开始定位，核对预填并确认整段操作不产生聊天请求",
      "result": "pass",
      "evidence_ref": "docs/verification/t1507/visible-copy.json · 定位预填 1440"
    }
  ],
  "coverage": [
    {
      "condition": "模型未配置提示",
      "result": "pass",
      "evidence_ref": "docs/verification/t1507/visible-copy.json · 模型未配置提示 1440、模型未配置提示 800、模型未配置提示 3440"
    },
    {
      "condition": "打开历史后草稿保留",
      "result": "pass",
      "evidence_ref": "docs/verification/t1507/visible-copy.json · 打开历史后草稿保留 1440、打开历史后草稿保留 800、打开历史后草稿保留 3440"
    },
    {
      "condition": "定位预填",
      "result": "pass",
      "evidence_ref": "docs/verification/t1507/visible-copy.json · 定位预填 1440、定位预填 800、定位预填 3440"
    }
  ],
  "visible_copy": {
    "artifact_path": "docs/verification/t1507/visible-copy.json",
    "artifact_sha256": "144648ba509bed8e33f0e88735fd68d316a3796f1e26d2afc1aaa1de2ffcd6aa"
  },
  "tdd_red_ref": "docs/verification/t1507/red.txt",
  "open_defects": [],
  "status": "pass"
}
```
