# T-1498 全应用字体与界面自适应验收

从空账号组进入内容雷达并刷新，切换窗口尺寸、拖动分栏，打开设置并切换密度。再从同一工作区打开助手，在不同尺寸核对草稿与操作区域。[以往的原生端记录](README.md)仍对应当时的安装版本。

本轮使用 Mac 的 Ego Lite、独立数据目录和提交 `a39187796`。共核对 21 个[页面状态](visible-copy.json)。[运行记录](observation.json)保存采集时间、浏览器版本和已脱敏的账号组标识。T-1538 调整了桌面启动入口，本次重验窗口缩放和界面操作。另见[双端原生桌面回归](../t1530/README.md)。

```frontend-validation
{
  "schema": "frontend-validation/v1",
  "task_id": "T-1498",
  "contract_path": "docs/features/t1498-responsive-ui.md",
  "commit_sha": "a391877962354d461f427137c873a2cced58e61b",
  "contract_sha": "0d4628ae2681",
  "observed_at": "2026-12-28T11:03:00.523Z",
  "run": {
    "verify_key": "t1498-responsive:e2e",
    "command": "node docs/verification/t1498/verify-journey.mjs --reuse",
    "exit_code": 0,
    "output_ref": "docs/verification/t1498/visible-copy.json"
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
        "width": 2560,
        "height": 1440,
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
        "id": "18ea6fb8b02c",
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
      "evidence_ref": "docs/verification/t1498/visible-copy.json"
    },
    "journey": {
      "status": "pass",
      "evidence_ref": "docs/verification/t1498/verify-journey.mjs"
    },
    "experience": {
      "status": "not-requested",
      "evidence_ref": "本次记录来自独立数据库和 Mac Ego Lite。未在客户原机人工验收。"
    }
  },
  "checks": [
    {
      "id": "shell",
      "test_id": "从空账号组进入工作台并刷新",
      "result": "pass",
      "evidence_ref": "docs/verification/t1498/visible-copy.json · 刷新工作台"
    },
    {
      "id": "resize",
      "test_id": "普通窗口、小窗口、中间尺寸和超宽屏尺寸切换",
      "result": "pass",
      "evidence_ref": "docs/verification/t1498/visible-copy.json · 工作台 1440×900"
    },
    {
      "id": "dialog",
      "test_id": "打开设置并返回同一账号组",
      "result": "pass",
      "evidence_ref": "docs/verification/t1498/visible-copy.json · 设置 1440"
    },
    {
      "id": "assistant",
      "test_id": "打开助手并跨屏保留草稿",
      "result": "pass",
      "evidence_ref": "docs/verification/t1498/visible-copy.json · 草稿保留 1440"
    }
  ],
  "coverage": [
    {
      "condition": "空账号组",
      "result": "pass",
      "evidence_ref": "docs/verification/t1498/visible-copy.json · 刷新工作台"
    },
    {
      "condition": "刷新读取",
      "result": "pass",
      "evidence_ref": "docs/verification/t1498/visible-copy.json · 刷新工作台"
    },
    {
      "condition": "小窗口",
      "result": "pass",
      "evidence_ref": "docs/verification/t1498/visible-copy.json · 工作台 800×600"
    },
    {
      "condition": "超宽屏",
      "result": "pass",
      "evidence_ref": "docs/verification/t1498/visible-copy.json · 工作台 3440×1370"
    },
    {
      "condition": "草稿保留",
      "result": "pass",
      "evidence_ref": "docs/verification/t1498/visible-copy.json · 草稿保留 1440、草稿保留 3440"
    }
  ],
  "visible_copy": {
    "artifact_path": "docs/verification/t1498/visible-copy.json",
    "artifact_sha256": "0b9c0042a6c199e1d282a4f0a9b937266493240ca5f18bbe06a3f03d70d1150b"
  },
  "tdd_red_ref": "docs/verification/t1498/red.txt",
  "open_defects": [],
  "status": "pass"
}
```
