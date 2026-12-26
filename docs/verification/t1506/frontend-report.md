# T-1506 浏览器自动化失效恢复与执行稳定性

使用隔离目录中的测试网站档案验证登录管理。展开列表后移除指定项，核对回执、其余条目以及刷新后的状态。未打开外部网站登录窗口。

在提交 `8666f1fad` 上以独立数据库启动本机服务，通过 Ego Lite 操作。覆盖 1440×900、800×600、3440×1370，共 9 个检查点，每项检查路由忙碌状态、横向溢出和显示文字。项目验收命令逐项对照显示文字。未写入客户资料或发布到外部平台。

详见[界面回读](visible-copy.json)和[失败样例](red.txt)。性能和资源结论另见[双端对照](../t1502/results.html)，开发服务读回未计入生产耗时。

本页核验界面操作和实际显示内容。Windows 的 LED-053 中有一项 HyperFrames 命令行测试无法完成执行前隔离检查。快速只读对账还报告了范围外的 T-1434 官网历史回执摘要不符，以及看板大小和 T-1420 行长警告，详见[联合回归与限制](../t1502/regression.md)。

```frontend-validation
{
  "schema": "frontend-validation/v1",
  "task_id": "T-1506",
  "contract_path": "docs/features/t1506-browser-reliability.md",
  "commit_sha": "8666f1fad0ce34ea55241677f683faa8ae763b50",
  "contract_sha": "caf98ef9b53e",
  "observed_at": "2026-12-26T18:45:25.709Z",
  "run": {
    "verify_key": "t1506-workflow:e2e",
    "command": "node docs/verification/t1502/verify-journey.mjs --task T-1506 --reuse",
    "exit_code": 0,
    "output_ref": "docs/verification/t1506/visible-copy.json"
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
        "id": "8cb701102fac",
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
      "evidence_ref": "docs/verification/t1506/visible-copy.json"
    },
    "journey": {
      "status": "pass",
      "evidence_ref": "docs/verification/t1506/vault-journey.mjs"
    },
    "experience": {
      "status": "not-requested",
      "evidence_ref": "由真实页面执行和回读。没有用户体验签收或 Windows 原生窗口的人工验收。"
    }
  },
  "checks": [
    {
      "id": "list",
      "test_id": "隔离保管库按域列出本机旧目录，展开后可见",
      "result": "pass",
      "evidence_ref": "docs/verification/t1506/visible-copy.json · 本机网站列表"
    },
    {
      "id": "remove",
      "test_id": "确认本次移除成功，其他网站仍保留",
      "result": "pass",
      "evidence_ref": "docs/verification/t1506/visible-copy.json · 单站移除回执"
    },
    {
      "id": "reload",
      "test_id": "重新进入页面读取列表，不启动额外登录或状态探测",
      "result": "pass",
      "evidence_ref": "docs/verification/t1506/visible-copy.json · 刷新后回读"
    }
  ],
  "coverage": [
    {
      "condition": "本机网站列表",
      "result": "pass",
      "evidence_ref": "docs/verification/t1506/visible-copy.json · 本机网站列表"
    },
    {
      "condition": "单站移除回执",
      "result": "pass",
      "evidence_ref": "docs/verification/t1506/visible-copy.json · 单站移除回执"
    },
    {
      "condition": "刷新后回读",
      "result": "pass",
      "evidence_ref": "docs/verification/t1506/visible-copy.json · 刷新后回读"
    }
  ],
  "visible_copy": {
    "artifact_path": "docs/verification/t1506/visible-copy.json",
    "artifact_sha256": "d49cc216fd416ecb377eef1a74141ddd03d190059d6500108eab3dddd8b6afba"
  },
  "tdd_red_ref": "docs/verification/t1506/red.txt",
  "open_defects": [],
  "status": "pass"
}
```
