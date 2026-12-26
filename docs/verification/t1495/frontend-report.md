# T-1495 助手窗口和定位对话验收

用空白的本地数据库创建并刷新读取账号组，核对内容雷达打开助手、拖宽后刷新、按 Home 恢复自动大小和跨屏切换。定位对话选择从零开始，切换三种尺寸均保留预填草稿。八个检查点共用本次独立账号组，不发出模型请求。

3440 × 1370 下默认助手为 1560 × 1123，拖宽并刷新后为 3010 × 1299，输入区域宽 1300 像素，输入字号均为 21 像素。普通窗口和 800 × 600 小窗口保持 16 像素。见[上一轮回归](../t1497/regression.txt)和[首段及界面实测](../../research/t1497-results.md)。

[助手示例](assistant-preview.png)和[定位对话示例](positioning-preview.png)来自早期排版调试，用于对照历史设计。正式旅程的证据见[页面检查点](visible-copy.json)。Windows 目录行为另见 [Worker 回归](regression.txt)。Windows 关联检查及运行边界见[双平台回归](../../research/t1498-1499-results.md)。

2026-12-27 在 Mac 上用 Ego Lite 和独立用户目录复验提交 `8666f1fad`，8 个检查点与 `73908c51e` 逐项一致。历史计时、打包和原生检查仍对应各自报告中的构建。

本页核验界面操作和实际显示内容。Windows 的 LED-053 中有一项 HyperFrames 命令行测试无法完成执行前隔离检查。快速只读对账还报告了范围外的 T-1434 官网历史回执摘要不符，以及看板大小和 T-1420 行长警告，详见[联合回归与限制](../t1502/regression.md)。

```frontend-validation
{
  "schema": "frontend-validation/v1",
  "task_id": "T-1495",
  "contract_path": "docs/features/t1495-model-failure.md",
  "commit_sha": "8666f1fad0ce34ea55241677f683faa8ae763b50",
  "contract_sha": "79c80c96a442",
  "observed_at": "2026-12-26T18:49:58.215Z",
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
        "id": "925760dff8a0",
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
    "artifact_sha256": "402a1280621c4262d5b601747db774413415f1a45e512cc65e2c08bccd9d8a57"
  },
  "tdd_red_ref": "docs/verification/t1495/red.txt",
  "open_defects": [],
  "status": "pass"
}
```
