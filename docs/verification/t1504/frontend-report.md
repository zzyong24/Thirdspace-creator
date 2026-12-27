# T-1504 让检索、雷达与知识库保持最新选择

搜索正文中的资料，切换账号组后检查原文件夹和选择是否清空。在连续输入时快速选择排序，核对最新选择。

本轮使用 Mac 的 Ego Lite、独立数据目录和提交 `f2ec1cbaf`。共核对 9 个[页面状态](visible-copy.json)。[运行记录](observation.json)保存采集时间、浏览器版本和已脱敏的账号组标识。旧版打包、计时与原生客户端结论不随本次复验更新。

```frontend-validation
{
  "schema": "frontend-validation/v1",
  "task_id": "T-1504",
  "contract_path": "docs/features/t1504-discovery.md",
  "commit_sha": "f2ec1cbaf13d63031aafcd62491d02120e53c42b",
  "contract_sha": "92087d3497ea",
  "observed_at": "2026-12-27T16:48:32.489Z",
  "run": {
    "verify_key": "t1504-workflow:e2e",
    "command": "node docs/verification/t1502/verify-journey.mjs --task T-1504 --reuse",
    "exit_code": 0,
    "output_ref": "docs/verification/t1504/visible-copy.json"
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
        "id": "a8a6aeb26653",
        "role": "由本次独立数据库写入、页面重新读取的账号组，标识已脱敏"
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
      "evidence_ref": "docs/verification/t1504/visible-copy.json"
    },
    "journey": {
      "status": "pass",
      "evidence_ref": "docs/verification/t1502/workflow-journey.mjs"
    },
    "experience": {
      "status": "not-requested",
      "evidence_ref": "本次记录来自独立数据库和 Mac Ego Lite。未在客户原机人工验收。"
    }
  },
  "checks": [
    {
      "id": "query",
      "test_id": "正文命中能打开对应资料",
      "result": "pass",
      "evidence_ref": "docs/verification/t1504/visible-copy.json · 正文命中直达对应资料 1440"
    },
    {
      "id": "scope",
      "test_id": "切组后资料计数、筛选与归属一致",
      "result": "pass",
      "evidence_ref": "docs/verification/t1504/visible-copy.json · 切组后清理原文件夹和选中项 1440"
    },
    {
      "id": "latest",
      "test_id": "输入后快速选排序，最终保留最新意图",
      "result": "pass",
      "evidence_ref": "docs/verification/t1504/visible-copy.json · 输入后快速选择排序 1440"
    }
  ],
  "coverage": [
    {
      "condition": "正文命中",
      "result": "pass",
      "evidence_ref": "docs/verification/t1504/visible-copy.json · 正文命中直达对应资料 1440、正文命中直达对应资料 800、正文命中直达对应资料 3440"
    },
    {
      "condition": "切组",
      "result": "pass",
      "evidence_ref": "docs/verification/t1504/visible-copy.json · 切组后清理原文件夹和选中项 1440、切组后清理原文件夹和选中项 800、切组后清理原文件夹和选中项 3440"
    },
    {
      "condition": "快速选择",
      "result": "pass",
      "evidence_ref": "docs/verification/t1504/visible-copy.json · 输入后快速选择排序 1440、输入后快速选择排序 800、输入后快速选择排序 3440"
    }
  ],
  "visible_copy": {
    "artifact_path": "docs/verification/t1504/visible-copy.json",
    "artifact_sha256": "a68e47f73df28a32a79f67518b17b5fa5157fc7e4f212dacbc23e17f8c3177d1"
  },
  "tdd_red_ref": "docs/verification/t1504/red.txt",
  "open_defects": [],
  "status": "pass"
}
```
