# T-1499 软件更新设置页验收

进入真实的设置页，核对三种尺寸的更新说明和返回操作，再刷新进入。网页端没有安装入口。检查、下载、验签、安装和恢复另用原生进程验证，共 5 处页面回读。

正式页面回执使用 macOS 本机服务和 Ego Lite。上一轮另有 [Windows 服务同组测量](windows-service.json)，通过临时加密连接在同一个 macOS Ego Lite 任务空间操作，渲染环境与 Windows 本机 WebView2 有区别。两次均使用独立数据目录。没有向客户账号或生产更新地址写入任何数据。

[测试方法](README.md)与[双平台实测及边界](../../research/t1498-1499-results.md)包含安装包和额外回归的证据。

上次合并回归在 628de6322 上复验了四份页面记录。快速只读对账有一个范围外错误和两个既有警告。T-1434 官网文件摘要 31745066df47 与旧回执 a22b77e394d1 不一致，在基准 507a8df57 和 46d3c10a5 已存在。看板原有 33469 字节超过 30 KiB，T-1420 单行 449 字。未改官网、旧回执或归档无关任务。

2026-12-25 随 [T-1500](../t1500/README.md) 在 `73908c51e` 上重跑此页面旅程。此处仅更新本次实际复核的页面证据。原有安装包、历史计时与签名测试仍对应各自报告中的版本。

```frontend-validation
{
  "schema": "frontend-validation/v1",
  "task_id": "T-1499",
  "contract_path": "docs/features/t1499-desktop-auto-update.md",
  "commit_sha": "73908c51ef8cf0380d9b2b5aefe87f533a922239",
  "contract_sha": "01db8efeb2ad",
  "observed_at": "2026-12-25T06:55:53.736Z",
  "run": {
    "verify_key": "t1499-update:e2e",
    "command": "node docs/verification/t1499/verify-journey.mjs --reuse",
    "exit_code": 0,
    "output_ref": "docs/verification/t1499/visible-copy.json"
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
        "id": "28bfe305a345",
        "role": "本次在独立数据库创建并刷新读回的空账号组，标识已脱敏"
      }
    ]
  },
  "levels": {
    "logic": {
      "status": "pass",
      "evidence_ref": "docs/verification/t1499/regression.txt"
    },
    "surface": {
      "status": "pass",
      "evidence_ref": "docs/verification/t1499/visible-copy.json"
    },
    "journey": {
      "status": "pass",
      "evidence_ref": "docs/verification/t1499/verify-journey.mjs"
    },
    "experience": {
      "status": "not-requested",
      "evidence_ref": "Windows 服务的交互由 macOS Ego Lite 渲染，未在客户显示器或 Windows WebView2 内人工验收"
    }
  },
  "checks": [
    {
      "id": "settings",
      "test_id": "打开软件设置",
      "result": "pass",
      "evidence_ref": "docs/verification/t1499/visible-copy.json · 真实账户设置"
    },
    {
      "id": "web",
      "test_id": "网页端正确展示版本更新说明并可返回",
      "result": "pass",
      "evidence_ref": "docs/verification/t1499/visible-copy.json · 网页版说明 1440"
    },
    {
      "id": "reopen",
      "test_id": "刷新仍可回到更新说明",
      "result": "pass",
      "evidence_ref": "docs/verification/t1499/visible-copy.json · 刷新再进入更新说明"
    }
  ],
  "coverage": [
    {
      "condition": "真实设置页",
      "result": "pass",
      "evidence_ref": "docs/verification/t1499/visible-copy.json · 真实账户设置"
    },
    {
      "condition": "小窗口",
      "result": "pass",
      "evidence_ref": "docs/verification/t1499/visible-copy.json · 网页版说明 800"
    },
    {
      "condition": "网页端",
      "result": "pass",
      "evidence_ref": "docs/verification/t1499/visible-copy.json · 网页版说明 3440"
    },
    {
      "condition": "刷新读取",
      "result": "pass",
      "evidence_ref": "docs/verification/t1499/visible-copy.json · 刷新再进入更新说明"
    }
  ],
  "visible_copy": {
    "artifact_path": "docs/verification/t1499/visible-copy.json",
    "artifact_sha256": "030284136814b7306360ece1d8e836017e722f9ac87ba1fbbe2d7ea46ce685f0"
  },
  "tdd_red_ref": "docs/verification/t1499/red.txt",
  "open_defects": [],
  "status": "pass"
}
```
