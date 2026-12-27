# T-1513 · Codex 账号发现与会话启动

```research-first-gate/v2
{
  "schema": "research-first-gate/v2",
  "task_id": "T-1513",
  "research_task_id": "T-1513",
  "status": "validated",
  "problem_statement": "同版账号读取在 Windows 上重复出现数秒等待。区分本地进程启动、账号路由发现和后续目录检查。",
  "failure_family": "codex-session-discovery-latency",
  "observed_invariant": "不能因每次新建应用端的执行环境，重复等待与本次执行无关的初始化；每次真实执行仍须核对当前登录、配置、能力和权限。",
  "trigger_kinds": [
    "external-capability-unknown"
  ],
  "paused_actions": [
    "further-production-changes",
    "broadened-workaround",
    "repeated-full-system-runs",
    "irreversible-operations"
  ],
  "evidence": {
    "authoritative": [
      {
        "kind": "source-code",
        "ref": "https://github.com/openai/codex/blob/rust-v0.159.3/codex-rs/app-server/src/request_processors/account_processor/workspace_routing.rs",
        "claim": "读取账号时会按授权代际检查工作区路由。同进程同键的发现请求可以合并，切换身份后必须重新确认。"
      },
      {
        "kind": "source-code",
        "ref": "https://github.com/openai/codex/blob/rust-v0.159.3/codex-rs/login/src/auth/manager.rs#L2219-L2261",
        "claim": "进程内认证快照与外部登录变化不同步。同进程读取很快，不能直接跨任务复用它判定当前用户。"
      }
    ],
    "local": [
      {
        "kind": "code",
        "path": "ai-worker/src/execution/codex-app-server.ts",
        "locator": "createControlledCodexSession / readAccount",
        "observation": "建立受控进程后调用 account/read，只有该方法的 -32603 触发一次重读。"
      }
    ],
    "experiments": [
      {
        "question": "两个系统上是否都主要耗在进程初始化指令？",
        "command": "cd frontend && node --import tsx ../docs/verification/t1507/codex-session.mjs --local 6",
        "environment": "macOS arm64 与 Windows x64，Node 25.9.0、Codex 0.159.3，用已登录账号，未建线程或调用模型。",
        "result": "Windows 账号读取中位数 10261 毫秒，Mac 1427 毫秒。每次仅一次账号读取。",
        "artifact_path": "docs/research/t1513/baseline.json",
        "artifact_sha256": "9e85537eb914cbe0fae1503036ffd17d76742b1ca734e1414cd4ab131a0ccee4"
      },
      {
        "question": "同一进程连续读取、全新进程读取和空登录对照，耗时是否一致？",
        "command": "cd frontend && node --import tsx ../docs/research/t1513/session.mjs --paired 4",
        "environment": "Mac arm64 与 Windows x64，Node 25.9.0、Codex 0.159.3。每端 4 个独立已登录进程、4 个临时空目录进程，交替顺序，不启动模型回合。",
        "result": "同进程首次与第二次读取中位数，Windows 4157 和 7 毫秒，Mac 1426 和 12 毫秒。已登录时均有工作区路由，空登录两端中位数均低于 4 毫秒。",
        "artifact_path": "docs/research/t1513/paired.json",
        "artifact_sha256": "4a4ef9a08f22a5a401ee859556ebdede9d6b2419d5db8c9f29ca7ece5bb3bf57"
      }
    ]
  },
  "validation": {
    "timebox_minutes": 210,
    "max_experiments": 2,
    "acceptance_criteria": [
      {
        "name": "新进程内各步骤时间占比",
        "target": "双端各六次，逐轮确认账号读取超过受控会话总耗时的一半且没有第二次重读。",
        "measurement": "cd frontend && node --import tsx ../docs/verification/t1507/codex-session.mjs --local 6",
        "observed": "Windows 账号读取中位数 10261 毫秒，Mac 1427 毫秒。每次仅一次账号读取。",
        "verify_key": "t1513-session",
        "evidence_path": "docs/research/t1513/baseline.json",
        "evidence_sha256": "9e85537eb914cbe0fae1503036ffd17d76742b1ca734e1414cd4ab131a0ccee4"
      },
      {
        "name": "隔离账号路由发现与一般本地 RPC",
        "target": "两端各四对，登录进程首读耗时大于同进程再次读取的 50 倍，未登录无路由，不发送模型回合。",
        "measurement": "cd frontend && node --import tsx ../docs/research/t1513/session.mjs --paired 4",
        "observed": "同进程首次与第二次读取中位数，Windows 4157 和 7 毫秒，Mac 1426 和 12 毫秒。已登录时均有工作区路由，空登录两端中位数均低于 4 毫秒。",
        "verify_key": "t1513-session",
        "evidence_path": "docs/research/t1513/paired.json",
        "evidence_sha256": "4a4ef9a08f22a5a401ee859556ebdede9d6b2419d5db8c9f29ca7ece5bb3bf57"
      }
    ],
    "resume_criteria": "两组原始测量可用同一校验程序复核。仅恢复最小实现和针对性验证，不将同进程二次读取当作跨任务复用许可，也不以此推算端到端提速。"
  },
  "decision_impacts": [
    "none"
  ],
  "decision_ids": [],
  "options": [
    {
      "id": "avoid-duplicate-bootstrap",
      "outcome": "合并可以证明重复的非计费准备，保留新进程真实认证。优先消除一次操作内重复的远端发现和不必要的配置进程。",
      "tradeoffs": "单次必要的工作区路由检查仍受远端线路影响。退回原流程时不得增加账号读取、线程或模型调用次数。",
      "scope": "只在所选能力、配置与执行授权仍逐次可验的路径采用。",
      "falsified_by": "探针与执行要求不一致且不能分别核验，切换登录未识别，或实测启动次数与等待均无改善。"
    },
    {
      "id": "reuse-server",
      "outcome": "多个任务复用同一进程，可命中进程内工作区缓存。",
      "tradeoffs": "存在外部登出后仍持有旧身份、跨任务污染和驻留资源风险。",
      "scope": "仅限隔离对照，不能直接投入生产。",
      "falsified_by": "官方实现读取进程内身份快照，无法证明每次取得最新登录。"
    },
    {
      "id": "change-network",
      "outcome": "改变代理或固定网络路径可能改变远端耗时。",
      "tradeoffs": "缺少具体网络层归因，擅自改变用户线路会破坏配置和信任边界。",
      "scope": "保留原线路，不应用。",
      "falsified_by": "无法保证同等配置、身份和连通性。"
    }
  ],
  "recommendation": "avoid-duplicate-bootstrap"
}
```

## 证据及判断

```text
点击发送 → 读取设置与可用模型 → 执行进程 → 核对配置 → 读取账号 → 创建临时线程 → 核对工具 → 模型回合
                                              └─ ChatGPT 工作区路由首次发现需要远端响应
```

[随包版本的实现](https://github.com/openai/codex/blob/rust-v0.159.3/codex-rs/app-server/src/request_processors/account_processor/workspace_routing.rs#L157-L417) 在关闭主动刷新时仍会查询工作区路由。命中同进程的发现结果只需几毫秒。身份来自进程内快照，跨请求沿用快照无法保证外部登出立即生效。保留每次执行所需的真实检查。

两端硬件、账号和网络条件没有做同机交叉，不能归因给 Windows 内核、某个代理、网络丢包或服务端中的某一项。各组六次和四次的中位数差异显示网络波动明显。Mac 有一次建线程耗时 2603 毫秒，后续三次为 122 到 133 毫秒，保留全部样本。诊断脚本在建线程后额外查询了一次模型目录，用于拆分耗时。普通文本执行不需要这次目录查询。

可在仓库根运行 `node docs/research/t1513/verify.mjs` 复算。[基线](baseline.json) 与 [配对实验](paired.json) 均未发送模型回合，不代表点击到首段时延。

