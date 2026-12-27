# T-1497 助手页面验收

在内容雷达打开助手，核对中文组合输入、历史面板、尺寸拖动与恢复，以及账号定位的预填。之前的[性能实验](README.md)仍对应各自的代码版本，本轮计时与正式界面验收分开记录。

本轮使用 Mac 的 Ego Lite、独立数据目录和提交 `f2ec1cbaf`。共核对 9 个[页面状态](visible-copy.json)。[运行记录](observation.json)保存采集时间、浏览器版本和已脱敏的账号组标识。旧版打包、计时与原生客户端结论不随本次复验更新。

```frontend-validation
{
  "schema": "frontend-validation/v1",
  "task_id": "T-1497",
  "contract_path": "docs/features/t1497-assistant-performance.md",
  "commit_sha": "f2ec1cbaf13d63031aafcd62491d02120e53c42b",
  "contract_sha": "2d237ce8e6cc",
  "observed_at": "2026-12-27T16:46:47.429Z",
  "run": {
    "verify_key": "t1497-assistant:e2e",
    "command": "node docs/verification/t1497/verify-journey.mjs",
    "exit_code": 0,
    "output_ref": "docs/verification/t1497/visible-copy.json"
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
        "id": "b92e3c03e4eb",
        "role": "本次在独立数据库创建并刷新读回的空账号组，标识已脱敏"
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
      "evidence_ref": "docs/verification/t1497/visible-copy.json"
    },
    "journey": {
      "status": "pass",
      "evidence_ref": "docs/verification/t1497/verify-journey.mjs"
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
      "evidence_ref": "docs/verification/t1497/visible-copy.json · 内容雷达打开助手"
    },
    {
      "id": "resize",
      "test_id": "超宽屏拖动后刷新回读尺寸",
      "result": "pass",
      "evidence_ref": "docs/verification/t1497/visible-copy.json · 拖宽并刷新"
    },
    {
      "id": "reset",
      "test_id": "恢复自动尺寸并跨屏",
      "result": "pass",
      "evidence_ref": "docs/verification/t1497/visible-copy.json · 恢复自动大小 3440"
    },
    {
      "id": "positioning",
      "test_id": "定位对话预填及发送区可见",
      "result": "pass",
      "evidence_ref": "docs/verification/t1497/visible-copy.json · 定位预填保留 800"
    },
    {
      "id": "compose",
      "test_id": "组合输入保留，打开历史后草稿和交互可用",
      "result": "pass",
      "evidence_ref": "docs/verification/t1497/visible-copy.json · 组合输入与空历史"
    }
  ],
  "coverage": [
    {
      "condition": "空账号组",
      "result": "pass",
      "evidence_ref": "docs/verification/t1497/visible-copy.json · 内容雷达打开助手"
    },
    {
      "condition": "窗口拖动后刷新",
      "result": "pass",
      "evidence_ref": "docs/verification/t1497/visible-copy.json · 拖宽并刷新"
    },
    {
      "condition": "最小窗口",
      "result": "pass",
      "evidence_ref": "docs/verification/t1497/visible-copy.json · 恢复自动大小 800"
    },
    {
      "condition": "超宽屏",
      "result": "pass",
      "evidence_ref": "docs/verification/t1497/visible-copy.json · 恢复自动大小 3440"
    },
    {
      "condition": "草稿保留",
      "result": "pass",
      "evidence_ref": "docs/verification/t1497/visible-copy.json · 定位预填保留 800、定位预填保留 3440"
    },
    {
      "condition": "中文组合输入",
      "result": "pass",
      "evidence_ref": "docs/verification/t1497/visible-copy.json · 组合输入与空历史"
    }
  ],
  "visible_copy": {
    "artifact_path": "docs/verification/t1497/visible-copy.json",
    "artifact_sha256": "880e35ae7c3eb562dca66b51553f80342dc0bfa247eff93e08ffe2ef7ed746bb"
  },
  "tdd_red_ref": "docs/verification/t1497/red.txt",
  "open_defects": [],
  "status": "pass"
}
```
