import {beforeEach, expect, it, vi} from "vitest";
import type {LanguageModelV4, LanguageModelV4StreamPart} from "@ai-sdk/provider";
import {chatWorkerInputSchema, workerPortInputSchemas, type WorkerPort} from "@creatoros/contract/execution-worker";
import {runChatInWorker} from "./chat-worker-run";

// 保留真实 Pi、工具审批、账本协议和搜索准备流程。只替换供应商与浏览器执行器。
const fixture = vi.hoisted(() => ({model: vi.fn(), create: vi.fn()}));
vi.mock("../runtime/provider-factory", () => ({modelFor: fixture.model}));
vi.mock("./research-worker-tools", () => ({createResearchWorkerTools: fixture.create}));
const input = chatWorkerInputSchema.parse({
  kind: "chat.run", executionEngine: "pi", capability: "copilot.assist", operationKey: "turn",
  userId: "user", accountId: "account", conversationId: "conversation", sourceMessageId: "message",
  system: "如实作答", messages: [{role: "user", content: "你好"}], maxSteps: 4, maxOutputTokens: 128,
  tools: [{name: "material.gather", execution: "worker.research", effect: "none", version: "fixture",
    description: "搜索", parameters: {type: "object", properties: {query: {type: "string"}}}}],
});
const spec = {apiFormat: "openai_chat" as const, baseUrl: null, model: "memory", token: "unused"};
const output = {status: "ok", summary: "查询完成", data: {results: []}, error: null, sideEffect: "none", evidence: [], continuation: null};
const resource = () => ({execute: vi.fn(async () => output), close: vi.fn(async () => {})});
beforeEach(() => {
  fixture.model.mockReset();
  fixture.create.mockReset().mockImplementation(resource);
});

function turn(options: {queries?: string[]; denied?: boolean; unavailable?: boolean; replay?: boolean; cancelOnPrepare?: boolean} = {}) {
  const controller = new AbortController();
  const events: string[] = [];
  let calls = 0;
  const model: LanguageModelV4 = {
    specificationVersion: "v4", provider: "memory", modelId: "memory", supportedUrls: {},
    async doGenerate() {throw Error("UNEXPECTED_GENERATE");},
    async doStream() {
      if (++calls > (options.queries?.length ?? 0) + 1) throw Error("UNEXPECTED_RETRY");
      const query = options.queries?.[calls - 1], id = "search-" + (calls - 1);
      const content: LanguageModelV4StreamPart[] = query !== undefined
        ? [{type: "tool-call", toolCallId: id, toolName: "material_gather", input: JSON.stringify({query})}]
        : [{type: "text-start", id: "a"}, {type: "text-delta", id: "a", delta: "你好！"}, {type: "text-end", id: "a"}];
      const usage = {inputTokens: {total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0}, outputTokens: {total: 1, text: 1, reasoning: 0}};
      return {stream: new ReadableStream<LanguageModelV4StreamPart>({start(stream) {
        stream.enqueue({type: "stream-start", warnings: []});
        content.forEach(part => stream.enqueue(part));
        stream.enqueue({type: "finish", usage, finishReason: {unified: query !== undefined ? "tool-calls" : "stop", raw: "fixture"}});
        stream.close();
      }})};
    },
  };
  fixture.model.mockReturnValueOnce(model);
  const call = vi.fn(async (port: WorkerPort, raw: unknown) => {
    events.push(port);
    if (port === "readCheckpoint") return {revision: 0, ledgerSequence: 0, messages: [], uncheckpointedReceipts: [], recovery: "ready"};
    if (port === "reserveGenerationCall") return {callId: workerPortInputSchemas.reserveGenerationCall.parse(raw).operationKey, status: "reserved"};
    if (port === "appendStreamEvents") {
      const batch = workerPortInputSchemas.appendStreamEvents.parse(raw);
      return {nextIndex: batch.startIndex + batch.chunks.length, lastSequence: 1};
    }
    if (port === "reserveAgenticTool") {
      const {toolCallId} = workerPortInputSchemas.reserveAgenticTool.parse(raw);
      const toolName = "material_gather";
      return {callId: toolCallId, toolName, input: {}, status: options.replay ? "settled" : "reserved",
        ...(options.replay && {receipt: {schemaVersion: 1, kind: "tool", toolCallId, toolName, output}})};
    }
    const {callId, status} = raw as {callId: string; status: string};
    if (port === "startCall" || port === "startAgenticTool") return {callId, status: "started"};
    if (port === "settleGenerationCall" || port === "settleAgenticTool") return {callId, status};
    if (port === "prepareChatResearch") {
      if (options.cancelOnPrepare) controller.abort();
      return {available: !options.unavailable, query: options.queries?.[Number(callId.split("-")[1])], count: 10};
    }
    if (port === "settleChatResearch") {
      const {observation} = workerPortInputSchemas.settleChatResearch.parse(raw);
      return observation.status === "ok" ? output : {...output, status: observation.status, error: observation.error, summary: observation.summary};
    }
    throw Error("UNEXPECTED_PORT: " + port);
  });
  const result = runChatInWorker(input, spec, controller.signal, {call, approve: async () => {
    events.push("approval");
    return options.denied ? "denied" : "approved";
  }});
  return {result, events, call, controller};
}

it.each([
  {label: "普通回复"}, {label: "用户拒绝", queries: ["原查询"], denied: true},
  {label: "回放已结算工具", queries: ["原查询"], replay: true},
  {label: "搜索不可用", queries: ["原查询"], unavailable: true}, {label: "空查询", queries: [""]},
])("Pi 目录包含搜索时，$label 不加载浏览器执行器", async options => {
  const {result} = turn(options);
  await expect(result).resolves.toMatchObject({outcome: "completed", message: {parts: expect.arrayContaining([{type: "text", text: "你好！", state: "done"}])}});
  expect(fixture.create).not.toHaveBeenCalled();
});

it("宿主复核后再初始化，同轮共用一次，两个并行会话各自关闭", async () => {
  const resources = [resource(), resource()];
  resources.forEach(item => fixture.create.mockReturnValueOnce(item));
  let started!: () => void, release!: () => void;
  const searching = new Promise<void>(resolve => {started = resolve;});
  const resume = new Promise<void>(resolve => {release = resolve;});
  resources[0]!.execute.mockImplementationOnce(async () => {started(); await resume; return output;});
  const first = turn({queries: ["一", "二"]});
  await searching;
  const second = turn({queries: ["一", "二"]});
  try {
    await expect(second.result).resolves.toMatchObject({outcome: "completed"});
    expect(resources[0]!.close).not.toHaveBeenCalled();
    expect(resources[1]!.close).toHaveBeenCalledTimes(1);
  } finally { release(); }
  await expect(first.result).resolves.toMatchObject({outcome: "completed"});
  expect(fixture.create).toHaveBeenCalledTimes(2);
  for (const {events, call} of [first, second]) {
    const index = fixture.create.mock.calls.findIndex(([deps]) => deps.call === call);
    const prepared = call.mock.calls.findIndex(([port]) => port === "prepareChatResearch");
    expect(events).toContain("approval");
    expect(events.indexOf("approval")).toBeLessThan(events.indexOf("prepareChatResearch"));
    expect(fixture.create.mock.invocationCallOrder[index]).toBeGreaterThan(call.mock.invocationCallOrder[prepared]!);
    expect(resources[index]!.execute).toHaveBeenCalledTimes(2);
    expect(resources[index]!.close).toHaveBeenCalledTimes(1);
  }
});

it("宿主准备时取消不初始化，也不提交搜索结果", async () => {
  const {result, events} = turn({queries: ["一"], cancelOnPrepare: true});
  await expect(result).rejects.toBeDefined();
  expect(events).toContain("prepareChatResearch");
  expect(events).not.toContain("settleChatResearch");
  expect(fixture.create).not.toHaveBeenCalled();
});

it.each(["取消", "执行异常"])("进入搜索后%s仍关闭一次，执行结果未知时不伪造浏览器修复回执", async reason => {
  const search = resource();
  fixture.create.mockReturnValueOnce(search);
  const {result, events, controller} = turn({queries: ["原查询"]});
  search.execute.mockImplementationOnce(async () => {
    if (reason === "取消") controller.abort();
    throw Error("查询已开始");
  });
  await expect(result).rejects.toMatchObject({outcome: "unknown_result", errorCode: "TOOL_REQUIRES_RECONCILIATION"});
  expect(events).not.toContain("settleChatResearch");
  expect(search.execute).toHaveBeenCalledTimes(1);
  expect(search.close).toHaveBeenCalledTimes(1);
});

it("初始化失败保留浏览器修复回执，不重复搜索或暴露内部异常", async () => {
  fixture.create.mockImplementation(() => {throw Error("private details");});
  const {result, call} = turn({queries: ["一"]});
  await expect(result).rejects.toMatchObject({outcome: "waiting_user", errorCode: "CHAT_TOOL_REQUIRES_USER"});
  expect(fixture.create).toHaveBeenCalledTimes(1);
  expect(call.mock.calls.filter(([port]) => port === "settleChatResearch")).toMatchObject([
    ["settleChatResearch", {observation: {status: "blocked", recoveryState: "browser_runtime_unavailable"}}],
  ]);
  expect(JSON.stringify(call.mock.calls)).not.toContain("private details");
});
