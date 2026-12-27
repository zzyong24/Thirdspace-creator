# 历史任务的回读、写入和事件归属

在 `a82724f17` 上加测试，真实内存 PGlite 先得到 63 项通过、6 项失败。三项绑定返回 `22023 cannot set path in scalar`，另外三种聊天任务错误地接受了工具事件。将一层序列化对象作为数据库的字符串保存可以复现。没有读取客户数据库，也无法由此推算线上存量。

|输入|改前|改后|
|---|---|---|
|入队后、领取前把完整任务保存为字符串|可领取，首次绑定失败|可领取、绑定并读回，身份变更仍拒绝|
|Codex 首次写入以及已包含其他调用的旧任务|局部写入失败|保留原附件、其他调用和未知字段，回合、工具、用量及模型事实均可读回|
|执行任务、业务任务、两侧都只在字符串中带聊天标记|会接收混入的工具事件|整批拒绝，正常正文仍从第一个位置写入|
|无关的普通业务字符串|合法的非聊天任务可继续|同样可继续，不强制转换无关字段|

只有拿到行锁并通过对象校验后，写入才允许解开一层旧值。识别流事件归属时对旧字符串沿用列解码器，常规任务保持投影查询。普通正文无额外查询。未迁移数据，未更改任务归属、权限或重试规则。

## 复验

从仓库根目录执行以下命令。七个文件共 104 项通过，包含保留的常规输入、参数大小、锁、冲突、过期执行、撤销和回读检查。

```sh
cd backend
node node_modules/vitest/vitest.mjs run \
  src/modules/execution/execution-stream.service.test.ts \
  src/modules/execution/execution-codex-call.service.test.ts \
  src/modules/execution/execution-model-identity.service.test.ts \
  src/modules/execution/execution-lease.service.test.ts \
  src/modules/execution/execution-chat-model-identity.service.test.ts \
  src/modules/execution/execution-codex-chat-tool.test.ts \
  src/modules/execution/codex-read-recovery.test.ts --maxWorkers=1 --retry=0 --no-cache
```
