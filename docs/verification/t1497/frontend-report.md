# T-1497 助手页面验收

本次用 Ego Lite 和项目正式页面创建空账号组并刷新回读，验证内容雷达打开助手、中文组合输入、历史记录、拖宽并刷新、跨尺寸重置和定位对话预填。使用隔离的本地数据库。该旅程没有向模型发送请求。Windows 使用安装目录运行服务，页面由 macOS Ego Lite 操作。具体环境及边界见[双平台回归](../../research/t1498-1499-results.md)。

[性能和可靠性实测](../../research/t1497-results.md)及[复测方法](README.md)另列使用本地固定模型回包的对照测试。长历史试验使用模拟会话。两类控制实验不计入下面的正式页面回执。

快速对账存在历史遗留项。T-1434 官网文档的合同摘要与旧收据不一致，基准提交 507a8df57 中已有。此次未改动该任务及其回执。

前次合并回归使用提交 `628de6322`。看板大小与 T-1420 行长另有两项既有警告，详见[双平台验收记录](../t1499/regression.txt)。

2026-12-25 随 [T-1500](../t1500/README.md) 在 `73908c51e` 上重跑此页面旅程。此处仅更新本次实际复核的页面证据。原有安装包、历史计时与签名测试仍对应各自报告中的版本。

```frontend-validation
{
  "schema": "frontend-validation/v1",
  "task_id": "T-1497",
  "contract_path": "docs/features/t1497-assistant-performance.md",
  "commit_sha": "73908c51ef8cf0380d9b2b5aefe87f533a922239",
  "contract_sha": "2d237ce8e6cc",
  "observed_at": "2026-12-25T06:53:14.483Z",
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
        "id": "71f6b10a77c0",
        "role": "本次在独立数据库创建并刷新读回的空账号组，标识已脱敏"
      }
    ]
  },
  "levels": {
    "logic": {
      "status": "pass",
      "evidence_ref": "docs/verification/t1497/regression.txt"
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
      "evidence_ref": "尚未在客户 Windows 设备上人工验收"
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
      "evidence_ref": "docs/verification/t1497/visible-copy.json · 恢复自动大小"
    },
    {
      "id": "positioning",
      "test_id": "定位对话预填及发送区可见",
      "result": "pass",
      "evidence_ref": "docs/verification/t1497/visible-copy.json · 定位预填保留"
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
      "evidence_ref": "docs/verification/t1497/visible-copy.json · 恢复自动大小"
    },
    {
      "condition": "超宽屏",
      "result": "pass",
      "evidence_ref": "docs/verification/t1497/visible-copy.json · 恢复自动大小"
    },
    {
      "condition": "草稿保留",
      "result": "pass",
      "evidence_ref": "docs/verification/t1497/visible-copy.json · 定位预填保留与组合输入"
    },
    {
      "condition": "中文组合输入",
      "result": "pass",
      "evidence_ref": "docs/verification/t1497/visible-copy.json · 组合输入与空历史"
    }
  ],
  "visible_copy": {
    "artifact_path": "docs/verification/t1497/visible-copy.json",
    "artifact_sha256": "0dffb118b1c7c36dff1a236ba091275a21a61b6e910c2883528c626c9e06c1ec"
  },
  "tdd_red_ref": "docs/verification/t1497/red.txt",
  "open_defects": [],
  "status": "pass"
}
```
