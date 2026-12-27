# T-1499 软件更新设置页验收

进入真实的设置页，核对三种尺寸的更新说明和返回操作，再刷新进入。网页端没有安装入口。本页共 5 处回读。此前的检查、下载、验签、安装和恢复另用原生进程验证。

正式页面回执使用 macOS 本机服务和 Ego Lite。上一轮另有 [Windows 服务同组测量](windows-service.json)，通过临时加密连接在同一个 macOS Ego Lite 任务空间操作，渲染环境与 Windows 本机 WebView2 有区别。两次均使用独立数据目录。没有向客户账号或生产更新地址写入任何数据。

[测试方法](README.md)与[双平台实测及边界](../../research/t1498-1499-results.md)包含安装包和额外回归的证据。

2026-12-27 在 Mac 上用 Ego Lite 和独立用户目录复验提交 `8666f1fad`，5 个检查点与 `73908c51e` 逐项一致。历史计时、打包和原生检查仍对应各自报告中的构建。修复前小窗有一次位置回读不一致，网站列表高度稳定后用独立目录再次确认。见[位置实测](../t1506/README.md)。

上一轮 Windows 的 LED-053 中有一项 HyperFrames 命令行测试无法完成执行前隔离检查。快速只读对账还报告了范围外的 T-1434 官网历史回执摘要不符，以及看板大小和 T-1420 行长警告，详见[联合回归与限制](../t1502/regression.md)。

T-1511 和 T-1512 调整打包、公证与工作流后，2026-12-27 在 `84a15f290` 上复用同一 Ego Lite 任务空间，用独立数据库复验 1440×900、800×600 和 3440×1370。5 处可见内容与 `8666f1fad` 逐项相同。新一轮的命令行检查、签名包及恢复实测见[主分支验收](../t1509/README.md)。

```frontend-validation
{
  "schema": "frontend-validation/v1",
  "task_id": "T-1499",
  "contract_path": "docs/features/t1499-desktop-auto-update.md",
  "commit_sha": "84a15f29038ad9ced9575a6183179b7f1437e769",
  "contract_sha": "01db8efeb2ad",
  "observed_at": "2026-12-27T08:06:29.976Z",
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
        "id": "f5a5de80e94d",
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
    "artifact_sha256": "133ad9c0c750aa4787f8e413e2080f72224151f2c6b90d2aecd250d0eaa7d4fa"
  },
  "tdd_red_ref": "docs/verification/t1499/red.txt",
  "open_defects": [],
  "status": "pass"
}
```
