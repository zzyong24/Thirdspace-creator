# T-1498 全应用字体与界面自适应验收

用隔离的空账号组进入内容雷达，刷新后改变窗口大小，拖动分栏，在设置切换到紧凑密度。打开助手，跨屏核对草稿、输入框和对话区。工作台、弹层、助手共 21 处回读。

正式页面回执使用 macOS 本机服务和 Ego Lite。上一轮另有 [Windows 服务同组测量](windows-service.json)，通过临时加密连接在同一个 macOS Ego Lite 任务空间操作，渲染环境与 Windows 本机 WebView2 有区别。两次均使用独立数据目录。没有向客户账号或生产更新地址写入任何数据。

[测试方法](README.md)与[双平台实测及边界](../../research/t1498-1499-results.md)包含安装包和额外回归的证据。

2026-12-27 在 Mac 上用 Ego Lite 和独立用户目录复验提交 `8666f1fad`，21 个检查点与 `73908c51e` 逐项一致。历史计时、打包和原生检查仍对应各自报告中的构建。

本页核验界面操作和实际显示内容。Windows 的 LED-053 中有一项 HyperFrames 命令行测试无法完成执行前隔离检查。快速只读对账还报告了范围外的 T-1434 官网历史回执摘要不符，以及看板大小和 T-1420 行长警告，详见[联合回归与限制](../t1502/regression.md)。

```frontend-validation
{
  "schema": "frontend-validation/v1",
  "task_id": "T-1498",
  "contract_path": "docs/features/t1498-responsive-ui.md",
  "commit_sha": "8666f1fad0ce34ea55241677f683faa8ae763b50",
  "contract_sha": "0d4628ae2681",
  "observed_at": "2026-12-26T18:49:09.876Z",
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
        "id": "25f8ebba0a4d",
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
    "artifact_sha256": "a913fa4f063d33d8486ca3e87f0f6a7c64f0c45f1b20e3b6bb28a2331c098953"
  },
  "tdd_red_ref": "docs/verification/t1498/red.txt",
  "open_defects": [],
  "status": "pass"
}
```
