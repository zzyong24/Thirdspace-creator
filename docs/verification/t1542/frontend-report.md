# 桌面新版提醒旅程验收

使用[实际发行清单](../t1539/latest.json)和 Windows 原始签名包，在 Mac 本机 WebKit 与托管 Windows 的 WebView2 里各启动四次。1440×900 走首次自动检查，800×600 走手动检查。每组延后后重开，设置始终保留有效入口。两端共 19 处可见内容。

[首轮回归](regression.txt)、[修复后回归](../t1543/regression.txt)和[复验方法](README.md)列明独立窗口、联网、工作保护及安装回退的测试边界。未操作个人 Windows 电脑或替换日用软件。

```frontend-validation
{
  "schema": "frontend-validation/v1",
  "task_id": "T-1542",
  "contract_path": "docs/features/t1542-update-notice.md",
  "commit_sha": "0f752bd270e42ede27c6cd6e01edc7a698fbb477",
  "contract_sha": "b354a197c92c",
  "observed_at": "2026-12-29T05:22:06.316Z",
  "run": {
    "verify_key": "t1542-update-notice:e2e",
    "command": "node docs/verification/t1542/verify.mjs --reuse",
    "exit_code": 0,
    "output_ref": "docs/verification/t1542/visible-copy.json"
  },
  "environment": {
    "surface": "desktop-app",
    "runtime": "Tauri 2.11.5，macOS 26.2 arm64 WebKit 21623.1.14.11.9，Windows Server 2025 x64 WebView2 158.0.4370.61，独立验收窗口",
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
      }
    ]
  },
  "data": {
    "mode": "non-fixture",
    "witnesses": [
      {
        "id": "c22c2e004c94",
        "role": "1.3.2 实际发布的更新清单，原生 Mac 判定为手动升级"
      },
      {
        "id": "46c9ae1ba763",
        "role": "1.3.2 实际 Windows x64 安装包，先验签再进入待安装状态"
      }
    ]
  },
  "levels": {
    "logic": {
      "status": "pass",
      "evidence_ref": "docs/verification/t1543/regression.txt"
    },
    "surface": {
      "status": "pass",
      "evidence_ref": "docs/verification/t1542/visible-copy.json"
    },
    "journey": {
      "status": "pass",
      "evidence_ref": "docs/verification/t1542/verify.mjs"
    },
    "experience": {
      "status": "not-requested",
      "evidence_ref": "受控原生窗口实测，不代替用户在个人电脑上的人工观感验收。"
    }
  },
  "checks": [
    {
      "id": "offer",
      "test_id": "发现新版即展示版本和实际更新方式",
      "result": "pass",
      "evidence_ref": "docs/verification/t1542/visible-copy.json · Mac 1440 发现新版、Mac 800 发现新版、Windows 1440 发现新版、Windows 800 发现新版"
    },
    {
      "id": "details",
      "test_id": "展开说明并能返回更新操作",
      "result": "pass",
      "evidence_ref": "docs/verification/t1542/visible-copy.json · Mac 1440 展开说明、Mac 800 展开说明、Windows 1440 展开说明、Windows 800 展开说明"
    },
    {
      "id": "later",
      "test_id": "延后同一版并保留手动入口",
      "result": "pass",
      "evidence_ref": "docs/verification/t1542/visible-copy.json · Mac 1440 延后提醒、Mac 800 延后提醒、Windows 1440 延后提醒、Windows 800 延后提醒"
    },
    {
      "id": "reopen",
      "test_id": "重开后读回同一版本的延后结果",
      "result": "pass",
      "evidence_ref": "docs/verification/t1542/visible-copy.json · Mac 1440 重开后读回、Mac 800 重开后读回、Windows 1440 重开后读回、Windows 800 重开后读回"
    },
    {
      "id": "protection",
      "test_id": "Windows 校验完成后，有任务或编辑未保存时禁止重启",
      "result": "pass",
      "evidence_ref": "docs/verification/t1542/visible-copy.json · Windows 800 校验完成、Windows 800 正在工作、Windows 800 未保存编辑"
    }
  ],
  "coverage": [
    {
      "condition": "正式版本信息",
      "result": "pass",
      "evidence_ref": "docs/verification/t1542/README.md"
    },
    {
      "condition": "小窗口",
      "result": "pass",
      "evidence_ref": "docs/verification/t1542/visible-copy.json"
    },
    {
      "condition": "手动更新入口",
      "result": "pass",
      "evidence_ref": "docs/verification/t1542/mac.json"
    },
    {
      "condition": "延后读回",
      "result": "pass",
      "evidence_ref": "docs/verification/t1542/windows.json"
    }
  ],
  "visible_copy": {
    "artifact_path": "docs/verification/t1542/visible-copy.json",
    "artifact_sha256": "fe3db4bd48646503b26565fcd4f1ca8b34ddc5ebd74113975f2e0ad3fdc914ba"
  },
  "tdd_red_ref": "docs/verification/t1542/red.txt",
  "open_defects": [],
  "status": "pass"
}
```
