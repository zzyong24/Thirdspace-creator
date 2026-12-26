# T-1503 保护分镜草稿与稿件版本

在分镜与文本视图间切换，核对取消操作后输入仍在，保存并刷新后正文和版本一致。在多篇文章之间选择第二篇，重新导航时不会退回首篇。

在提交 `8666f1fad` 上以独立数据库启动本机服务，通过 Ego Lite 操作。覆盖 1440×900、800×600、3440×1370，共 9 个检查点，每项检查路由忙碌状态、横向溢出和显示文字。项目验收命令逐项对照显示文字。未写入客户资料或发布到外部平台。

详见[界面回读](visible-copy.json)和[失败样例](red.txt)。性能和资源结论另见[双端对照](../t1502/results.html)，开发服务读回未计入生产耗时。

本页核验界面操作和实际显示内容。Windows 的 LED-053 中有一项 HyperFrames 命令行测试无法完成执行前隔离检查。快速只读对账还报告了范围外的 T-1434 官网历史回执摘要不符，以及看板大小和 T-1420 行长警告，详见[联合回归与限制](../t1502/regression.md)。

```frontend-validation
{
  "schema": "frontend-validation/v1",
  "task_id": "T-1503",
  "contract_path": "docs/features/t1503-authoring.md",
  "commit_sha": "8666f1fad0ce34ea55241677f683faa8ae763b50",
  "contract_sha": "324a96f4ed60",
  "observed_at": "2026-12-26T18:52:16.854Z",
  "run": {
    "verify_key": "t1503-workflow:e2e",
    "command": "node docs/verification/t1502/verify-journey.mjs --task T-1503 --reuse",
    "exit_code": 0,
    "output_ref": "docs/verification/t1503/visible-copy.json"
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
        "id": "2720cb9a4326",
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
      "evidence_ref": "docs/verification/t1503/visible-copy.json"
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
      "id": "keep",
      "test_id": "编辑分镜后切换视图不会静默丢稿",
      "result": "pass",
      "evidence_ref": "docs/verification/t1503/visible-copy.json · 切换视图前可取消，输入仍在"
    },
    {
      "id": "save",
      "test_id": "保存后刷新仍能找回稿件，检查版本",
      "result": "pass",
      "evidence_ref": "docs/verification/t1503/visible-copy.json · 刷新稿件后正文与版本一致"
    },
    {
      "id": "target",
      "test_id": "当前文章链接不切到其他文章",
      "result": "pass",
      "evidence_ref": "docs/verification/t1503/visible-copy.json · 多篇文章中重按导航保留第二篇"
    }
  ],
  "coverage": [
    {
      "condition": "切换视图",
      "result": "pass",
      "evidence_ref": "docs/verification/t1503/visible-copy.json · 切换视图前可取消，输入仍在"
    },
    {
      "condition": "刷新稿件",
      "result": "pass",
      "evidence_ref": "docs/verification/t1503/visible-copy.json · 刷新稿件后正文与版本一致"
    },
    {
      "condition": "多篇文章",
      "result": "pass",
      "evidence_ref": "docs/verification/t1503/visible-copy.json · 多篇文章中重按导航保留第二篇"
    }
  ],
  "visible_copy": {
    "artifact_path": "docs/verification/t1503/visible-copy.json",
    "artifact_sha256": "790c769230a54ad2475a3b1a5480f7fdb6bdc1636a60572e6519c5efb69bba4d"
  },
  "tdd_red_ref": "docs/verification/t1503/red.txt",
  "open_defects": [],
  "status": "pass"
}
```
