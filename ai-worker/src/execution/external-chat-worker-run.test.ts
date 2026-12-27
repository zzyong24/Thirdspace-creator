import {describe,it,expect,vi} from 'vitest';
import {convertToModelMessages,type UIMessage} from 'ai';
import {externalChatPrompt,runExternalChatInWorker} from './external-chat-worker-run';
import {chatWorkerInputSchema, chatToolProviderName, codexAcpBinding, type WorkerPort} from '@creatoros/contract/execution-worker';
import {buildForcedToolInstruction, buildForcedToolSequenceInstruction} from '../runtime/chat/chat-loop-policy';
const prompt=(messages:unknown[])=>externalChatPrompt({system:'当前动态工具',messages} as Parameters<typeof externalChatPrompt>[0]);
describe('原Codex prompt历史消费者',()=>{
 it('真实SDK两回合转换保原工具调用/JSON回执与顺序，不把合法历史当附件',async()=>{
  const output={kind:'work.editor.candidate',candidate:{kind:'native_scene',tracks:[{id:'track',elements:[{id:'clip',trimStart:120000,duration:600000}]}]},summary:'仅候选，尚未采纳'};
  const messages=await convertToModelMessages([
   {id:'u1',role:'user',parts:[{type:'text',text:'裁头一秒'}]},
   {id:'a1',role:'assistant',parts:[{type:'text',text:'先读真实作品'},{type:'tool-work.editor.propose',toolCallId:'original-call',state:'output-available',input:{baseDigest:'sha256:real',candidate:{kind:'typed_patch'}},output}]},
   {id:'u2',role:'user',parts:[{type:'text',text:'同一脚本继续生成文章图文'}]},
  ] as UIMessage[],{ignoreIncompleteToolCalls:true});
  const result=prompt(messages);expect(result).toContain('历史工具调用记录');expect(result).toContain('历史工具回执记录');
  for(const message of messages)if(Array.isArray(message.content))for(const part of message.content)if(part.type==='tool-call'||part.type==='tool-result')expect(result).toContain(JSON.stringify(part));
  expect(result.indexOf('裁头一秒')).toBeLessThan(result.indexOf('original-call'));
  expect(result.indexOf('original-call')).toBeLessThan(result.lastIndexOf('同一脚本继续生成文章图文'));
  expect(result).toContain('不是本轮执行或授权');
 });
 it('普通string/text原样保留，混合assistant文字与原调用保序',()=>{
  const result=prompt([{role:'user',content:'完整原文\n不改'},{role:'assistant',content:[{type:'text',text:'先说明'},{type:'tool-call',toolCallId:'call',toolName:'work.editor.read',input:{scope:'selection'}},{type:'text',text:'后说明'}]}]);
  expect(result).toContain('user：\n完整原文\n不改');expect(result.indexOf('先说明')).toBeLessThan(result.indexOf('历史工具调用记录'));expect(result.indexOf('历史工具调用记录')).toBeLessThan(result.indexOf('后说明'));
 });
 it.each([
  {role:'user',content:[{type:'image',image:'data:image/png;base64,AA=='}]},
  {role:'user',content:[{type:'file',data:'abc',mediaType:'audio/wav'}]},
  {role:'user',content:[{type:'tool-call',toolCallId:'x',toolName:'work.editor.read',input:{}}]},
  {role:'assistant',content:[{type:'tool-result',toolCallId:'x',toolName:'work.editor.read',output:{type:'json',value:{}}}]},
  {role:'tool',content:[{type:'tool-result',toolCallId:'x',toolName:'work.editor.read',output:{type:'content',value:[{type:'media',data:'AA==',mediaType:'image/png'}]}}]},
  {role:'assistant',content:[{type:'future-part',text:'未知协议'}]},
  {role:'assistant',content:[{type:'tool-call',toolCallId:' ',toolName:'work.editor.read',input:{}}]},
  {role:'assistant',content:[{type:'tool-call',toolCallId:'x',toolName:'',input:{}}]},
  {role:'tool',content:[{type:'tool-result',toolCallId:'',toolName:'work.editor.read',output:{type:'json',value:{}}}]},
  {role:'tool',content:[{type:'tool-result',toolCallId:'x',toolName:'  ',output:{type:'text',value:'原回执'}}]},
 ])('直接多媒体/结果媒体/未知/错角色仍明确拒绝 %#',message=>{
  expect(()=>prompt([message])).toThrow(expect.objectContaining({outcome:'waiting_user',errorCode:'CODEX_INPUT_MODALITY_UNSUPPORTED'}));
 });
});

it('真实SDK用户已授权inline图片转换后可交原生输入，URL和错角色仍拒绝',async()=>{
 const messages=await convertToModelMessages([{id:'image-user',role:'user',parts:[{type:'text',text:'看图'},{type:'file',mediaType:'image/png',url:'data:image/png;base64,AA=='}]}] as UIMessage[]);
 const images:Array<{url:string}>=[];expect(externalChatPrompt({system:'原任务',messages:JSON.parse(JSON.stringify(messages))} as Parameters<typeof externalChatPrompt>[0],images)).toContain('用户图片 1');expect(images).toEqual([{url:'data:image/png;base64,AA=='}]);
 for(const image of ['https://evil.invalid/x.png','file:///private/image.png','data:image/png;base64,not-base64'])expect(()=>externalChatPrompt({system:'',messages:[{role:'user',content:[{type:'image',image}]}]} as any,[])).toThrow();
 expect(()=>externalChatPrompt({system:'',messages:[{role:'assistant',content:[{type:'image',image:'data:image/png;base64,AA=='}]}]} as any,[])).toThrow();
});

// T-1523 使用同一批冻结输入走两个真实 Worker 入口，只替换宿主进程和账本边界。
const host = vi.hoisted(() => ({ session: vi.fn(), native: vi.fn(), acp: vi.fn(), bridge: vi.fn() }));
vi.mock("./codex-app-server", async original => ({
  ...await original<typeof import("./codex-app-server")>(), createControlledCodexSession: host.session,
}));
vi.mock("./codex-native-turn", () => ({ runCodexNativeTurn: host.native, recoverCodexNativeTurn: vi.fn() }));
vi.mock("./codex-acp-host", () => ({ createCodexAcpHost: host.acp }));
vi.mock("./external-task-mcp-bridge", () => ({ startExternalTaskMcpBridge: host.bridge }));

type Engine = "native" | "acp";
const frozenTools = [
  { name: "topic.enrich", effect: "proposal", execution: "worker.structured-node" },
  { name: "brief.fill", effect: "proposal" },
  { name: "work.creation.read", effect: "none" },
  { name: "work.creation.propose", effect: "proposal" },
  { name: "context.publications", effect: "none" },
  { name: "cover.generate", effect: "committed", execution: "host.task-submit" },
  { name: "material.generate", effect: "committed", execution: "host.task-submit" },
].map(tool => ({ ...tool, version: "v1", description: tool.name, parameters: { type: "object" } }));
const hostTools = frozenTools.map(t => ({
  name: t.name, version: t.version, description: t.description, inputSchema: t.parameters,
})).reverse();
const originalResult = {
  type: "tool-result", toolName: "brief.fill", toolCallId: "old",
  output: { type: "json", value: { title: "原回执\n不改 topic.enrich", adopted: false } },
};

async function captureAction(engine: Engine, action: { forcedTool?: string; forcedToolSequence?: string[] }, tools = hostTools, denied = false) {
  for (const boundary of Object.values(host)) boundary.mockReset();
  const input = chatWorkerInputSchema.parse({
    kind: "chat.run", executionEngine: "codex", operationKey: "action", capability: "copilot.assist",
    userId: "u", accountId: "a", conversationId: "c", sourceMessageId: "m",
    system: "原业务说明", maxSteps: 6, maxOutputTokens: 128, tools: frozenTools, ...action,
    ...(engine === "acp" ? { externalAgentBinding: codexAcpBinding } : {
      modelRoutingVersion: 2, requestedModel: "selected", codexNativeImageGeneration: false,
    }),
    messages: [
      { role: "assistant", content: [{ type: "tool-call", toolCallId: "old", toolName: "brief.fill", input: {} }] },
      { role: "tool", content: [originalResult] },
      { role: "user", content: [{ type: "text", text: "原问题\n不改 cover.generate" }, { type: "image", image: "data:image/png;base64,AA==" }] },
    ],
  });
  const callId = "root", sessionId = "thread", turnId = "turn";
  const ports = vi.fn(async (port: WorkerPort, value: unknown) => {
    const data = value as Record<string, unknown>;
    switch (port) {
      case "reserveExternalChatTurn": return { callId, status: "reserved" };
      case "resolveModelCredential": return {
        engine: "codex", protocolKind: "codex-app-server", runtimeVersion: "0.159.3", requestedModel: "selected",
      };
      case "listExternalTaskTools": return { tools };
      case "prepareExternalChatThread": return { callId, status: "reserved", sessionId };
      case "startExternalChatTurn": return { callId, status: "started", sessionId };
      case "recordExternalChatProviderTurn": return { callId, status: "started", sessionId, providerTurnId: turnId };
      case "bindCodexCall":
      case "recordCodexToolCall": return {};
      case "checkChatToolApproval": return { status: "denied", reason: "用户拒绝" };
      case "reserveAgenticTool": return { callId: "blocked", status: "reserved", toolName: "topic_enrich", input: {} };
      case "startAgenticTool": return { callId: "blocked", status: "started" };
      case "settleAgenticTool": return { callId: "blocked", status: data.status };
      case "settleExternalChatTurn": return { callId, status: data.status };
      default: throw Error("测试中不得实际执行工具 " + port);
    }
  });
  const refusal = { status: "blocked", sideEffect: "none", error: { code: "permission" } };
  host.session.mockResolvedValue({ authenticated: true, mcpNames: [], rpc: { close: async () => {} } });
  host.native.mockImplementation(async options => {
    await options.onThread(sessionId);
    await options.onAdmission(sessionId);
    await options.onTurn(turnId);
    if (denied) {
      const result = await options.onTool("new-call", "topic_enrich", {});
      expect(result.success).toBe(false);
      expect(JSON.parse(result.text)).toMatchObject(refusal);
    }
    return { sessionId, providerTurnId: turnId, text: "仅返回文字", usage: null };
  });
  host.bridge.mockResolvedValue({ configuration: { name: "task" }, close: async () => {} });
  const permission = vi.fn(async () => ({ outcome: "cancel" }));
  const acpPrompt = vi.fn(async (..._args: unknown[]) => {
    if (denied) {
      const result = await host.bridge.mock.calls[0]![0].call("executeExternalTaskTool", {
        turnCallId: callId, toolCallId: "new-call", toolName: "topic.enrich", input: {},
      });
      expect(result).toMatchObject({ outcome: refusal });
    }
    host.acp.mock.calls[0]![4]({ sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "仅返回文字" } } });
    return { stopReason: "end_turn" };
  });
  host.acp.mockResolvedValue({
    protocolVersion: 1, onPermissionRequest: permission,
    client: { createSession: async () => ({ sessionId }), prompt: acpPrompt, waitForSessionUpdatesIdle: async () => {}, close: async () => {} },
  });

  await runExternalChatInWorker(input, new AbortController().signal, ports);
  expect(ports.mock.calls.filter(([name]) => name === "listExternalTaskTools")).toHaveLength(1);
  expect(ports.mock.calls.filter(([name]) => name === "startExternalChatTurn")).toHaveLength(1);
  expect(ports.mock.calls.filter(([name]) => name === "settleExternalChatTurn")).toHaveLength(1);
  expect(ports.mock.calls.some(([name]) => name === "executeExternalTaskTool")).toBe(false);
  for (const port of ["checkChatToolApproval", "reserveAgenticTool", "settleAgenticTool"]) {
    expect(ports.mock.calls.filter(([name]) => name === port)).toHaveLength(denied ? 1 : 0);
  }
  let promptText: string;
  if (engine === "native") {
    expect(host.native).toHaveBeenCalledTimes(1);
    const options = host.native.mock.calls[0]![0];
    expect(options.tools.map((tool: { name: string }) => tool.name)).toEqual(tools.map(t => chatToolProviderName(t.name)));
    expect(options.images).toEqual([{ url: "data:image/png;base64,AA==" }]);
    promptText = options.prompt;
  } else {
    expect(acpPrompt).toHaveBeenCalledTimes(1);
    expect(host.acp.mock.calls[0]![3]).toEqual(tools.map(t => t.name));
    const [, content, , , authorize] = acpPrompt.mock.calls[0]!;
    expect(authorize).toBe(permission);
    expect(content).toEqual([{ type: "text", text: expect.any(String) }, { type: "image", mimeType: "image/png", data: "AA==" }]);
    promptText = (content as [{ text: string }])[0].text;
  }
  const base = externalChatPrompt(input, []);
  expect(promptText).toContain(JSON.stringify(originalResult));
  expect(promptText).toContain("原问题\n不改 cover.generate");
  expect(promptText.startsWith(base)).toBe(true);
  return promptText.slice(base.length);
}

describe.each(["native", "acp"] as const)("[T-1523] %s 指定动作", engine => {
  const registered = (name: string) => engine === "native" ? chatToolProviderName(name) : name;
  it.each(["topic.enrich", "brief.fill"])("单步 %s 使用本次注册的真名", async forcedTool => {
    expect(await captureAction(engine, { forcedTool })).toBe("\n\n" + buildForcedToolInstruction(registered(forcedTool)));
  });
  it.each([
    { sequence: ["work.creation.read", "work.creation.propose"] },
    { sequence: ["context.publications", "cover.generate"] },
    { sequence: ["material.generate"] },
  ])("只附加一次完整有序的 $sequence", async ({ sequence }) => {
    const extra = await captureAction(engine, { forcedTool: sequence[0], forcedToolSequence: sequence });
    expect(extra).toBe("\n\n" + buildForcedToolSequenceInstruction(sequence.map(registered)));
  });
  it("即使用户指定工具，审批拒绝仍只产生无副作用的拒绝回执", async () => {
    const forcedTool = "topic.enrich";
    const extra = await captureAction(engine, { forcedTool }, hostTools, true);
    expect(extra).toBe("\n\n" + buildForcedToolInstruction(registered(forcedTool)));
  });
  it("单工具被撤下也不从历史记录恢复权限", async () => {
    const extra = await captureAction(engine, { forcedTool: "brief.fill" }, []);
    expect(extra).toContain("指定操作未完成");
    expect(extra).not.toContain("本轮硬性");
  });
  it("普通聊天即便有工具历史也不附加指令", async () => {
    expect(await captureAction(engine, {})).toBe("");
  });
  it.each(["缺前置", "缺后续", "版本变化", "同名编码"] as const)("%s 时不能强制剩余工具或降级为单步", async cause => {
    const read = "context.publications", write = "cover.generate";
    const listed = hostTools.flatMap(tool => {
      if (tool.name === write && cause === "缺后续") return [];
      if (tool.name !== read) return [tool];
      if (cause === "缺前置") return [];
      if (cause === "版本变化") return [{ ...tool, version: "v2" }];
      if (cause === "同名编码") return [{ ...tool, name: "context_publications" }];
      return [tool];
    });
    const extra = await captureAction(engine, { forcedTool: read, forcedToolSequence: [read, write] }, listed);
    expect(extra).toContain("指定操作未完成");
    expect(extra).not.toContain("本轮硬性");
    expect(extra).not.toContain(registered(write));
  });
});

it("[T-1523] 原生名称映射碰撞时不能默认选择最后一个工具", async () => {
  const original = hostTools.find(t => t.name === "topic.enrich")!;
  const colliding = { ...original, name: "topic_enrich" };
  const extra = await captureAction("native", { forcedTool: original.name }, [colliding, original]);
  expect(extra).toContain("指定操作未完成");
  expect(extra).not.toContain("本轮硬性");
});
