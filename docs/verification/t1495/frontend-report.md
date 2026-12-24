# T-1495 助手窗口和定位对话验收

从内容雷达进入助手，拖宽刷新后按 Home 重置，跨屏切换后在定位页选择从零开始。无平台账号或模型配置，验证到预填草稿，不提交真实模型调用。Windows 目录行为另见 Worker 回归。

可查看[助手示例](assistant-preview.png)和[定位对话示例](positioning-preview.png)。两图取自排版调试时的示例历史，已按比例缩小。正式验收使用新建账号组，不以示例消息证明模型可用。

项目快速对账有一项既有错误。基线提交 `4320808ee` 中 T-1434 官网文档摘要为 `31745066df47`，原收据记载 `65df3ca95e96`，两者均未在本次改动。另有看板体积和 T-1420 行长警告。本报告仅覆盖 T-1495。

```frontend-validation
{
  "schema": "frontend-validation/v1",
  "task_id": "T-1495",
  "contract_path": "docs/features/t1495-model-failure.md",
  "commit_sha": "aad26b160017ac43ebb64e2088cd0de6b4a1ec71",
  "contract_sha": "79c80c96a442",
  "observed_at": "2026-12-24T13:11:30.751Z",
  "run": {
    "verify_key": "t1495-assistant:e2e",
    "command": "node docs/verification/t1495/verify-journey.mjs",
    "exit_code": 0,
    "output_ref": "docs/verification/t1495/visible-copy.json"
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
        "id": "697b3ca3086b",
        "role": "本次在独立数据库创建并刷新读回的空账号组，标识已脱敏"
      }
    ]
  },
  "levels": {
    "logic": {
      "status": "pass",
      "evidence_ref": "docs/verification/t1495/regression.txt"
    },
    "surface": {
      "status": "pass",
      "evidence_ref": "docs/verification/t1495/visible-copy.json"
    },
    "journey": {
      "status": "pass",
      "evidence_ref": "docs/verification/t1495/verify-journey.mjs"
    },
    "experience": {
      "status": "not-requested",
      "evidence_ref": "尚未在客户 Windows 设备上人工验收"
    }
  },
  "checks": [
    {
      "id": "open",
      "test_id": "空账号组从内容雷达打开助手",
      "result": "pass",
      "evidence_ref": "docs/verification/t1495/visible-copy.json · 内容雷达打开助手"
    },
    {
      "id": "resize",
      "test_id": "超宽屏拖动后刷新回读尺寸",
      "result": "pass",
      "evidence_ref": "docs/verification/t1495/visible-copy.json · 拖宽并刷新"
    },
    {
      "id": "reset",
      "test_id": "恢复自动尺寸并跨屏",
      "result": "pass",
      "evidence_ref": "docs/verification/t1495/visible-copy.json · 恢复自动大小"
    },
    {
      "id": "positioning",
      "test_id": "定位对话预填及发送区可见",
      "result": "pass",
      "evidence_ref": "docs/verification/t1495/visible-copy.json · 定位预填保留"
    }
  ],
  "coverage": [
    {
      "condition": "空账号组",
      "result": "pass",
      "evidence_ref": "docs/verification/t1495/visible-copy.json · 内容雷达打开助手"
    },
    {
      "condition": "窗口拖动后刷新",
      "result": "pass",
      "evidence_ref": "docs/verification/t1495/visible-copy.json · 拖宽并刷新"
    },
    {
      "condition": "最小窗口",
      "result": "pass",
      "evidence_ref": "docs/verification/t1495/visible-copy.json · 恢复自动大小"
    },
    {
      "condition": "超宽屏",
      "result": "pass",
      "evidence_ref": "docs/verification/t1495/visible-copy.json · 恢复自动大小"
    },
    {
      "condition": "草稿保留",
      "result": "pass",
      "evidence_ref": "docs/verification/t1495/visible-copy.json · 定位预填保留"
    }
  ],
  "visible_copy": {
    "artifact_path": "docs/verification/t1495/visible-copy.json",
    "artifact_sha256": "b0a1802877b9a14566ce0cff48c820fd3e5eaa0e6fa7129199fcbbe68a439cd5"
  },
  "tdd_red_ref": "docs/verification/t1495/red.txt",
  "open_defects": [],
  "status": "pass"
}
```
