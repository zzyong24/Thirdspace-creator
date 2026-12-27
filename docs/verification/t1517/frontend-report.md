# T-1517 中文排版、输入和跨屏操作

创建并刷新读回空账号组，核对导航和内容雷达标题。打开助手，输入中文草稿，切换七种窗口并检查可见性和点击位置。关闭后进入账号定位，填写草稿、核对操作区，再返回原账号组。此组没有发送给模型。另见[排版实测](README.md)及[回归结果](regression.md)。

本轮使用 Mac 的 Ego Lite、独立数据目录和提交 `f2ec1cbaf`。共核对 21 个[页面状态](visible-copy.json)。[运行记录](observation.json)保存采集时间、浏览器版本和已脱敏的账号组标识。旧版打包、计时与原生客户端结论不随本次复验更新。

```frontend-validation
{
  "schema": "frontend-validation/v1",
  "task_id": "T-1517",
  "contract_path": "docs/features/t1517-typography.md",
  "commit_sha": "f2ec1cbaf13d63031aafcd62491d02120e53c42b",
  "contract_sha": "721bf2085256",
  "observed_at": "2026-12-27T16:47:13.243Z",
  "run": {
    "verify_key": "t1517-typography:e2e",
    "command": "node docs/verification/t1517/verify-journey.mjs --reuse",
    "exit_code": 0,
    "output_ref": "docs/verification/t1517/visible-copy.json"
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
        "width": 760,
        "height": 480,
        "result": "pass"
      },
      {
        "width": 1024,
        "height": 480,
        "result": "pass"
      },
      {
        "width": 540,
        "height": 480,
        "result": "pass"
      },
      {
        "width": 375,
        "height": 480,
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
        "id": "2553affdf344",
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
      "evidence_ref": "docs/verification/t1517/visible-copy.json"
    },
    "journey": {
      "status": "pass",
      "evidence_ref": "docs/verification/t1517/verify-journey.mjs"
    },
    "experience": {
      "status": "not-requested",
      "evidence_ref": "本次记录来自独立数据库和 Mac Ego Lite。未在客户原机人工验收。"
    }
  },
  "checks": [
    {
      "id": "workspace",
      "test_id": "创建并刷新读回工作区，检查导航与工作台标题",
      "result": "pass",
      "evidence_ref": "docs/verification/t1517/visible-copy.json · workspace 1440"
    },
    {
      "id": "assistant",
      "test_id": "打开助手并跨屏输入，核对发送区实际可见",
      "result": "pass",
      "evidence_ref": "docs/verification/t1517/visible-copy.json · assistant 1440"
    },
    {
      "id": "position",
      "test_id": "关闭助手并进入定位，检查输入区和发送操作",
      "result": "pass",
      "evidence_ref": "docs/verification/t1517/visible-copy.json · position 1440"
    }
  ],
  "coverage": [
    {
      "condition": "空账号组",
      "result": "pass",
      "evidence_ref": "docs/verification/t1517/visible-copy.json · workspace 1440"
    },
    {
      "condition": "刷新读取",
      "result": "pass",
      "evidence_ref": "docs/verification/t1517/visible-copy.json · workspace 1440"
    },
    {
      "condition": "小窗口",
      "result": "pass",
      "evidence_ref": "docs/verification/t1517/visible-copy.json · workspace 760、workspace 375、assistant 760、assistant 375、position 760、position 375"
    },
    {
      "condition": "超宽屏",
      "result": "pass",
      "evidence_ref": "docs/verification/t1517/visible-copy.json · workspace 3440、assistant 3440、position 3440"
    },
    {
      "condition": "输入保留",
      "result": "pass",
      "evidence_ref": "docs/verification/t1517/visible-copy.json · assistant 1440、assistant 375、assistant 3440"
    },
    {
      "condition": "定位入口",
      "result": "pass",
      "evidence_ref": "docs/verification/t1517/visible-copy.json · position 1440、position 1024、position 375、position 3440"
    }
  ],
  "visible_copy": {
    "artifact_path": "docs/verification/t1517/visible-copy.json",
    "artifact_sha256": "6723309e1bad0ca3f0fa4ddda6b689f1aa316c240605ce62946012799e49c3bb"
  },
  "tdd_red_ref": "docs/verification/t1517/reader-before.json",
  "open_defects": [],
  "status": "pass"
}
```
