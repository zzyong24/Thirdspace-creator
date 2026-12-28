# 原生工作台与对话框跨窗口验证

Mac 与 Windows 使用同一份产品代码和桌面测试脚本。各端通过产品接口新建空账号组并重启读回，记录[22 组可见文案](visible-copy.json)及[实际尺寸](../t1530/data)。检查分栏、下拉菜单、草稿和快捷操作。窗口由应用自身调整，控件事件在应用内触发，截图通过后台桌面接口采集。账号组与页面布局来自真实独立库，开发授权和模型上游仅用于隔离联调。

[失败对照和复验](README.md) · [双端计时、截图与边界](../t1530/README.md)

```frontend-validation
{
  "schema": "frontend-validation/v1",
  "task_id": "T-1531",
  "contract_path": "docs/features/t1531-desktop-scale.md",
  "commit_sha": "41cfe05562d2b896c699df0f050a4c711162eb7e",
  "contract_sha": "7b57a312e018",
  "observed_at": "2026-12-28T00:23:00.754Z",
  "run": {
    "verify_key": "t1531-desktop:e2e",
    "command": "node docs/verification/t1531/verify.mjs",
    "exit_code": 0,
    "output_ref": "docs/verification/t1531/visible-copy.json"
  },
  "environment": {
    "surface": "desktop-app",
    "runtime": "CreatorOS 1.2.0 原生桌面联调客户端，Mac WKWebView 21623.1.14.11.9，Windows WebView2 159.0.4402.78",
    "viewports": [
      {
        "width": 1280,
        "height": 800,
        "result": "pass"
      },
      {
        "width": 760,
        "height": 480,
        "result": "pass"
      },
      {
        "width": 1920,
        "height": 1080,
        "result": "pass"
      },
      {
        "width": 3440,
        "height": 900,
        "result": "pass"
      },
      {
        "width": 3440,
        "height": 1440,
        "result": "pass"
      }
    ]
  },
  "data": {
    "mode": "non-fixture",
    "witnesses": [
      {
        "id": "b9a01442d863",
        "role": "Mac 独立库经产品客户端创建、重启后回读的空账号组，标识已脱敏"
      },
      {
        "id": "1b091671f456",
        "role": "Windows 独立库经产品客户端创建、重启后回读的空账号组，标识已脱敏"
      }
    ]
  },
  "levels": {
    "logic": {
      "status": "pass",
      "evidence_ref": "docs/verification/t1531/README.md"
    },
    "surface": {
      "status": "pass",
      "evidence_ref": "docs/verification/t1531/visible-copy.json"
    },
    "journey": {
      "status": "pass",
      "evidence_ref": "docs/verification/t1530/README.md"
    },
    "experience": {
      "status": "not-requested",
      "evidence_ref": "桌面实测与截图复核，未记录用户亲自确认。"
    }
  },
  "checks": [
    {
      "id": "workspace",
      "test_id": "工作台按窗口缩放文字与入口",
      "result": "pass",
      "evidence_ref": "docs/verification/t1531/visible-copy.json · workspace 双端实测"
    },
    {
      "id": "assistant",
      "test_id": "助手跨屏保留草稿与发送按钮",
      "result": "pass",
      "evidence_ref": "docs/verification/t1531/visible-copy.json · assistant 双端实测"
    },
    {
      "id": "position",
      "test_id": "定位消息区与操作仍可用",
      "result": "pass",
      "evidence_ref": "docs/verification/t1531/visible-copy.json · position 双端实测"
    }
  ],
  "coverage": [
    {
      "condition": "常规窗口",
      "result": "pass",
      "evidence_ref": "docs/verification/t1531/visible-copy.json · 工作台 1280×800"
    },
    {
      "condition": "小窗口",
      "result": "pass",
      "evidence_ref": "docs/verification/t1531/visible-copy.json · 工作台 760×480"
    },
    {
      "condition": "超宽屏",
      "result": "pass",
      "evidence_ref": "docs/verification/t1531/visible-copy.json · 工作台 3440×1440"
    },
    {
      "condition": "输入保留",
      "result": "pass",
      "evidence_ref": "docs/verification/t1531/visible-copy.json · 助手与定位跨三档窗口"
    }
  ],
  "visible_copy": {
    "artifact_path": "docs/verification/t1531/visible-copy.json",
    "artifact_sha256": "d8f5edbb5e752b913ff2f7bcf340b54936e20d9000edcb09ce0825284a424f25"
  },
  "tdd_red_ref": "docs/verification/t1531/before-mac.json、mac-title.json、mac-popper.json",
  "open_defects": [],
  "status": "pass"
}
```
