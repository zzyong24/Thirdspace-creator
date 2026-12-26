# T-1502 素材分页、项目归属与全流程性能验收

在有项目、无对应项目和无法匹配的历史链接之间切换。打开素材中心，翻页手选另一条素材，刷新并验证项目目录、搜索草稿、回收站和返回位置。输入带下划线和百分号的标签并核对选中详情。

在提交 `8666f1fad` 上以独立数据库启动本机服务，通过 Ego Lite 操作。覆盖 1440×900、800×600、3440×1370，共 9 个检查点，每项检查路由忙碌状态、横向溢出和显示文字。项目验收命令逐项对照显示文字。未写入客户资料或发布到外部平台。

详见[界面回读](visible-copy.json)和[失败样例](red.txt)。性能和资源结论另见[双端对照](../t1502/results.html)，开发服务读回未计入生产耗时。

本页核验界面操作和实际显示内容。Windows 的 LED-053 中有一项 HyperFrames 命令行测试无法完成执行前隔离检查。快速只读对账还报告了范围外的 T-1434 官网历史回执摘要不符，以及看板大小和 T-1420 行长警告，详见[联合回归与限制](../t1502/regression.md)。

```frontend-validation
{
  "schema": "frontend-validation/v1",
  "task_id": "T-1502",
  "contract_path": "docs/features/t1502-library.md",
  "commit_sha": "8666f1fad0ce34ea55241677f683faa8ae763b50",
  "contract_sha": "6fdf07234376",
  "observed_at": "2026-12-26T18:51:39.551Z",
  "run": {
    "verify_key": "t1502-workflow:e2e",
    "command": "node docs/verification/t1502/verify-journey.mjs --task T-1502 --reuse",
    "exit_code": 0,
    "output_ref": "docs/verification/t1502/visible-copy.json"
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
        "id": "d45013b26c79",
        "role": "由本次独立数据库写入、页面重新读取的账号组，标识已脱敏"
      }
    ]
  },
  "levels": {
    "logic": {
      "status": "pass",
      "evidence_ref": "docs/verification/t1502/regression.md"
    },
    "surface": {
      "status": "pass",
      "evidence_ref": "docs/verification/t1502/visible-copy.json"
    },
    "journey": {
      "status": "pass",
      "evidence_ref": "docs/verification/t1502/workflow-journey.mjs"
    },
    "experience": {
      "status": "not-requested",
      "evidence_ref": "由真实页面执行和回读。没有用户体验签收或 Windows 原生窗口的人工验收。"
    }
  },
  "checks": [
    {
      "id": "gallery",
      "test_id": "打开素材库，检索并核对选中详情",
      "result": "pass",
      "evidence_ref": "docs/verification/t1502/visible-copy.json · 含特殊字符的标签检索和详情"
    },
    {
      "id": "pages",
      "test_id": "翻页和项目范围保持正确，能返回原页",
      "result": "pass",
      "evidence_ref": "docs/verification/t1502/visible-copy.json · 多页选择、刷新、限定项目、返回原页"
    },
    {
      "id": "projects",
      "test_id": "更新的项目和真实平台一致，旧链接有界结束",
      "result": "pass",
      "evidence_ref": "docs/verification/t1502/visible-copy.json · 当前项目和失效历史链接"
    }
  ],
  "coverage": [
    {
      "condition": "当前项目",
      "result": "pass",
      "evidence_ref": "docs/verification/t1502/visible-copy.json · 当前项目和失效历史链接"
    },
    {
      "condition": "检索",
      "result": "pass",
      "evidence_ref": "docs/verification/t1502/visible-copy.json · 含特殊字符的标签检索和详情"
    },
    {
      "condition": "多页",
      "result": "pass",
      "evidence_ref": "docs/verification/t1502/visible-copy.json · 多页选择、刷新、限定项目、返回原页"
    }
  ],
  "visible_copy": {
    "artifact_path": "docs/verification/t1502/visible-copy.json",
    "artifact_sha256": "6d14c2f20b754846eade641de119f1ac6f81c1a61ca14d60f05171e0559b7717"
  },
  "tdd_red_ref": "docs/verification/t1502/red.txt",
  "open_defects": [],
  "status": "pass"
}
```
