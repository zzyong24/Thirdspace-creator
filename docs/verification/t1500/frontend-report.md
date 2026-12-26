# T-1500 定位对话的必需条件与可选检索

用独立的空白本机数据库创建账号组。Ego Lite 从定位对话输入草稿，经万有引擎设置、模型设置两次返回，最后刷新。没有登录抖音、关联项目或输入任何密钥。模型未配置时发送按钮不可用，草稿可以编辑。可选查询没有阻止设置往返。

实测 1440×900、800×600 和 3440×1370，共 6 处回读。小窗口要求三个起点按钮完整处于对话区内。每个检查点都确认输入、发送和设置入口未被遮挡。详见[页面回读](visible-copy.json)和[测试脚本](verify-journey.mjs)。

本页没有接入模型。旧选择恢复、模型固定回包与连续发送、Windows 服务和并发故障均单独测量，详见[回归报告](README.md)。本次未测客户实体屏幕和生产账号。

2026-12-27 在 Mac 上用 Ego Lite 和独立用户目录复验提交 `8666f1fad`，6 个检查点与 `73908c51e` 逐项一致。历史计时、打包和原生检查仍对应各自报告中的构建。

本页核验界面操作和实际显示内容。Windows 的 LED-053 中有一项 HyperFrames 命令行测试无法完成执行前隔离检查。快速只读对账还报告了范围外的 T-1434 官网历史回执摘要不符，以及看板大小和 T-1420 行长警告，详见[联合回归与限制](../t1502/regression.md)。

```frontend-validation
{
  "schema": "frontend-validation/v1",
  "task_id": "T-1500",
  "contract_path": "docs/features/t1500-positioning-readiness.md",
  "commit_sha": "8666f1fad0ce34ea55241677f683faa8ae763b50",
  "contract_sha": "fa7e13bf265c",
  "observed_at": "2026-12-26T18:49:33.262Z",
  "run": {
    "verify_key": "t1500-positioning:e2e",
    "command": "node docs/verification/t1500/verify-journey.mjs --reuse",
    "exit_code": 0,
    "output_ref": "docs/verification/t1500/visible-copy.json"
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
        "id": "afa289d330b3",
        "role": "本次在独立数据库创建并刷新读回的空账号组，标识已脱敏"
      }
    ]
  },
  "levels": {
    "logic": {
      "status": "pass",
      "evidence_ref": "docs/verification/t1500/regression.txt"
    },
    "surface": {
      "status": "pass",
      "evidence_ref": "docs/verification/t1500/visible-copy.json"
    },
    "journey": {
      "status": "pass",
      "evidence_ref": "docs/verification/t1500/verify-journey.mjs"
    },
    "experience": {
      "status": "not-requested",
      "evidence_ref": "使用 macOS 上的 Ego Lite 对两个系统的服务进行交互，未在客户实体屏幕或 Windows WebView2 验收。"
    }
  },
  "checks": [
    {
      "id": "start",
      "test_id": "空账号组打开定位对话，区分模型和可选查询",
      "result": "pass",
      "evidence_ref": "docs/verification/t1500/visible-copy.json · 定位对话检查文本模型和可选数据源"
    },
    {
      "id": "prefill",
      "test_id": "小窗从零开始预填，输入和设置入口可见",
      "result": "pass",
      "evidence_ref": "docs/verification/t1500/visible-copy.json · 从零开始预填"
    },
    {
      "id": "return",
      "test_id": "前往设置后返回，保留本组输入",
      "result": "pass",
      "evidence_ref": "docs/verification/t1500/visible-copy.json · 从万有引擎设置返回后仍可编辑、超宽屏保留本轮输入、从模型设置返回后仍可编辑"
    },
    {
      "id": "refresh",
      "test_id": "刷新再看可选配置与新对话",
      "result": "pass",
      "evidence_ref": "docs/verification/t1500/visible-copy.json · 刷新后重读配置"
    }
  ],
  "coverage": [
    {
      "condition": "空账号组",
      "result": "pass",
      "evidence_ref": "docs/verification/t1500/visible-copy.json · 定位对话检查文本模型和可选数据源"
    },
    {
      "condition": "未配置",
      "result": "pass",
      "evidence_ref": "docs/verification/t1500/visible-copy.json · 定位对话检查文本模型和可选数据源"
    },
    {
      "condition": "小窗口",
      "result": "pass",
      "evidence_ref": "docs/verification/t1500/visible-copy.json · 从零开始预填"
    },
    {
      "condition": "返回保留草稿",
      "result": "pass",
      "evidence_ref": "docs/verification/t1500/visible-copy.json · 从万有引擎设置返回后仍可编辑"
    },
    {
      "condition": "刷新读取",
      "result": "pass",
      "evidence_ref": "docs/verification/t1500/visible-copy.json · 刷新后重读配置"
    }
  ],
  "visible_copy": {
    "artifact_path": "docs/verification/t1500/visible-copy.json",
    "artifact_sha256": "7676510cc97763c86a6686fdeb8cfaa591165d3356b1c50651a9888d595b603d"
  },
  "tdd_red_ref": "docs/verification/t1500/red.txt",
  "open_defects": [],
  "status": "pass"
}
```
