# T-1498 全应用字体与界面自适应验收

用隔离的空账号组进入内容雷达，刷新后改变窗口大小，拖动分栏，在设置切换到紧凑密度。打开助手，跨屏核对草稿、输入框和对话区。工作台、弹层、助手共 21 处回读。

正式页面回执使用 macOS 本机服务和 Ego Lite。上一轮另有 [Windows 服务同组测量](windows-service.json)，通过临时加密连接在同一个 macOS Ego Lite 任务空间操作，渲染环境与 Windows 本机 WebView2 有区别。两次均使用独立数据目录。没有向客户账号或生产更新地址写入任何数据。

[测试方法](README.md)与[双平台实测及边界](../../research/t1498-1499-results.md)包含安装包和额外回归的证据。

上次合并回归在 628de6322 上复验了四份页面记录。快速只读对账有一个范围外错误和两个既有警告。T-1434 官网文件摘要 31745066df47 与旧回执 a22b77e394d1 不一致，在基准 507a8df57 和 46d3c10a5 已存在。看板原有 33469 字节超过 30 KiB，T-1420 单行 449 字。未改官网、旧回执或归档无关任务。

2026-12-25 随 [T-1500](../t1500/README.md) 在 `73908c51e` 上重跑此页面旅程。此处仅更新本次实际复核的页面证据。原有安装包、历史计时与签名测试仍对应各自报告中的版本。

```frontend-validation
{
  "schema": "frontend-validation/v1",
  "task_id": "T-1498",
  "contract_path": "docs/features/t1498-responsive-ui.md",
  "commit_sha": "73908c51ef8cf0380d9b2b5aefe87f533a922239",
  "contract_sha": "0d4628ae2681",
  "observed_at": "2026-12-25T06:55:24.399Z",
  "run": {
    "verify_key": "t1498-responsive:e2e",
    "command": "node docs/verification/t1498/verify-journey.mjs --reuse",
    "exit_code": 0,
    "output_ref": "docs/verification/t1498/visible-copy.json"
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
        "id": "8253e03b697d",
        "role": "本次在独立数据库创建并刷新读回的空账号组，标识已脱敏"
      }
    ]
  },
  "levels": {
    "logic": {
      "status": "pass",
      "evidence_ref": "docs/verification/t1498/regression.txt"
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
      "evidence_ref": "Windows 服务的交互由 macOS Ego Lite 渲染，未在客户显示器或 Windows WebView2 内人工验收"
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
      "evidence_ref": "docs/verification/t1498/visible-copy.json · 草稿保留 3440"
    }
  ],
  "visible_copy": {
    "artifact_path": "docs/verification/t1498/visible-copy.json",
    "artifact_sha256": "c08eb407508adcdf6088e96d026b742b7851c9745b6e0c26fb87ee97cbb6bf05"
  },
  "tdd_red_ref": "docs/verification/t1498/red.txt",
  "open_defects": [],
  "status": "pass"
}
```
