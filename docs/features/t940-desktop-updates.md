# CreatorOS 桌面自动与增量更新

月明于 2026-12-15 要求并行实现两种更新。承接 [T-940](t939-positioning-release.md#双端发布与更新审计) 与 [渠道更新](../superpowers/specs/2026-08-04-channel-package-factory-and-incremental-update.md) 的双签名、渠道隔离、保留旧版和量化网络验收。当前壳内嵌资源摘要，增量只改变传输方式。安装器、完整资源、首启校验和数据归属保持一致。无须替换当前电脑的应用、写用户数据、发布、换密钥或变更线上服务。

```mermaid
flowchart LR
  A[签名安装制品] --> B[生成签名清单与内容块]
  B --> C[客户端核对渠道、系统、签名和版本]
  C --> D[复用本机资源并下载缺块]
  D --> E[重建签名完整包]
  D -->|无收益或重建失败| F[下载原始完整包]
  E --> G[整包摘要和独立签名复核]
  F --> G
  G --> H[等待草稿保存与任务空闲]
  H --> I[用户确认或约定退出时安装]
```

## distribution

T-1505。供现有官方与渠道构建复用，输入与 Tauri 完全相同的原始 .app.tar.gz 或 NSIS setup.exe、外置 .sig、同构建的 sidecar.tar.gz、包身份和更新源。用新 sidecar 与制品的相同连续字节生成复制指令和其余逐字节原文。内容分块，不依赖上一版服务端制品，无须改签应用。拒绝用 DMG、网盘页或没有签名的文件当应用内更新。生成器与签名逻辑分离，真正签名仅在受控进程复用 sign-sidecar.mjs 的 assertSidecarSigningKey，测试用内存临时密钥。无可复用字节、生成无收益时允许只有完整包。验证构建重放、字节一致、绑定身份、非法输入、跨版本插入偏移及变更后复用，限制大包内存。

**协议 v1**

- 目录固定为 `<packageUpdateOrigin>/updates/v2/packages/<packageRef>/<channel>/<target>/`，官方 https://creatoros.aitongban.cloud、creatoros-official、stable。渠道沿用编译计划。target 使用 darwin-aarch64、darwin-x86_64、windows-x86_64。每个对象按此目录下 `objects/<sha256>` 寻址。先写所有对象，验证后原子落最新清单 latest.json，不覆盖其它渠道或平台。
- 清单兼容 Tauri 动态响应 `{version,notes,url,signature,creatoros:{payload,signature}}`，外层 url 为完整包对象地址，外层 signature 为 Tauri .sig 文本去首尾空白。creatoros.payload 是 UTF-8 JSON 原始字节的标准 Base64，内层 signature 为发布根 Ed25519 对 ASCII `CreatorOS/desktop-update/v1`、一个 0 字节与 payload 原始 JSON 字节拼接签名的标准 Base64。内层封闭对象 `{schema:1,packageRef,appIdentifier,expectedChannelRef,channel,target,version,notes,signature,full,delta}`，所有字段必有，signature 为与外层相同的 Tauri 签名，delta 为 null 或 `{recipe,chunks}`，full、recipe 和 chunks 数组元素均为 `{sha256:小写64位十六进制,size:正整数字节数}`。full 对应原制品。完整文件、资源和指令文件分别最多 2147483647 字节，最多 8192 块。清单上限 2 MiB。原始字节双签名，客户端严格比较内外层字段，不采信清单任意 URL。
- chunks 是新 sidecar.tar.gz 顺序原始块，不解压或执行。按内容切分，最小 262144，目标 1048576，最大 4194304 字节。表 G[b] 取单字节 b 的 SHA256 首四字节小端整数。每块 h 从 0 开始，对块内每一字节先做 h = ((h << 1) + G[b]) mod 2^32。长度 n 达最小后，n < 1048576 时低 21 位、否则低 19 位全零就切块，达最大必切，末块可短。相同块只下载一次。
- recipe 为二进制，前 8 字节 ASCII `COSDLT1` 加一个 0 字节，之后按序至 EOF。标签 0 + u32LE 长度 + 对应原文，标签 1 + u32LE 偏移 + u32LE 长度（偏移相对所有 chunks 串接的字节）。禁止零长、越界、未知、溢出、截断或额外输出。重建流严格等于 full。增量无节省就选全量。

## transfer

T-1506。独立 Rust 库 frontend/src-tauri/update-transfer，只使用现有 Rust 依赖，供壳调用。定义上述 Blob、Delta（serde），本机源只读，先按内容索引本包原始 sidecar.tar.gz，估算和返回真实所需下载量。只重用摘要和长度都相符的数据。以包专属 updates 目录缓存已验证对象和按哈希隔离的中间文件，分块流式重建，磁盘空间不足拒绝启动安装。只允许调用方提供的固定源下载器，支持暂停与 Range 续传，服务忽略 Range 或改变内容时安全重下。进度要反映全量回退，下载失败可重试，暂停和磁盘问题不得触发回退下载。增量失败至多一次全量，整包不符不得交付。禁止替换应用和触碰数据文件。给主线提供可测试的传输接口。验收覆盖损坏、重排、重复块、断网、续传、低收益、基线缺失、错误签名资源和两种安装制品。最终独立 minisign 由 T-940 校验。

## ui

T-1507。沿用现有设置页和创作布局，安装完成前持续支持旧清单与固定下载页。Web/SSR 不检查、不发桌面命令。客户端调用 `invoke('desktop_update', {action, mode?, automatic?, requestId?})`，action 为 status/check/download/pause/install/setMode/defer/cancelDefer/cancelExit/confirmInstall，后台检查附加 automatic=true。mode 为 auto/notify/manual，默认 auto 仅后台检查并下载，notify 只检查，manual 仅主动检查。状态由 Rust 持有。所有调用返回 `{phase,mode,version,notes,downloadedBytes,totalBytes,fullBytes,incremental,message,revision,installOnExit,canResume}`。phase 为 idle/checking/current/available/downloading/paused/ready/installing/error/unavailable/repair，version/notes/message 各为 string 或 null，三个 Bytes 数均为非负整数，incremental 为布尔值。repair 代表停机未确认或回滚失败，显示恢复说明和原渠道下载页，不自动重启。unavailable 代表当前构建或服务未接通新清单，手动检查可走旧检查。旧下载页一直使用包内固定来源。状态变化用 `desktop-update-state` 事件推送完整状态，首次/重新挂载读 status，命令与事件竞态不回退。更新已就绪允许稍后、明确安装重启，退出时安装须用户主动预约且退出时再次确认空闲。预约用 action=defer，取消用 cancelDefer，状态增加 installOnExit 布尔值。自动下载不能强制重启。全局只装一份桥，严格模式去重，展示进度、类型、已下载/总量、重试和失败兜底。空闲预检覆盖前台活动、未保存草稿、可取消的 beforeunload，保护正常创作。收到 desktop-update-exit-request 后仅在安全时调用 install，否则调用 cancelExit。安装包准备完成后，desktop-update-install-request 再读草稿与任务，仅在本次有效的安装请求上调用 confirmInstall。无桥回复不得自动安装。保留现有授权解耦公开检查，设置页与全局入口共用同一份状态。

## guards

T-1508。预约退出、立即安装与安装前最后确认都使用现有的 desktopUpdateBlocker。补全未保存的「记一条」、新建项目、AI 编导文字与附件、技能设置、定位、字幕和画面卡片的保护。覆盖成片上传与采用、素材导出和整套下载、资产及批量文件上传。底层公共操作优先使用带 finally 的登记，离开组件但任务仍在时继续保护。只登记简短原因，保护消失后立即放行，不上传文稿，不改变切号与保存行为。预填内容不能造成永久误拦。先用现有组件和操作真实模拟未保存、忙、失败、取消与恢复，再修复并跑通过。不得调用实际浏览器和真实服务。

## drain

T-1509。Shell 在安装前完成双重授权、空闲与创作检查后，还必须拿到本地落盘成功回执。新增仅桌面回环 POST /api/v1/local/update-close，要求现有握手与独立的 x-creatoros-update-stop 请求头，后者必须与进程临时随机值 CREATOROS_UPDATE_STOP_TOKEN 匹配。缺失、非回环、错误凭证一律拒绝，不记录、不持久化、不注入窗口。只读 update-ready 保留不变。新接口先同步暂停新任务领取、计入已开始的领取和写入、阻止新上传渲染，复核现有任务，忙则 409 {closed:false} 并恢复。确认空闲后等待实际 disposer 停止任务、排空会话并关闭数据库，完成才返回 200 {closed:true}。异常用 503 {closed:false}，不能伪造成功、自动重开数据库或为了更新中断正常创作。重复请求幂等，正常退出流程不变。验证竞态、忙后恢复、落盘异常与真实内存持久层关闭。只用隔离测试，不连接用户数据及共享服务。

## integration

T-940。新命令仅允许本机应用窗口，禁用直接 updater 插件权限。使用编译时包级 HTTPS 地址，阻止重定向和未授权来源，不传设备和授权信息。受限授权保留公开检查与手动页，下载和安装重新确认。直接使用 Tauri 的已编译包身份、公钥和平台，读取有界动态响应，校验发布根签名、版本严格递增、包与平台身份、URL、长度和哈希，再独立校验 Tauri 公钥的 minisign 后才能原生安装。安装前重验，保存偏好并恢复缓存。下载和安装互斥，不在主线程运行网络或重建。等待任务结束，未确认安全则保留可用版本。退出前处理 sidecar，安装失败可恢复启动。现有完整安装器下的原生恢复范围照实说明，不声称独立轻壳热替换、运行时单独发版或已经验过双端回滚。增加私有制品打包入口和托管说明，合成与真实构建分开，默认不发布。逐平台实测旧到新、异常回退、草稿、账户与工作区保留，无法执行的安装验收必须另记。执行客户端/发布/Rust 跨语言回归、类型、构建、性能、超时、边界、pmem 和 reconcile，记录实测数据。

退出和安装前的桌面事件携带独立递增正整数 requestId。回执须与当前未完成的请求一致，超时作废。预约中不允许重新检查，手动复查时只有断网保留旧的已验证候选，来源、签名、身份错误或撤回更新会使其失效。安装准备过程中可取消。停机失败或回滚失败不自动拉起未经确认的程序。

发布入口允许随清单签入纯文本更新说明。Mac 从真实更新归档检查 Gatekeeper、开发团队、包身份与嵌套应用。Windows 从实际 NSIS 制品检查版本信息、资源和签名。归档检查失败不影响此前生成的普通手动安装包交付。结果和平台待验项见[实测记录](../verification/t940/README.md)。

### 集成复核

自动模式启动、窗口重新可见与持续运行时由桌面壳按六小时间隔限制检查。连接异常时十分钟内不随窗口切换重复发请求。手动检查不受间隔限制。通过授权后才允许后台下载，公开版本检查保持独立。重新检查可保留已暂停或已下载的同一版本，安装意图不跨进程。下载缓存按完整包校验并在安装前复核。新版页面加载及归档完整性校验均成功后才显示安装完成。Windows 运行环境同时匹配版本与新归档摘要标识，入口没变也不能继续使用旧页面。

授权恢复属于升级后的数据保留回归。旧壳与集成壳都出现了四项同源失败，定位到历史任务改号时改写了已签合成测试样例的身份字段。仅复原原签名对应的合成输入，保留当期样例名称、契约、令牌、生产授权及密钥不变，并重跑完整桌面回归。

## 独立评审修订

2026-12-15，运行时与发布两位评审分别核对源码后确认可实施，并提出以下修订。官方 expectedChannelRef 为 official，渠道值取包身份。HTTP 清单有界读取后再解码，先校验原文签名再解析内层。Tauri 的 check 自身无响应大小上限，安装适配器只能消费已核对的相同元数据。所有块顺序总长度也不得超过 2147483647，重复摘要必须同长，下载量按缺失唯一块和指令计。Range 续传绑定对象、偏移与强 ETag，核对 206 起止和总长，否则安全整取并重验。优化 sidecar 的压缩稳定性，保留现有 tar 解包、签名和手动安装兼容性。原生安装不得用拉起安装器代替新版本首启证明。两个补充动作 cancelDefer、cancelExit 一并纳入动作表，installOnExit 进入所有状态。任务在等待、安装失败和主动取消时分别保留清晰反馈。
