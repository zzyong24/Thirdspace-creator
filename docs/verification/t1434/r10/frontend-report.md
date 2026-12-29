# 官网与购买页交互回归

使用本轮独立的 Ego Lite 验收页重新核对已公开的两个站点。本次复验 1.3.3 下载区变更，历史报告保留在原目录。仅核对展示、预览与套餐选择，未下单、兑换、发布或修改站点。

```frontend-validation
{
  "schema": "frontend-validation/v1",
  "task_id": "T-1434",
  "commit_sha": "df9fa00a7aead03aae496226d70839abb68a9032",
  "contract_sha": "31745066df47",
  "contract_path": "docs/features/t1434-website-changelog-refresh.md",
  "observed_at": "2026-12-29T15:00:50.530Z",
  "status": "pass",
  "run": {
    "verify_key": "website-t1434",
    "command": "node docs/verification/t1434/verify-website.mjs",
    "exit_code": 0,
    "output_ref": "docs/verification/t1434/r10/browser-run.log"
  },
  "environment": {
    "surface": "browser",
    "runtime": "Ego Lite Chromium，真实官网与购买页",
    "viewports": [
      {
        "width": 1440,
        "height": 1000,
        "result": "pass"
      },
      {
        "width": 390,
        "height": 844,
        "result": "pass"
      }
    ]
  },
  "data": {
    "mode": "non-fixture",
    "witnesses": [
      {
        "id": "creatoros-public-site",
        "role": "官网实际截图"
      },
      {
        "id": "creatoros-public-store",
        "role": "购买站实际截图"
      }
    ]
  },
  "levels": {
    "logic": {
      "status": "pass",
      "evidence_ref": "docs/verification/t1434/r10/website-tests.log"
    },
    "surface": {
      "status": "pass",
      "evidence_ref": "docs/verification/t1434/r10/browser-observations.json"
    },
    "journey": {
      "status": "pass",
      "evidence_ref": "docs/verification/t1434/r10/browser-observations.json"
    },
    "experience": {
      "status": "not-requested",
      "evidence_ref": "真实浏览器自动检查，不冒用户人工验收"
    }
  },
  "checks": [
    {
      "id": "download-removed",
      "test_id": "website-download-removed",
      "result": "pass",
      "evidence_ref": "docs/verification/t1434/r10/browser-observations.json"
    },
    {
      "id": "versions",
      "test_id": "website-versions",
      "result": "pass",
      "evidence_ref": "docs/verification/t1434/r10/browser-observations.json"
    },
    {
      "id": "keyboard-refresh",
      "test_id": "website-keyboard-refresh",
      "result": "pass",
      "evidence_ref": "docs/verification/t1434/r10/browser-observations.json"
    },
    {
      "id": "responsive",
      "test_id": "website-responsive",
      "result": "pass",
      "evidence_ref": "docs/verification/t1434/r10/browser-observations.json"
    },
    {
      "id": "real-screenshots",
      "test_id": "website-real-screenshots",
      "result": "pass",
      "evidence_ref": "docs/verification/t1434/r10/browser-observations.json"
    },
    {
      "id": "seo",
      "test_id": "website-seo",
      "result": "pass",
      "evidence_ref": "docs/verification/t1434/r10/browser-observations.json"
    },
    {
      "id": "storefront-preserved",
      "test_id": "website-storefront-preserved",
      "result": "pass",
      "evidence_ref": "docs/verification/t1434/r10/browser-observations.json"
    }
  ],
  "coverage": [
    {
      "condition": "refresh",
      "result": "pass",
      "evidence_ref": "docs/verification/t1434/r10/browser-observations.json"
    },
    {
      "condition": "keyboard",
      "result": "pass",
      "evidence_ref": "docs/verification/t1434/r10/browser-observations.json"
    }
  ],
  "tdd_red_ref": "静态内容不制造TDD红测；线上旧页面缺少14张截图及SEO的失败见 docs/verification/t1434/r3/production-before.log",
  "open_defects": [],
  "visible_copy": {
    "artifact_path": "docs/verification/t1434/r10/visible-copy.json",
    "artifact_sha256": "54b35b2f23e8460459a50ce9263c11c3985839d8a4a86bab3ccb6ba91ab9ee5a"
  }
}
```
