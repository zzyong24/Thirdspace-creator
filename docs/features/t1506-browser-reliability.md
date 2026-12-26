# 浏览器自动化失效恢复与执行稳定性

2026-12-26。按用户最新优先级，收束素材专项，优先处理浏览器自动化。目标是授权任务在真实可用的页面上完成，出错时能恢复或给出明确的下一步。保持原有功能、权限、账号组、会话隔离和资源上限。

## 设计与边界

沿浏览器进程、上下文和页面的实际所有者查启动、关闭、掉线、超时与重叠请求。对照历史失败及当前调用链。先用失败用例证明原因。可在原端口内可靠修复时优先复用现有实现。若存在无法隔离或稳定复现且无法修复的驱动缺陷，先在同一任务和故障集验证替代实现，再基于兼容性、恢复、资源与维护成本决定是否替换。架构、对外契约、数据归属或支持平台变化须先记录取舍和独立评审。

只允许确定可重放的读取在现有预算内有界恢复。用户取消后不重放，写入与发布结果不明时不盲重试，权限、验证或登录失败按现有交互处理。不得因某一任务关闭共享会话、用户标签或其他任务。没有新增常驻服务、轮询、第三方依赖或账号凭据。回归时遵守用户浏览器工具限制，不操作真实账号或对外发布。

同一用户和域的开窗、确认、取消、移除和旧登录导入须避免相互覆盖。继续按已有用户归属保存登录，本机旧目录仅归本机用户。文件或数据库处理失败时要保留真实失败，不向界面回报已成功移除或取消。刷新不能恢复已经移除的档案。列表仅合并现有查找和移除能覆盖的键，不扩展登录注入或删除范围。

保留现有请求、JSON 和旧客户端兼容性。本机设置页和同源路由用可选的 `X-CreatorOS-Vault-Scope` 标记服务端核定用户的缓存分区，避免同名域的状态串用。标记只用于区分显示缓存和防止旧页操作新用户，不能认领用户或授予权限。服务端始终按原会话取用户，收到不相符的分区时拒绝旧页请求。没有分区时保持原有 API 可用，界面不读写跨挂载缓存。不迁移归属不明的旧缓存，不存入站点凭据，不发起额外探测。

同一用户的两个设置页可以先后打开同一站点的登录窗口。每次开窗成功时，服务端用可选响应头 `X-CreatorOS-Vault-Window` 返回本次窗口的临时标记。新版页面只在本次确认或取消的同名请求头回传，服务端在原用户和主域的维护队列内、任何补关或取走窗口之前核对。标记随窗口及其未完成的关窗操作保留，只有匹配的请求可继续该窗口的清理。标记不授予权限，不写入数据库、页面缓存、日志或 JSON，不增加请求、轮询或定时器。没有标记的旧端沿用原有行为，明确移除整个站点仍按原有用户和域名权限执行。

若窗口已被替换、过期或已关闭，旧页面带标记的确认或取消收到 HTTP 412，只撤下本次待确认提示并允许重新登录。保留网站列表和原徽标，不写入登录、不触发新窗口的关闭或补关。用户分区不符仍优先按 HTTP 409 处理。覆盖同用户同域先开 A 再开 B，A 的确认和取消均不得影响 B，B 仍能确认一次。另测 B 关窗失败后仅 B 能补关、过期窗口与迟到请求、无标记兼容及显式移除。

同一用户和主域的维护队列内，待登录时不争抢窗口。没有可用的登录记录和可回查旧目录时，状态查询不启动浏览器、不创建档案。保留数据库独有登录的检查和旧目录独有登录的导入。无法读取数据库时反馈故障，保留旧徽标。已绑定分区的页面不能用缺失或不同分区的回执覆盖当前显示。

首次读取列表、登录完成后的列表更新或移除确认失败时，用户可以直接重新加载网站列表。重载只读取站点清单，不逐站启动浏览器。服务端确认已切换用户时立即撤下旧列表，丢弃原窗口与队列的迟到回执；显式重载才读取新用户的数据。

等待中的读取、维护和启动请求取消或超时后必须离队。仍在运行的操作继续保护档案，只有确认已退出才允许复用。未交付的上下文注入超时只做关窗，迟到结果不再安装脚本、写回或触发删除。登录过期的清理保留，重复请求不得为未结束的关窗累积操作。

网站登录保管库首次读取时只显示正在读取，成功后区分空列表和已有登录。首次读取失败不能显示零个网站或提供无效的展开、刷新操作。重载仍只读取列表，保留已输入的网址。同一窗口内，普通加载、空列表和折叠摘要共用行高，避免输入框与下方卡片在首次回读时突然移动。保持窄窗换行和真实错误提示。

## 验收

从真实调用方和持有者复现并记录失效，再验证对应正常路径、并发、取消、关闭与后续任务。两台机器使用一致的输入和受控故障，分开报告生产逻辑、替身、浏览器实测和未覆盖项。核对重放次数、结果、资源释放、失败样例、类型、LED-053 和边界检查。仅保留复测所需的精简证据，及时关闭测试进程并清理本轮可重建数据。

```frontend-journey-contract
{
  "schema": "frontend-journey-contract/v2",
  "task_id": "T-1506",
  "watched_paths": [
    "docs/features/t1506-browser-reliability.md",
    "ai-worker/src/execution/research-worker-tools.test.ts",
    "ai-worker/src/execution/research-worker-tools.ts",
    "ai-worker/src/runtime/browser/baidu-search-page.test.ts",
    "ai-worker/src/runtime/browser/baidu-search-page.ts",
    "ai-worker/src/runtime/browser/browser-pool.ts",
    "ai-worker/src/runtime/browser/browser-wait.ts",
    "ai-worker/src/runtime/browser/browser-search-fallback.ts",
    "ai-worker/src/runtime/browser/chromium-guard-lifecycle.test.ts",
    "ai-worker/src/runtime/browser/chromium-guard.ts",
    "ai-worker/src/runtime/browser/search-browser.protocol.test.ts",
    "ai-worker/src/runtime/browser/search-browser.ts",
    "ai-worker/src/runtime/browser/shared-read-browser-session.test.ts",
    "ai-worker/src/runtime/browser/shared-read-browser-session.ts",
    "ai-worker/src/runtime/browser/url-guard.ts",
    "ai-worker/src/runtime/browser/web-capture.ts",
    "ai-worker/src/runtime/browser/web-session.ts",
    "backend/src/modules/browser-sessions/browser-sessions.repository.ts",
    "backend/src/modules/browser-sessions/browser-sessions.service.test.ts",
    "backend/src/modules/browser-sessions/browser-sessions.service.ts",
    "frontend/src/app/api/web-session/route.test.ts",
    "frontend/src/app/api/web-session/route.ts",
    "frontend/src/features/settings/web-session-vault-card.test.tsx",
    "frontend/src/features/settings/web-session-vault-card.tsx",
    "frontend/src/server/ai/search/browser-search-fallback.test.ts",
    "frontend/src/server/ingestion/browser-pool.test.ts",
    "frontend/src/server/ingestion/chromium-guard.test.ts",
    "frontend/src/server/ingestion/douyin-cdp.test.ts",
    "frontend/src/server/ingestion/douyin-cdp.ts",
    "frontend/src/server/ingestion/douyin-request-gateway.test.ts",
    "frontend/src/server/ingestion/douyin-request-gateway.ts",
    "frontend/src/server/ingestion/web-session-maintenance.test.ts",
    "frontend/src/server/ingestion/web-session-maintenance.ts",
    "frontend/src/server/persistence-client.ts",
    "frontend/src/server/persistence-client.web-session.test.ts",
    "docs/verification/t1497/app-harness.mjs",
    "docs/verification/t1502/seed-workflow.mjs",
    "docs/verification/t1502/verify-journey.mjs",
    "docs/verification/t1502/workflow-journey.mjs",
    "docs/verification/t1506/vault-journey.mjs"
  ],
  "copy_guard": {
    "forbid_internal_ids": true
  },
  "required_checks": [
    {
      "id": "list",
      "test_id": "隔离保管库按域列出本机旧目录，展开后可见"
    },
    {
      "id": "remove",
      "test_id": "确认本次移除成功，其他网站仍保留"
    },
    {
      "id": "reload",
      "test_id": "重新进入页面读取列表，不启动额外登录或状态探测"
    }
  ],
  "viewports": [
    {
      "width": 1440,
      "height": 900
    },
    {
      "width": 800,
      "height": 600
    },
    {
      "width": 3440,
      "height": 1370
    }
  ],
  "required_conditions": [
    "本机网站列表",
    "单站移除回执",
    "刷新后回读"
  ],
  "coherence_groups": []
}
```
