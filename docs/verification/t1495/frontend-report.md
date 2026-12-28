# T-1495 助手窗口和定位对话验收

从内容雷达打开助手，拖宽后刷新，用 Home 恢复自动尺寸。进入账号定位，选择从零开始，核对不同窗口宽度下的预填内容。历史示例图片反映此前的设计。

本轮使用 Mac 的 Ego Lite、独立数据目录和提交 `41cfe0556`。共核对 8 个[页面状态](visible-copy.json)。[运行记录](observation.json)保存采集时间、浏览器版本和已脱敏的账号组标识。本次重跑针对 T-1531 涉及的全局样式。另见[双端原生桌面回归](../t1530/README.md)。

```frontend-validation
{
  "schema": "frontend-validation/v1",
  "task_id": "T-1495",
  "contract_path": "docs/features/t1495-model-failure.md",
  "commit_sha": "41cfe05562d2b896c699df0f050a4c711162eb7e",
  "contract_sha": "79c80c96a442",
  "observed_at": "2026-12-28T00:33:32.723Z",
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
        "id": "bd853716165b",
        "role": "本次在独立数据库创建并刷新读回的空账号组，标识已脱敏"
      }
    ]
  },
  "levels": {
    "logic": {
      "status": "pass",
      "evidence_ref": "docs/verification/t1530/README.md"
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
      "evidence_ref": "本次记录来自独立数据库和 Mac Ego Lite。未在客户原机人工验收。"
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
      "evidence_ref": "docs/verification/t1495/visible-copy.json · 恢复自动大小 3440"
    },
    {
      "id": "positioning",
      "test_id": "定位对话预填及发送区可见",
      "result": "pass",
      "evidence_ref": "docs/verification/t1495/visible-copy.json · 定位预填保留 800"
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
      "evidence_ref": "docs/verification/t1495/visible-copy.json · 恢复自动大小 800"
    },
    {
      "condition": "超宽屏",
      "result": "pass",
      "evidence_ref": "docs/verification/t1495/visible-copy.json · 恢复自动大小 3440"
    },
    {
      "condition": "草稿保留",
      "result": "pass",
      "evidence_ref": "docs/verification/t1495/visible-copy.json · 定位预填保留 800、定位预填保留 3440"
    }
  ],
  "visible_copy": {
    "artifact_path": "docs/verification/t1495/visible-copy.json",
    "artifact_sha256": "9c901b5e4b74ee3190de5c2b33da4dd3a65315ffca8a7e87b4b157415ab35d98"
  },
  "tdd_red_ref": "docs/verification/t1495/red.txt",
  "open_defects": [],
  "status": "pass"
}
```
