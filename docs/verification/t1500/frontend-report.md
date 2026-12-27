# T-1500 定位对话的必需条件与可选检索

未配置模型时从账号定位输入草稿，经过万有引擎和模型设置返回，检查编辑与发送条件，再刷新确认状态。没有关联项目或登录抖音。

本轮使用 Mac 的 Ego Lite、独立数据目录和提交 `f2ec1cbaf`。共核对 6 个[页面状态](visible-copy.json)。[运行记录](observation.json)保存采集时间、浏览器版本和已脱敏的账号组标识。旧版打包、计时与原生客户端结论不随本次复验更新。

```frontend-validation
{
  "schema": "frontend-validation/v1",
  "task_id": "T-1500",
  "contract_path": "docs/features/t1500-positioning-readiness.md",
  "commit_sha": "f2ec1cbaf13d63031aafcd62491d02120e53c42b",
  "contract_sha": "fa7e13bf265c",
  "observed_at": "2026-12-27T16:48:01.825Z",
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
        "id": "7c798ed13716",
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
      "evidence_ref": "docs/verification/t1500/visible-copy.json"
    },
    "journey": {
      "status": "pass",
      "evidence_ref": "docs/verification/t1500/verify-journey.mjs"
    },
    "experience": {
      "status": "not-requested",
      "evidence_ref": "本次记录来自独立数据库和 Mac Ego Lite。未在客户原机人工验收。"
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
      "evidence_ref": "docs/verification/t1500/visible-copy.json · 从万有引擎设置返回后仍可编辑"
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
      "evidence_ref": "docs/verification/t1500/visible-copy.json · 从万有引擎设置返回后仍可编辑、从模型设置返回后仍可编辑"
    },
    {
      "condition": "刷新读取",
      "result": "pass",
      "evidence_ref": "docs/verification/t1500/visible-copy.json · 刷新后重读配置"
    }
  ],
  "visible_copy": {
    "artifact_path": "docs/verification/t1500/visible-copy.json",
    "artifact_sha256": "0ccbcd2113f4213d336825d994c825a072f0be0f671e83befe4bae6a54a919a6"
  },
  "tdd_red_ref": "docs/verification/t1500/red.txt",
  "open_defects": [],
  "status": "pass"
}
```
