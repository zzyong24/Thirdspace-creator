/**
 * Behavior tests for the AI Copilot composer (page-specs §16; T-004 ChatBox slice 1).
 *
 * The composer is now driven by `useChat` (@ai-sdk/react) streaming against `/api/chat`
 * (NOT the old createMessage→poll-listMessages loop). These tests mock `@ai-sdk/react`'s
 * `useChat` so the composer can be exercised in jsdom WITHOUT a real stream (real streaming
 * needs a dev server + model key — covered by the server-side assembly unit tests instead).
 * They assert: submit calls `sendMessage({text})` + clears the composer; `stop()` shows
 * while streaming; the dashboard 继续任务 feed still works; and a `topic.generate` tool result
 * renders an in-chat candidate card that adopts through the candidates.create confirm gate.
 */

import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {loadAssistantEngine,loadModelRouting,writeAssistantEngine} from "./assistant-engine";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHAT_MODEL_RETRY_PAUSED, CHAT_MODEL_RETRY_PAUSED_MESSAGE } from "@creatoros/contract/provider-error-detail";
import * as messageText from "./copilot-message-text";

const listTasks = vi.fn();
const getTask = vi.fn();
const observeHistory = vi.fn();
const createCandidate = vi.fn();
// 会话持久化(本切片):读回历史 / 历史记录列表 走这两个契约读 op。
const listMessages = vi.fn();
const listConversations = vi.fn();
// T-039b @项目引用:输入 @ 弹项目列表走这个只读 op。
const listProjects = vi.fn();
const getPreferences = vi.fn();
const getModelRouting = vi.fn();
const patchPreferences = vi.fn();
const getPositioningCenter = vi.fn();
const getEveryInfra = vi.fn();

// 「继续」 routing uses next/navigation's useRouter; mock it so the island mounts
// under the test renderer (no real app-router provider).
const routerPush = vi.fn();
const routerRefresh = vi.fn();
const openExternalUrl = vi.fn();
vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: (...args: unknown[]) => openExternalUrl(...args),
}));
// slice 2:面板读 ?surface & ?fn 装配 ChatContext + 预调工具。默认 query 无 fn(不自动预调),
// 个别用例改 mockSearch 注入 fn 断言预调。
let mockSearch = "copilot=open";
vi.mock("next/navigation", () => ({
  usePathname: () => "/",
  useRouter: () => ({
    push: routerPush,
    replace: vi.fn(),
    back: vi.fn(),
    refresh: routerRefresh,
  }),
  useSearchParams: () => new URLSearchParams(mockSearch),
}));

const createLearning = vi.fn();
const commandExecutionTasks = vi.fn();
vi.mock("@/lib/contract-client", () => ({
  client: {
    // GAP-COP-feed: the 最近任务 / 继续任务 feeds load from the real op on mount.
    commandExecutionTasks: (...args: unknown[]) => commandExecutionTasks(...args),
    getExecutionTask: async ({params}:{params:{taskId:string}}) => ({
      id:params.taskId,kind:"ai_task",ownerType:"ai_task",runtimeStatus:"waiting_user",attempt:3,errorCode:CHAT_MODEL_RETRY_PAUSED,
    }),
    listAITasks: (...args: unknown[]) => listTasks(...args),
    getTask: (...args: unknown[]) => getTask(...args),
    // T-004: in-chat candidate adoption goes through the candidates.create confirm gate.
    createCandidate: (...args: unknown[]) => createCandidate(...args),
    // slice 2:复盘经验候选采纳 → learnings.create 直采门。
    createLearning: (...args: unknown[]) => createLearning(...args),
    // 会话持久化:二次进入读回 + 历史记录列表。
    listMessages: (...args: unknown[]) => listMessages(...args),
    listConversations: (...args: unknown[]) => listConversations(...args),
    // T-039b @项目引用:项目补全下拉的数据源。
    listProjects: (...args: unknown[]) => listProjects(...args),
    getPreferences: (...args: unknown[]) => getPreferences(...args),
    getModelRouting: (...args: unknown[]) => getModelRouting(...args),
    patchPreferences: (...args: unknown[]) => patchPreferences(...args),
    getPositioningCenter: (...args: unknown[]) => getPositioningCenter(...args),
    getEveryInfra: (...args: unknown[]) => getEveryInfra(...args),
  },
}));

// Mock useChat so the composer can be driven deterministically (no real /api/chat stream).
// `sendMessage` is captured; `messages` / `status` are injected per-test via the controls.
const sendMessage = vi.fn();
const stop = vi.fn();
const setMessages = vi.fn();
let mockMessages: Array<{
  id: string;
  role: "user" | "assistant";
  metadata?: {execution:{executionTaskId:string;status:string;attempt?:number}};
  parts: Array<Record<string, unknown>>;
}> = [];
let mockStatus = "ready";
// [T-231⑩] error/regenerate 可注入:断言「出错 → 重试按钮 → regenerate()」通路。
const regenerate = vi.fn();
let mockError: Error | null = null;
let mockCurrentTaskId: string | null = null;
let initialChatTransport: { body?: unknown } | null = null;
// T-954：真实组件已改用持久 Chat 会话；替身仍保留首个 transport 检查发送时上下文。
let mockedLiveSession: object | null = null;
vi.mock("./live-chat-session", () => ({
  acquireLiveChatSession: () => () => {},
  getLiveChatSession: () => {
    mockedLiveSession ??= {
      chat: { messages: [], status: "ready", stop, regenerate },
      control: {
        fetch: vi.fn(),
        observeHistory,
        cancel: vi.fn(async () => true),
        currentTaskId: vi.fn(() => mockCurrentTaskId),
        get originalBusinessTaskId(){return mockCurrentTaskId==="resumable"?"saved-task":null;},
        get originalTask(){return mockCurrentTaskId==="resumable"?{executionTaskId:mockCurrentTaskId,conversationId:"c",sourceMessageId:"u"}:null;},
      },
      conversationId: null,
      epoch: 0,
      executionEngine: "pi",
      sourceEngines: new Map(),
      get transport() { return initialChatTransport; },
      set transport(value: { body?: unknown } | null) { initialChatTransport ??= value; },
    };
    return mockedLiveSession;
  },
}));
vi.mock("@ai-sdk/react", () => ({
  useChat: (options?: { transport?: { body?: unknown } }) => {
    // AI SDK 的对话实例在首次挂载时持有 transport。测试故意保留第一个
    // transport，用来复现「右侧 chip 已更新，真实请求却还读首帧旧上下文」。
    if (!initialChatTransport && options?.transport) {
      initialChatTransport = options.transport;
    }
    return {
      messages: mockMessages,
      sendMessage: (...args: unknown[]) => sendMessage(...args),
      stop: (...args: unknown[]) => stop(...args),
      status: mockStatus,
      // 读回把历史喂 setMessages —— 捕获它断言二次进入读回。
      setMessages: (...args: unknown[]) => setMessages(...args),
      regenerate: (...args: unknown[]) => regenerate(...args),
      error: mockError,
    };
  },
}));

import {
  AICopilotContent,
  createOneShotFunctionKey,
  copilotMarkdownPlugins,
} from "./ai-copilot-content";
import type { CopilotContentViewModel } from "./ai-copilot-content";

afterEach(() => cleanup());

const VM: CopilotContentViewModel = {
  scenario: "default",
  kind: "ai-copilot",
  loading: false,
  error: null,
  prompt: "",
  chips: [
    { id: "chip-1", label: "帮我写脚本开场", icon: "wand" },
    { id: "chip-2", label: "分析竞品", icon: "file-search" },
  ],
  recommendedCommands: [],
  recentTasks: [],
  continuingTasks: [],
  quickEntries: [],
  smartRecommendations: [],
};

beforeEach(async () => {
  // 引擎偏好以真实后端读/写回执为准；每例从明确Pi服务值开始，不借本地缓存造就绪。
  getPreferences.mockReset();
  getPreferences.mockResolvedValue({assistantExecutionEngine:'pi'});
  getModelRouting.mockReset();
  // 原持久偏好投影：choices仍null，不造v2能力或改变legacy请求engine。
  getModelRouting.mockImplementation(async()=>({schemaVersion:1,revision:0,choices:null,legacyExecutionEngine:(await getPreferences()).assistantExecutionEngine,effectiveChoices:{},capabilities:[]}));
  patchPreferences.mockReset();
  patchPreferences.mockImplementation(async (request: {body: {assistantExecutionEngine: 'pi'|'codex'}}) => {
    const result={assistantExecutionEngine:request.body.assistantExecutionEngine};
    getPreferences.mockResolvedValue(result);
    return result;
  });
  getEveryInfra.mockReset().mockResolvedValue({configured:false});
  getPositioningCenter.mockReset();
  getPositioningCenter.mockResolvedValue({ profile: null, currentStatement: null });
  mockedLiveSession = null;
  listTasks.mockReset();
  getTask.mockReset();
  observeHistory.mockReset().mockReturnValue(true);
  commandExecutionTasks.mockReset().mockResolvedValue({});
  listTasks.mockResolvedValue([]);
  createCandidate.mockReset();
  createCandidate.mockResolvedValue({ id: "cand-1" });
  createLearning.mockReset();
  createLearning.mockResolvedValue({ id: "learn-1" });
  routerPush.mockReset();
  routerRefresh.mockReset();
  openExternalUrl.mockReset();
  sendMessage.mockReset();
  stop.mockReset();
  setMessages.mockReset();
  listMessages.mockReset();
  listMessages.mockResolvedValue([]);
  listConversations.mockReset();
  listConversations.mockResolvedValue([]);
  listProjects.mockReset();
  listProjects.mockResolvedValue([]);
  mockMessages = [];
  mockStatus = "ready";
  mockSearch = "copilot=open";
  regenerate.mockReset();
  mockError = null;
  mockCurrentTaskId = null;
  initialChatTransport = null;
  // 每个用例从干净的会话存档起步(前一个用例可能写过 localStorage)。
  try {
    window.localStorage.clear();
    // 本文件发送用例使用合法空组前提；服务/引擎仍是明示fixture，不代真实授权。
    window.localStorage.setItem("creatoros:current-group", "fixture-valid-empty-group");
  } catch {
    /* noop */
  }
  await loadModelRouting(true);
  await loadAssistantEngine(true);
});

describe("AI Copilot composer behavior (useChat-driven, T-004)", () => {
  it("上翻时助手的下一条及增量不会抢走阅读位置，主动追问或换会话重新跟随",()=>{
    const user=(id:string)=>({id,role:"user" as const,parts:[{type:"text",text:id}]});
    const reply=(id:string,text:string)=>({id,role:"assistant" as const,parts:[{type:"text",text}]});
    mockMessages=[user("u"),reply("a","首段")];
    const view=render(<AICopilotContent viewModel={VM}/>);
    const scroll=view.container.querySelector<HTMLElement>('[data-slot="copilot-message-scroll"]')!;
    Object.defineProperties(scroll,{scrollHeight:{value:2000},clientHeight:{value:200}});
    const readAbove=()=>{scroll.scrollTop=20;fireEvent.scroll(scroll);};
    const update=(next:typeof mockMessages)=>{
      mockMessages=next;
      view.rerender(<AICopilotContent viewModel={VM}/>);
      return scroll.scrollTop;
    };
    readAbove();
    expect(update([...mockMessages,reply("b","续段")])).toBe(20);
    expect(update([...mockMessages.slice(0,-1),reply("b","续段已更新")])).toBe(20);
    expect(update([...mockMessages,user("u2")])).toBe(2000);
    readAbove();
    expect(update([user("other"),reply("new","另一条对话")])).toBe(2000);
    scroll.scrollTop=1760;fireEvent.scroll(scroll);
    expect(update([...mockMessages,reply("next","追答")])).toBe(2000);
  });
  it("消息追加跨过分批阈值时保留之前的链接焦点和原节点",()=>{
    mockMessages=Array.from({length:48},(_,i)=>({id:"keep-"+i,role:"assistant",parts:[{type:"text",text:"[查看来源](https://example.invalid/"+i+")"}]}));
    const view=render(<AICopilotContent viewModel={VM}/>);
    const list=screen.getByLabelText("助手活动记录");
    const link=list.querySelector("a")!;
    link.focus();
    expect(link).toHaveFocus();
    mockMessages=[...mockMessages,{id:"keep-48",role:"user",parts:[{type:"text",text:"补充一句"}]}];
    view.rerender(<AICopilotContent viewModel={VM}/>);
    expect(list.querySelector("a")).toBe(link);
    expect(link).toHaveFocus();
  });

  it("助手正文只用一个容器渲染气泡，保留表格、链接、删除线和列表", () => {
    mockMessages=[{id:"table",role:"assistant",parts:[{type:"text",
      text:"**来源**\n\n- a\n- b\n\n| 来源 | 内容 |\n| --- | --- |\n| https://example.invalid/ | ~~草稿~~ 已完成 |",
    }]}];
    const view=render(<AICopilotContent viewModel={VM}/>);
    const row=view.container.querySelector('[data-slot=copilot-message][data-role=assistant]')!;
    const body = row.querySelector("[data-slot=copilot-markdown]");
    expect(body?.querySelector("table del")).toHaveTextContent("草稿");
    expect(body?.querySelector("a")).toHaveAttribute("href","https://example.invalid/");
    expect(body?.querySelector("a")).toHaveAttribute("rel","noreferrer");
    expect(body?.querySelectorAll("ul li")).toHaveLength(2);
    expect(body?.parentElement===row).toBe(true);
    expect(body).toHaveClass("rounded-lg","bg-surface-muted","px-2.5","py-1.5");
  });

  it("只省略不可能用到的 GFM 插件，普通正文、扩展语法与全量解析一致", () => {
    const plain = [
      "你好，下一步请告诉我你的目标。",
      "**建议**\n\n- 先看 *第一步*\n- 再看第二步",
      "# 标题\n\n> 引用\n\n`代码`",
      "标题\n---\n\n正文",
    ];
    const extended = [
      "甲 | 乙\n---|---\n一 | 二", "甲\n:---:\n内容",
      "联系 a@example.test 或 www.example.test", "https://example.test/path",
      "a&#64;example&#46;test", "www\\.example.test", "~~旧稿~~ 或 ~校对~",
      "引用[^1]\n\n[^1]: **说明**", "- [x] 复核\n- [ ] 交付",
      "[来源](https://example.test/)", "<kbd>Enter</kbd>",
    ];
    for (const text of [...plain, ...extended]) {
      const plugins = copilotMarkdownPlugins(text);
      expect(plugins, text).toEqual(plain.includes(text) ? undefined : [remarkGfm]);
      expect(renderToStaticMarkup(<ReactMarkdown remarkPlugins={plugins}>{text}</ReactMarkdown>), text)
        .toEqual(renderToStaticMarkup(<ReactMarkdown remarkPlugins={[remarkGfm]}>{text}</ReactMarkdown>));
    }
  });

  it("长历史保留完整富文本和操作，输入时不再重拼未变消息，流式尾行可更新",async()=>{
    mockMessages=Array.from({length:100},(_,index)=>({
      id:"long-"+index,role:index%2?"assistant":"user",
      parts:[{type:"text",text:index%2?`**答复 ${index}**\n\n- 细节 [来源](https://example.invalid/${index})`:`问题 ${index}`}],
    }));
    const join=vi.spyOn(messageText,"joinCopilotMessageText");
    try{
      const view=render(<AICopilotContent viewModel={VM}/>);
      const list=screen.getByLabelText("助手活动记录");
      await waitFor(()=>expect(list.querySelectorAll("strong")).toHaveLength(50));
      const rows=()=>Array.from(list.querySelectorAll('[data-slot="copilot-message"]'));
      expect(rows()).toHaveLength(100);
      const groups=list.querySelectorAll('[data-slot="copilot-message-group"]');
      expect(groups.length).toBeGreaterThan(1);
      expect(groups.length).toBeLessThan(10);
      // 排版结束后不得继续跳过旧消息，否则读屏软件只能看到窗口附近的行。
      expect(Array.from(groups).some(group=>group.className.includes("content-visibility:auto"))).toBe(false);
      expect(groups[groups.length-1]?.className).not.toContain("content-visibility:auto");
      expect(rows()[0]).toHaveTextContent("问题 0");
      expect(list.querySelector("a")).toHaveAttribute("href","https://example.invalid/1");
      expect(rows().at(-1)).toHaveTextContent("答复 99");
      join.mockClear();
      fireEvent.change(view.container.querySelector("textarea")!,{target:{value:"继续追问"}});
      expect(join).not.toHaveBeenCalled();
      mockMessages=[...mockMessages.slice(0,-1),{id:"long-99",role:"assistant",parts:[{type:"text",text:"**已更新**"}]}];
      view.rerender(<AICopilotContent viewModel={VM}/>);
      expect(rows().at(-1)?.querySelector("strong")).toHaveTextContent("已更新");
      expect(join).toHaveBeenCalledTimes(1);
      expect(view.container.querySelector("textarea")).toHaveValue("继续追问");
      expect(sendMessage).not.toHaveBeenCalled();
    }finally{join.mockRestore();}
  });
  it("T-1408 空账号组直接描述定位，无抖音登录或自动发送前提",async()=>{
    mockSearch="copilot=open&surface=positioning";
    render(<AICopilotContent viewModel={VM}/>);
    expect(localStorage.getItem("creatoros:current-account")).toBeNull();
    expect(screen.getByText("无需先登录抖音，可直接描述经历、优势和目标。")).toBeInTheDocument();
    expect(sendMessage).not.toHaveBeenCalled();
    expect(screen.getByText("添加文件或图片")).toBeInTheDocument();
    const user=userEvent.setup();await user.type(screen.getByLabelText("定位对话内容"),"我从事家装设计，希望服务首次装修的家庭。");
    await user.click(screen.getByLabelText("提交提示给 Copilot"));
    expect(sendMessage).toHaveBeenCalledOnce();
    expect(sendMessage.mock.calls[0][0]).toMatchObject({text:"我从事家装设计，希望服务首次装修的家庭。"});
    const body=await (initialChatTransport?.body as (()=>Record<string,unknown>))();
    expect(body).toMatchObject({chatContext:{surface:"positioning"}});
  });
  it("T-1407 模型结果未知明确暂停，不以regenerate伪装恢复执行",async()=>{
    vi.useFakeTimers();mockError=Error("CHAT_MODEL_RESPONSE_INTERRUPTED");mockCurrentTaskId="execution-original";
    mockMessages=[{id:"u-original",role:"user",parts:[{type:"text",text:"定位"}]}];
    try{render(<AICopilotContent viewModel={VM}/>);
      expect(screen.getByText("本轮生成已暂停")).toBeInTheDocument();expect(screen.queryByText("自动恢复中")).toBeNull();
      await act(async()=>{await vi.advanceTimersByTimeAsync(60000);});expect(regenerate).not.toHaveBeenCalled();
    }finally{vi.useRealTimers();}
  });
  it("[T-1055] 编导输入区不显示引擎选择和重查控件", () => {
    render(<AICopilotContent viewModel={VM} />);
    expect(screen.queryByRole("combobox", {name: "编导引擎"})).toBeNull();
    expect(screen.queryByRole("button", {name: "重新检查"})).toBeNull();
  });

  it("[T-1055] CreatorOS 默认引擎不触发本地 Codex 检测", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockRejectedValue(Error("检测替身"));
    render(<AICopilotContent viewModel={VM} />);
    await act(async () => {});
    expect(fetchMock.mock.calls.filter(([input]) => String(input) === "/api/chat/engines")).toHaveLength(0);
  });

  it("[T-1055] 设置更新同步新请求，既有消息重试保留原引擎且不重建 transport", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({engines: [{engine: "codex", installed: true, available: true, version: "0.159.3", loginStatus: "authenticated"}]}), {status: 200}));
    const view = render(<AICopilotContent viewModel={VM} />);
    const transport = initialChatTransport as unknown as {prepareSendMessagesRequest: (input: Record<string, unknown>) => {body: {executionEngine?: string}}};
    const prepare = (id: string, trigger = "submit-message") => transport.prepareSendMessagesRequest({body: {}, id: "chat", messages: [{id, role: "user", parts: []}], trigger}).body;
    expect(prepare("original").executionEngine).toBe("pi");
    mockStatus = "streaming";
    view.rerender(<AICopilotContent viewModel={VM} />);
    await act(async () => {await writeAssistantEngine("codex");});
    expect(patchPreferences).toHaveBeenCalledWith({params:undefined,query:undefined,body:{assistantExecutionEngine:'codex'}});
    await waitFor(() => expect((mockedLiveSession as {executionEngine: string}).executionEngine).toBe("codex"));
    expect(initialChatTransport).toBe(transport);
    expect(stop).not.toHaveBeenCalled();
    expect(prepare("original", "regenerate-message").executionEngine).toBe("pi");
    expect(prepare("new").executionEngine).toBe("codex");
  });

  it("[T-1055] Codex 不可用时保留输入并指向真实设置卡", async () => {
    window.localStorage.setItem("creatoros:assistant-engine:v1", "codex");
    getPreferences.mockResolvedValue({assistantExecutionEngine:'codex'});
    const choices={text:'codex',vision:'codex',image:'codex',video:'official',audio:'official',embed:'official'};
    getModelRouting.mockResolvedValue({schemaVersion:1,revision:1,choices,legacyExecutionEngine:'codex',effectiveChoices:choices,capabilities:[{mode:'text',capability:'copilot.assist',source:'codex',status:'unavailable',reasonCode:'CODEX_VERSION_UNSUPPORTED'}]});
    await loadModelRouting(true);
    const probe=vi.spyOn(globalThis, "fetch");
    const user = userEvent.setup();
    render(<AICopilotContent viewModel={VM} />);
    await user.type(screen.getByLabelText("我能帮你做什么"), "保留我的输入");
    await waitFor(() => expect(screen.getByLabelText("提交提示给 Copilot")).toBeDisabled());
    expect(screen.getByRole("link", {name: "模型设置"})).toHaveAttribute("href", "/settings?highlight=assistant-engine");
    expect(probe).not.toHaveBeenCalled();
    expect(screen.getByLabelText("我能帮你做什么")).toHaveValue("保留我的输入");
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("知识库「AI 提炼」预填文字不改也能直接发送：按钮与 Cmd+Enter 都生效（月明录屏 2026-11-10）", async () => {
    const { distillCopilotHref } = await import("@/features/knowledge/knowledge-dump-zone");
    for (const content of ["AI 口播稿一读就像说明书，是因为只讲功能不讲场景。", ""]) {
      sendMessage.mockReset();
      mockSearch = distillCopilotHref(content).slice(1);
      const user = userEvent.setup();
      const view = render(<AICopilotContent viewModel={VM} />);
      const textarea = screen.getByLabelText("我能帮你做什么") as HTMLTextAreaElement;
      await waitFor(() => expect(textarea.value.length).toBeGreaterThan(0));
      const submit = screen.getByLabelText("提交提示给 Copilot");
      await waitFor(() => expect(submit).not.toBeDisabled());
      await user.click(submit);
      await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
      view.unmount();
    }
    sendMessage.mockReset();
    mockSearch = distillCopilotHref("一段资料原文").slice(1);
    const user = userEvent.setup();
    render(<AICopilotContent viewModel={VM} />);
    const textarea = screen.getByLabelText("我能帮你做什么") as HTMLTextAreaElement;
    await waitFor(() => expect(textarea.value).toBe("一段资料原文"));
    textarea.focus();
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
  });
  it("文章配图深链在已有会话仍预填，并提交可信文章与段落锚点", async () => {
    mockMessages = [{id: "earlier", role: "assistant", parts: [{type: "text", text: "上一轮答复"}]}];
    mockSearch = "copilot=open&surface=project&fn=material.generate.image&selKind=article_section&selId=section-1" +
      "&selOutputId=output-1&selVersionId=version-2&selProjectId=project-1" +
      "&scope=project%3Aproject-1&prefill=" + encodeURIComponent("为此段生成图片");
    render(<AICopilotContent viewModel={VM} />);
    await waitFor(() => expect((screen.getByLabelText("我能帮你做什么") as HTMLTextAreaElement).value).toBe("为此段生成图片"));
    const body = await (initialChatTransport!.body as () => Record<string, unknown>)();
    expect(body).toMatchObject({chatContext: {projectId: "project-1", selection: {
      kind: "article_section", ids: ["section-1"], outputId: "output-1", versionId: "version-2",
    }}});
  });
  it("[T-473] 深链/嵌入 functionKey 只消费一次，新命令到来才重新武装", () => {
    const command = createOneShotFunctionKey("topic.enrich");
    expect(command.consume()).toBe("topic.enrich");
    expect(command.consume()).toBeNull();
    command.sync("topic.enrich");
    expect(command.consume()).toBeNull();
    // 稿面同一个动作再次点击时 key 相同，但 nonce/命令身份已变，必须允许新一轮执行。
    command.sync("topic.enrich", "request:2");
    expect(command.consume()).toBe("topic.enrich");
    command.sync("review.script");
    expect(command.consume()).toBe("review.script");
    expect(command.consume()).toBeNull();
  });

  it("renders a CopilotHeader (page-specs §16 component tree)", () => {
    render(<AICopilotContent viewModel={VM} />);
    expect(document.querySelector('[data-slot="copilot-header"]')).not.toBeNull();
  });

  it("submit is disabled when empty, enabled after typing", async () => {
    const user = userEvent.setup();
    render(<AICopilotContent viewModel={VM} />);
    const submit = screen.getByLabelText("提交提示给 Copilot");
    expect(submit).toBeDisabled();

    const textarea = screen.getByLabelText("我能帮你做什么") as HTMLTextAreaElement;
    await user.type(textarea, "你好");
    expect(submit).not.toBeDisabled();
  });

  it("submitting calls sendMessage({text}) and clears the composer", async () => {
    const user = userEvent.setup();
    render(<AICopilotContent viewModel={VM} />);
    const textarea = screen.getByLabelText("我能帮你做什么") as HTMLTextAreaElement;
    await user.type(textarea, "基于最近评论出 5 个选题");

    await user.click(screen.getByLabelText("提交提示给 Copilot"));

    expect(sendMessage).toHaveBeenCalledWith({
      text: "基于最近评论出 5 个选题",
    });
    expect(textarea.value).toBe("");
  });

  // [T-233] Enter=换行(治打字误发);Cmd/Ctrl+Enter 或 Shift+Enter 才发送。
  it("[T-233] 纯 Enter 不发送(换行),Cmd+Enter 发送", async () => {
    const user = userEvent.setup();
    render(<AICopilotContent viewModel={VM} />);
    const textarea = screen.getByLabelText("我能帮你做什么") as HTMLTextAreaElement;
    await user.type(textarea, "第一行");
    await user.keyboard("{Enter}");
    // 纯 Enter → 不发送,光标处插入换行。
    expect(sendMessage).not.toHaveBeenCalled();
    expect(textarea.value).toBe("第一行\n");

    await user.type(textarea, "第二行");
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    expect(sendMessage).toHaveBeenCalledWith({ text: "第一行\n第二行" });
  });

  it("[T-233] Shift+Enter 也发送(宽容两种修饰键)", async () => {
    const user = userEvent.setup();
    render(<AICopilotContent viewModel={VM} />);
    const textarea = screen.getByLabelText("我能帮你做什么") as HTMLTextAreaElement;
    await user.type(textarea, "一句话");
    await user.keyboard("{Shift>}{Enter}{/Shift}");
    expect(sendMessage).toHaveBeenCalledWith({ text: "一句话" });
  });

  it("shows a stop button (not submit) while streaming", () => {
    mockStatus = "streaming";
    render(<AICopilotContent viewModel={VM} />);
    expect(screen.queryByTestId("stop-button")).not.toBeNull();
    expect(screen.queryByTestId("submit-button")).toBeNull();
  });

  it("[T-1508] 流式等待提示只随本轮执行状态更新，正文和提示变化不触发请求", () => {
    mockCurrentTaskId = "current";
    mockStatus = "streaming";
    const reply = (status: string, text = "") => ({
      id:"answer", role:"assistant" as const, metadata:{execution:{executionTaskId:"current",status}},
      parts:text ? [{type:"text",text}] : [],
    });
    mockMessages = [reply("queued")];
    const view = render(<AICopilotContent viewModel={VM} />);
    const hint = () => view.container.querySelector('[data-slot="copilot-thinking"]')?.textContent;
    expect(hint()).toBe("任务已排队，正在等待执行…");
    const reads = listTasks.mock.calls.length;
    for (const [status, text, label] of [
      ["retry_wait","已完成部分内容","正在等待重试，到时会自动继续…"],
      ["retry_wait","编导思考中…","正在等待重试，到时会自动继续…"],
      ["running","任务已排队","正在处理本轮请求…"],
      ["waiting_user","保留已有回复","编导思考中…"],
    ] as const) {
      mockMessages = [reply(status,text)];
      view.rerender(<AICopilotContent viewModel={VM} />);
      expect(hint()).toBe(label);
      expect(screen.getByTestId("stop-button")).toBeEnabled();
    }
    expect(listTasks).toHaveBeenCalledTimes(reads);
    expect(getTask).not.toHaveBeenCalled();
    expect(observeHistory).not.toHaveBeenCalled();
    expect(regenerate).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
    expect(commandExecutionTasks).not.toHaveBeenCalled();
  });

  it.each(["submitted","missing-header","old-reply","latest-user","missing-metadata"])("[T-1508] 流式等待提示不沿用历史状态 %s", mode => {
    mockStatus = mode === "submitted" ? "submitted" : "streaming";
    mockCurrentTaskId = mode === "missing-header" ? null : "current";
    const metadata = {execution:{executionTaskId:"current",status:"retry_wait"}};
    mockMessages = [{id:"previous",role:"assistant",parts:[],metadata}];
    if (mode === "old-reply") mockMessages.push({id:"stale",role:"assistant",parts:[],metadata:{execution:{executionTaskId:"other",status:"queued"}}});
    if (mode === "latest-user") mockMessages.push({id:"question",role:"user",parts:[{type:"text",text:"继续"}],metadata});
    if (mode === "missing-metadata") mockMessages.push({id:"latest",role:"assistant",parts:[]});
    const view = render(<AICopilotContent viewModel={VM} />);
    expect(view.container.querySelector('[data-slot="copilot-thinking"]')?.textContent)
      .toBe(mode === "submitted" ? "正在准备本轮对话，可停止等待" : "编导思考中…");
  });

  it("renders assistant text parts + a topic.generate candidate card, and 采纳 calls candidates.create", async () => {
    const user = userEvent.setup();
    mockMessages = [
      {
        id: "a-1",
        role: "assistant",
        parts: [
          { type: "text", text: "给你出 1 个选题：" },
          {
            // useChat tool part shape: type `tool-<name>`, state output-available, output.
            type: "tool-topic.generate",
            toolCallId: "tc-1",
            state: "output-available",
            input: { basis: "comments" },
            output: {
              kind: "topic.candidates",
              items: [
                {
                  title: "反直觉开头对你有效",
                  angle: "用数据打破直觉",
                  contentRole: "traffic",
                  predictedScore: 82,
                  reason: "评论里反复问",
                },
              ],
            },
          },
        ],
      },
    ];

    render(<AICopilotContent viewModel={VM} />);

    // assistant text bubble renders.
    expect(screen.getByText("给你出 1 个选题：")).not.toBeNull();
    // candidate card renders the tool-result candidate.
    const card = document.querySelector('[data-slot="chat-candidate-card"]');
    expect(card).not.toBeNull();
    expect(screen.getByText("反直觉开头对你有效")).not.toBeNull();

    // 采纳 → candidates.create (confirm gate; AI never writes the entity directly).
    await user.click(screen.getByText("采纳"));
    await waitFor(() => {
      expect(createCandidate).toHaveBeenCalledWith(
        expect.objectContaining({
          body: expect.objectContaining({
            title: "反直觉开头对你有效",
            angle: "用数据打破直觉",
            source: "idea",
            contentRole: "traffic",
          }),
        }),
      );
    });
  });

  it("同一对话展示真实计划回执和可预览产物，拒绝伪造的产物引用",async()=>{
    // 本例保持原legacy account-only归属，不由默认空组替代。
    window.localStorage.removeItem("creatoros:current-group");
    window.localStorage.setItem("creatoros:current-account","account-1");
    const plan={planRevision:1,steps:[{stepId:"report",title:"生成 HTML 报告",dependsOn:[],status:"succeeded",
      operationRefs:["call-1"],artifactRefs:["wa-valid@1"]}]};
    const artifact={artifactId:"wa-valid",version:1,mime:"text/html",size:12,hash:"a".repeat(64),
      relativePath:"报告/分析.html",taskId:"task-1",provenance:[]};
    const result=(operationId:string,payload:unknown,refs:string[]=[])=>({status:"succeeded",operationId,
      artifactRefs:refs,progressCursor:null,content:[{type:"text",text:JSON.stringify(payload)}]});
    mockMessages=[{id:"workbench-1",role:"assistant",parts:[
      {type:"data-workbench-progress",id:"artifact-1",data:{operationId:"artifact-1",progressCursor:"p1",
        content:[{type:"text",text:"正在整理旧快照"}]}},
      {type:"data-workbench-progress",id:"artifact-1",data:{operationId:"artifact-1",progressCursor:"p2",
        content:[{type:"text",text:"正在保存报告"}]}},
      {type:"tool-plan.update",toolCallId:"plan-1",state:"output-available",input:{},
        output:{status:"ok",data:{workbench:result("plan-1",plan)}}},
      {type:"tool-artifact.register",toolCallId:"artifact-1",state:"output-available",input:{path:"报告/分析.html"},
        output:{kind:"workbench.result",result:result("artifact-1",artifact,["wa-valid@1"])}},
      {type:"tool-artifact.register",toolCallId:"artifact-forged",state:"output-available",input:{path:"假.html"},
        output:{kind:"workbench.result",result:result("artifact-forged",{...artifact,artifactId:"wa-forged"},["wa-other@1"])}},
    ]}];
    render(<AICopilotContent viewModel={VM}/>);
    expect(screen.getByText("生成 HTML 报告")).toBeTruthy();
    expect(screen.getByText("已完成 1/1 步")).toBeTruthy();
    expect(screen.getByText("正在保存报告")).toBeTruthy();
    expect(screen.queryByText("正在整理旧快照")).toBeNull();
    expect(screen.getByRole("region",{name:"产物 分析.html 第 1 版"})).toBeTruthy();
    expect(screen.getAllByRole("button",{name:"预览"})).toHaveLength(1);
  });

  it("[T-813] 点击搜索卡阅读全文，同一轮发送可见 URL 与一次性 web.read 绑定", async () => {
    const user = userEvent.setup();
    mockMessages = [
      {
        id: "a-web-gather",
        role: "assistant",
        parts: [
          {
            type: "tool-material.gather",
            toolCallId: "tc-web-gather",
            state: "output-available",
            input: { query: "DeepSeek Harness" },
            output: {
              kind: "material.gather",
              grounding: "web",
              items: [
                {
                  title: "DeepSeek Harness 开发者预览版",
                  url: "https://example.com/harness#intro",
                  sourceUrl: "https://example.com/harness#intro",
                  source: "example.com",
                  whyRelevant: "介绍插件式 Harness",
                  category: "产品资料",
                },
              ],
            },
          },
        ],
      },
    ];
    render(<AICopilotContent viewModel={VM} />);

    await user.click(screen.getByRole("button", { name: "阅读全文" }));
    expect(sendMessage).toHaveBeenCalledWith({
      text: "请阅读全文：https://example.com/harness#intro",
    });

    const resolver = initialChatTransport?.body;
    expect(typeof resolver).toBe("function");
    const firstBody = await (
      resolver as () => Promise<Record<string, unknown>> | Record<string, unknown>
    )();
    expect(firstBody).toMatchObject({
      chatContext: {
        functionKey: "web.read",
        webReadUrl: "https://example.com/harness#intro",
      },
    });

    const nextBody = await (
      resolver as () => Promise<Record<string, unknown>> | Record<string, unknown>
    )();
    expect(nextBody).not.toMatchObject({
      chatContext: { functionKey: "web.read" },
    });
    expect(nextBody).not.toMatchObject({
      chatContext: { webReadUrl: expect.any(String) },
    });
  });

  it("slice 2:渲染 calibration.diagnose 工具结果为维度评分卡(只读展示)", () => {
    mockMessages = [
      {
        id: "a-2",
        role: "assistant",
        parts: [
          { type: "text", text: "诊断如下：" },
          {
            type: "tool-calibration.diagnose",
            toolCallId: "tc-2",
            state: "output-available",
            input: { title: "我的视频" },
            output: {
              kind: "calibration.diagnosis",
              diagnosis: {
                dimensions: [
                  { key: "hook", score: 4, reason: "开头强", suggestion: "保持" },
                ],
                verdict: "可发",
                mainIssues: ["结尾弱"],
                priorityFixes: ["加 CTA"],
              },
            },
          },
        ],
      },
    ];
    render(<AICopilotContent viewModel={VM} />);
    expect(
      document.querySelector('[data-slot="chat-diagnosis-card"]'),
    ).not.toBeNull();
    expect(screen.getByText("4 / 5")).not.toBeNull();
    expect(screen.getByText(/综合判断/)).not.toBeNull();
  });

  it("slice 2:渲染 review.analyze 工具结果为经验卡,默认采纳 → learnings.create(批次2-1:不再逐条点确认,可撤销)", async () => {
    localStorage.removeItem("creatoros:auto-adopt:tc-3");
    mockMessages = [
      {
        id: "a-3",
        role: "assistant",
        parts: [
          {
            type: "tool-review.analyze",
            toolCallId: "tc-3",
            state: "output-available",
            input: { subject: "我的视频" },
            output: {
              kind: "review.learnings",
              projectId:"project-review",
              items: [{ title: "前3秒给结果", insight: "完播更高", source:"当前作品开头", applicability:"同主题的演示稿" }],
            },
          },
        ],
      },
    ];
    render(<AICopilotContent viewModel={VM} />);
    expect(
      document.querySelector('[data-slot="chat-learnings-card"]'),
    ).not.toBeNull();
    await waitFor(() => {
      expect(createLearning).toHaveBeenCalledWith(
        expect.objectContaining({
          body: { title: "前3秒给结果", insight: "完播更高", projectId:"project-review",source:"当前作品开头",applicability:"同主题的演示稿" },
        }),
      );
    });
    expect(await screen.findByRole("button", { name: "撤销「前3秒给结果」" })).toBeTruthy();
  });

  it("[T-055b] 一键岛预填 —— 面板带 ?fn 打开且对话为空 → 话术写进输入框,绝不自动发送", async () => {
    // 模拟从校准「对话诊断」深链进入:?surface=calibration&fn=calibration.diagnose。
    // SPEC §5.1:预填只写 input value,用户回车才发(治「点击后内容重复两遍」)。
    mockSearch = "copilot=open&surface=calibration&fn=calibration.diagnose";
    render(<AICopilotContent viewModel={VM} />);
    await waitFor(() => {
      const input = screen.getByLabelText(
        "我能帮你做什么",
      ) as HTMLTextAreaElement;
      expect(input.value).toContain("诊断");
    });
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("[T-108] embed.request(autoSend)—— 稿面按钮请求进 rail → 自动 sendMessage 那句话术(不等回车)", async () => {
    // 稿面右栏常驻 rail:embed.selection=project(项目上下文常驻)+ request 带 content_output +
    // autoSend。首帧 request=null,rerender 带一个 nonce=1 的请求 → effect 自动发。
    const embedBase = {
      surface: "project",
      selection: { kind: "project", id: "proj-1", title: "我的作品" },
      persistKey: "project:proj-1",
    } as const;
    const { rerender } = render(
      <AICopilotContent viewModel={VM} embed={{ ...embedBase, request: null }} />,
    );
    expect(sendMessage).not.toHaveBeenCalled();
    rerender(
      <AICopilotContent
        viewModel={VM}
        embed={{
          ...embedBase,
          request: {
            functionKey: "review.script",
            prefill: "审核这份文案:跑一遍违禁词/合规诊断,命中给逐条改写建议。",
            autoSend: true,
            selection: { kind: "content_output", id: "co-1", title: "我的作品" },
            nonce: 1,
          },
        }}
      />,
    );
    // autoSend → 自动发那句审核话术(而不是写进输入框等回车)。
    await waitFor(() => {
      expect(sendMessage).toHaveBeenCalledWith({
        text: "审核这份文案:跑一遍违禁词/合规诊断,命中给逐条改写建议。",
      });
    });
  });

  it("[T-623] embed.request without autoSend prefills the existing rail and waits for the user", async () => {
    const embedBase = {
      surface: "project",
      selection: { kind: "project", id: "proj-1", title: "我的作品" },
      persistKey: "project:proj-1",
    } as const;
    const { rerender } = render(
      <AICopilotContent viewModel={VM} embed={{ ...embedBase, request: null }} />,
    );
    rerender(
      <AICopilotContent
        viewModel={VM}
        embed={{
          ...embedBase,
          request: {
            functionKey: "review.analyze",
            prefill: "帮我复盘,提炼可复用的爆款要素沉淀成经验。",
            autoSend: false,
            selection: { kind: "project", id: "proj-1", title: "我的作品" },
            nonce: 1,
          },
        }}
      />,
    );

    await waitFor(() => {
      expect(
        (screen.getByLabelText("我能帮你做什么") as HTMLTextAreaElement).value,
      ).toBe("帮我复盘,提炼可复用的爆款要素沉淀成经验。");
    });
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("[T-954] 内容诊断省略工具命令，不继承 URL 的局改命令，纯文本答复正常结束", async () => {
    mockSearch = "copilot=open&fn=script.patch";
    const embed = {
      surface: "project",
      selection: { kind: "project", id: "proj-1", title: "我的作品" },
      persistKey: "project:proj-1",
      request: {
        prefill: "判断当前稿的观看理由，不要自动改稿。",
        autoSend: true,
        selection: { kind: "project", id: "proj-1", artifactId: "artifact-1", versionId: "version-8" },
        nonce: 1,
      },
    } as const;
    const { rerender } = render(<AICopilotContent viewModel={VM} embed={embed} />);
    await waitFor(() => expect(sendMessage).toHaveBeenCalledWith({ text: embed.request.prefill }));
    const body = await (initialChatTransport!.body as () => Record<string, unknown>)();
    expect((body.chatContext as Record<string, unknown>).functionKey).toBeUndefined();
    expect(body).toMatchObject({ chatContext: { projectId: "proj-1", selection: { artifactId: "artifact-1", versionId: "version-8" } } });
    mockMessages = [{ id: "diagnosis", role: "assistant", parts: [{ type: "text", text: "当前稿开头的收益清楚，但例子缺少可核对来源。" }] }];
    rerender(<AICopilotContent viewModel={VM} embed={embed} />);
    await waitFor(() => expect(screen.getByText("当前稿开头的收益清楚，但例子缺少可核对来源。")).toBeTruthy());
    expect(screen.queryByText(/本轮回复没有生成可采纳的局部改稿候选/)).toBeNull();
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it("[T-716] 新稿面命令原子替换话术与段落锚点，不保留旧话术却暗换上下文", async () => {
    const user = userEvent.setup();
    const embedBase = {
      surface: "project",
      selection: { kind: "project", id: "proj-1", title: "我的作品" },
      persistKey: "project:proj-1",
    } as const;
    const { rerender } = render(
      <AICopilotContent
        viewModel={VM}
        embed={{
          ...embedBase,
          request: {
            functionKey: "script.patch",
            prefill: "请只改写我选中的这一段。",
            selection: {
              kind: "script_section",
              id: "section-2",
              title: "第 2 段",
              artifactId: "artifact-1",
              versionId: "version-6",
              excerpt: "旧段落正文",
            },
            nonce: 1,
          },
        }}
      />,
    );
    const textarea = (await screen.findByLabelText(
      "我能帮你做什么",
    )) as HTMLTextAreaElement;
    await waitFor(() => expect(textarea.value).toBe("请只改写我选中的这一段。"));
    await user.type(textarea, " 具体讲清两种选题来源。");

    rerender(
      <AICopilotContent
        viewModel={VM}
        embed={{
          ...embedBase,
          request: {
            functionKey: "review.script",
            prefill: "审核当前完整文案。",
            selection: {
              kind: "content_output",
              id: "output-1",
              title: "当前稿件",
            },
            nonce: 2,
          },
        }}
      />,
    );

    await waitFor(() => expect(textarea.value).toBe("审核当前完整文案。"));
    expect(
      document.querySelector(
        '[data-slot="context-chip"][data-kind="content_output"]',
      ),
    ).not.toBeNull();
    expect(
      document.querySelector(
        '[data-slot="context-chip"][data-kind="script_section"]',
      ),
    ).toBeNull();
  });

  it("[T-716] 已挂载的对话 transport 每轮都读最新段落锚点，不发送首帧旧上下文", async () => {
    const embedBase = {
      surface: "project",
      selection: { kind: "project", id: "proj-1", title: "我的作品" },
      persistKey: "project:proj-1",
    } as const;
    const { rerender } = render(
      <AICopilotContent viewModel={VM} embed={{ ...embedBase, request: null }} />,
    );
    expect(initialChatTransport).not.toBeNull();

    rerender(
      <AICopilotContent
        viewModel={VM}
        embed={{
          ...embedBase,
          request: {
            functionKey: "script.patch",
            prefill: "请只改写我选中的这一段。",
            selection: {
              kind: "script_section",
              id: "section-2",
              title: "第 2 段",
              artifactId: "artifact-1",
              versionId: "version-8",
              sectionIndex: 1,
              excerpt: "当前稿面第 2 段",
            },
            nonce: 1,
          },
        }}
      />,
    );
    await waitFor(() =>
      expect(
        document.querySelector(
          '[data-slot="context-chip"][data-kind="script_section"]',
        ),
      ).not.toBeNull(),
    );

    const resolver = initialChatTransport?.body;
    expect(typeof resolver).toBe("function");
    const requestBody = await (
      resolver as () => Promise<Record<string, unknown>> | Record<string, unknown>
    )();
    expect(requestBody).toMatchObject({
      chatContext: {
        surface: "project",
        projectId: "proj-1",
        selection: {
          kind: "script_section",
          ids: ["section-2"],
          artifactId: "artifact-1",
          versionId: "version-8",
          sectionIndex: 1,
          excerpt: "当前稿面第 2 段",
        },
      },
    });
  });

  it("[T-716] 局部改稿失败保留段落锚点，成功后仍可围绕同一段连续修订", async () => {
    const user = userEvent.setup();
    const embed = {
      surface: "project",
      selection: { kind: "project", id: "proj-1", title: "我的作品" },
      persistKey: "project:proj-1",
      request: {
        functionKey: "script.patch",
        prefill: "请只改写我选中的这一段。",
        selection: {
          kind: "script_section",
          id: "section-2",
          title: "第 2 段",
          artifactId: "artifact-1",
          versionId: "version-6",
          sectionIndex: 1,
          excerpt: "旧段落正文",
        },
        nonce: 1,
      },
    } as const;
    const { rerender } = render(
      <AICopilotContent viewModel={VM} embed={embed} />,
    );
    await waitFor(() =>
      expect(
        document.querySelector(
          '[data-slot="context-chip"][data-kind="script_section"]',
        ),
      ).not.toBeNull(),
    );
    await user.click(screen.getByLabelText("提交提示给 Copilot"));
    expect(sendMessage).toHaveBeenCalledWith({
      text: "请只改写我选中的这一段。",
    });

    // sendMessage 已提交并不等于局部候选成功。provider 中断时原段落必须仍在，且提示
    // 明确说明稿面未修改，避免用户误以为选区已丢或需要重新点按钮。
    mockMessages = [
      {
        id: "u1",
        role: "user",
        parts: [{ type: "text", text: "请只改写我选中的这一段。" }],
      },
    ];
    mockError = new Error("provider stream interrupted");
    rerender(<AICopilotContent viewModel={VM} embed={embed} />);
    expect(await screen.findByText(/沿原任务自动恢复/)).toBeInTheDocument();
    expect(
      document.querySelector(
        '[data-slot="context-chip"][data-kind="script_section"]',
      ),
    ).not.toBeNull();

    expect(screen.queryByRole("button", { name: "重试" })).not.toBeInTheDocument();
    await waitFor(() => expect(regenerate).toHaveBeenCalledTimes(1), { timeout: 2_000 });
    const retryResolver = initialChatTransport?.body;
    expect(typeof retryResolver).toBe("function");
    const retryBody = await (
      retryResolver as () =>
        | Promise<Record<string, unknown>>
        | Record<string, unknown>
    )();
    expect(retryBody).toMatchObject({
      chatContext: {
        functionKey: "script.patch",
        selection: { kind: "script_section" },
      },
    });

    mockError = null;
    mockMessages = [
      ...mockMessages,
      {
        id: "a1",
        role: "assistant",
        parts: [
          {
            type: "tool-script_patch",
            state: "output-available",
            input: { replacementText: "新段落正文" },
            output: {
              kind: "script.patch",
              artifactId: "artifact-1",
              versionId: "version-6",
              sectionId: "section-2",
              originalText: "旧段落正文",
              replacementText: "新段落正文",
              summary: "只改第 2 段",
            },
          },
        ],
      },
    ];
    rerender(<AICopilotContent viewModel={VM} embed={embed} />);
    expect(await screen.findByText("局部改稿候选")).toBeInTheDocument();
    await waitFor(() =>
      expect(
        document.querySelector(
          '[data-slot="context-chip"][data-kind="script_section"]',
        ),
      ).not.toBeNull(),
    );

    // 候选回来后仍带着这段的可信锚点，但自由文本不再把一次性按钮命令跨轮复用。
    // 是否继续局改由同一个对话模型按本轮完整语义选择；用户也可以直接转向整稿。
    const textarea = screen.getByLabelText("我能帮你做什么");
    await user.type(textarea, "不是这个意思，请基于当前稿面的这一段再改一次。");
    await user.click(screen.getByLabelText("提交提示给 Copilot"));
    expect(sendMessage).toHaveBeenLastCalledWith({
      text: "不是这个意思，请基于当前稿面的这一段再改一次。",
    });
    const resolver = initialChatTransport?.body;
    expect(typeof resolver).toBe("function");
    const requestBody = await (
      resolver as () => Promise<Record<string, unknown>> | Record<string, unknown>
    )();
    expect(requestBody).toMatchObject({
      chatContext: {
        selection: {
          kind: "script_section",
          artifactId: "artifact-1",
          versionId: "version-6",
          sectionIndex: 1,
        },
      },
    });
    expect(
      (requestBody.chatContext as Record<string, unknown>).functionKey,
    ).toBeUndefined();
  });

  it("[T-732] provider 失败后普通新消息不复用局部命令", async () => {
    const user = userEvent.setup();
    const embed = {
      surface: "project",
      selection: { kind: "project", id: "proj-1", title: "我的作品" },
      persistKey: "project:proj-1",
      request: {
        functionKey: "script.patch",
        prefill: "请只改写我选中的这一段。",
        selection: {
          kind: "script_section",
          id: "section-2",
          title: "第 2 段",
          artifactId: "artifact-1",
          versionId: "version-6",
          sectionIndex: 1,
          excerpt: "旧段落正文",
        },
        nonce: 1,
      },
    } as const;
    const { rerender } = render(
      <AICopilotContent viewModel={VM} embed={embed} />,
    );
    await user.click(screen.getByLabelText("提交提示给 Copilot"));
    mockMessages = [
      {
        id: "u1",
        role: "user",
        parts: [{ type: "text", text: embed.request.prefill }],
      },
    ];
    mockError = new Error("provider stream interrupted");
    rerender(<AICopilotContent viewModel={VM} embed={embed} />);
    expect(await screen.findByText(/沿原任务自动恢复/)).toBeInTheDocument();

    const textarea = screen.getByLabelText("我能帮你做什么");
    await user.type(textarea, "先不要改这一段，改为生成完整稿。");
    await user.click(screen.getByLabelText("提交提示给 Copilot"));
    const resolver = initialChatTransport?.body;
    expect(typeof resolver).toBe("function");
    const body = await (
      resolver as () => Promise<Record<string, unknown>> | Record<string, unknown>
    )();
    expect(body).toMatchObject({
      chatContext: { selection: { kind: "script_section" } },
    });
    expect(
      (body.chatContext as Record<string, unknown>).functionKey,
    ).toBeUndefined();
  });

  it("[T-716] 模型只解释却未产出局部候选时结束 loading 并保留目标段", async () => {
    const user = userEvent.setup();
    const embed = {
      surface: "project",
      selection: { kind: "project", id: "proj-1", title: "我的作品" },
      persistKey: "project:proj-1",
      request: {
        functionKey: "script.patch",
        prefill: "请只改写我选中的这一段。",
        selection: {
          kind: "script_section",
          id: "section-2",
          title: "第 2 段",
          artifactId: "artifact-1",
          versionId: "version-8",
          sectionIndex: 1,
          excerpt: "当前段落正文",
        },
        nonce: 1,
      },
    } as const;
    const { rerender } = render(
      <AICopilotContent viewModel={VM} embed={embed} />,
    );
    await user.click(screen.getByLabelText("提交提示给 Copilot"));

    mockMessages = [
      {
        id: "u1",
        role: "user",
        parts: [{ type: "text", text: "请只改写我选中的这一段。" }],
      },
      {
        id: "a1",
        role: "assistant",
        parts: [{ type: "text", text: "我先解释一下应该怎么改。" }],
      },
    ];
    mockStatus = "ready";
    rerender(<AICopilotContent viewModel={VM} embed={embed} />);

    expect(
      await screen.findByText(/沿原任务补全结果/),
    ).toBeInTheDocument();
    expect(
      document.querySelector(
        '[data-slot="context-chip"][data-kind="script_section"]',
      ),
    ).not.toBeNull();
    expect(screen.queryByText("正在调用 局部改稿…")).not.toBeInTheDocument();

    // 失败命令只留给“重试”，普通新消息可以直接转为整稿；旧段落只是可选上下文，
    // 不能继续携带 functionKey=script.patch 劫持本轮。
    const textarea = screen.getByLabelText("我能帮你做什么");
    await user.type(textarea, "请不要局部修改了，生成一份完整稿子。");
    await user.click(screen.getByLabelText("提交提示给 Copilot"));
    const resolver = initialChatTransport?.body;
    expect(typeof resolver).toBe("function");
    const requestBody = await (
      resolver as () => Promise<Record<string, unknown>> | Record<string, unknown>
    )();
    expect(requestBody).toMatchObject({
      chatContext: {
        selection: {
          kind: "script_section",
          artifactId: "artifact-1",
          versionId: "version-8",
        },
      },
    });
    expect(
      (requestBody.chatContext as Record<string, unknown>).functionKey,
    ).toBeUndefined();

    mockMessages = [
      ...mockMessages,
      {
        id: "u2",
        role: "user",
        parts: [{ type: "text", text: "请不要局部修改了，生成一份完整稿子。" }],
      },
      {
        id: "a2",
        role: "assistant",
        parts: [
          {
            type: "tool-script_draft",
            state: "output-available",
            input: { topic: "完整稿" },
            output: { kind: "script.draft", taskId: "task-draft-1" },
          },
        ],
      },
    ];
    rerender(<AICopilotContent viewModel={VM} embed={embed} />);
    await waitFor(() =>
      expect(
        screen.queryByText(/沿原任务补全结果/),
      ).not.toBeInTheDocument(),
    );
    await waitFor(() =>
      expect(
        document.querySelector(
          '[data-slot="context-chip"][data-kind="script_section"]',
        ),
      ).toBeNull(),
    );
  });

  it("[T-732] 段落锚点失效后退出局部模式，普通消息不再被旧 selection 阻断", async () => {
    const user = userEvent.setup();
    const embedBase = {
      surface: "project",
      selection: { kind: "project", id: "proj-1", title: "我的作品" },
      persistKey: "project:proj-1",
    } as const;
    const staleRequest = {
      functionKey: "script.patch",
      prefill: "请只改写我选中的这一段。",
      selection: {
        kind: "script_section",
        id: "section-stale",
        title: "第 2 段",
        artifactId: "artifact-1",
        versionId: "version-old",
        sectionIndex: 1,
        excerpt: "已经不在当前版本的段落",
      },
      nonce: 1,
    } as const;
    const { rerender } = render(
      <AICopilotContent
        viewModel={VM}
        embed={{ ...embedBase, request: staleRequest }}
      />,
    );

    await user.click(screen.getByLabelText("提交提示给 Copilot"));
    mockMessages = [
      {
        id: "u-stale",
        role: "user",
        parts: [{ type: "text", text: staleRequest.prefill }],
      },
    ];
    mockError = new Error(
      JSON.stringify({
        code: "SCRIPT_SELECTION_STALE",
        error:
          "稿面刚刚切换过版本，这一段已不在当前稿中。请在当前稿面目标段重新点一次“AI 改写本段”。",
      }),
    );
    rerender(
      <AICopilotContent
        viewModel={VM}
        embed={{ ...embedBase, request: staleRequest }}
      />,
    );

    expect(await screen.findByText(/本次局部改写已结束/)).toBeInTheDocument();
    await waitFor(() =>
      expect(
        document.querySelector(
          '[data-slot="context-chip"][data-kind="script_section"]',
        ),
      ).toBeNull(),
    );
    expect(document.querySelector('[data-slot="copilot-error-retry"]')).toBeNull();

    const resolver = initialChatTransport?.body;
    expect(typeof resolver).toBe("function");
    expect(
      await (
        resolver as () => Promise<Record<string, unknown>> | Record<string, unknown>
      )(),
    ).toMatchObject({
      chatContext: {
        surface: "project",
        projectId: "proj-1",
        selection: {
          kind: "project",
          ids: ["proj-1"],
        },
      },
    });

    // 不先替测试组件清掉 error：真实用户就是在刚看到该终态错误时直接继续提问。
    // 普通发送必须自己越过已结束的局部模式，不能依赖 provider 先恢复空错误态。
    const textarea = screen.getByLabelText("我能帮你做什么");
    await user.type(textarea, "什么原因？先回答我这个问题。");
    await user.click(screen.getByLabelText("提交提示给 Copilot"));
    expect(sendMessage).toHaveBeenLastCalledWith({
      text: "什么原因？先回答我这个问题。",
    });
    const ordinaryBody = await (
      resolver as () => Promise<Record<string, unknown>> | Record<string, unknown>
    )();
    expect(ordinaryBody).not.toMatchObject({
      chatContext: {
        functionKey: "script.patch",
        selection: { kind: "script_section" },
      },
    });

    mockError = null;
    const currentRequest = {
      ...staleRequest,
      nonce: 2,
      selection: {
        ...staleRequest.selection,
        id: "section-current",
        versionId: "version-current",
        excerpt: "当前版本的第 2 段",
      },
    } as const;
    rerender(
      <AICopilotContent
        viewModel={VM}
        embed={{ ...embedBase, request: currentRequest }}
      />,
    );
    await waitFor(() =>
      expect(
        document.querySelector(
          '[data-slot="context-chip"][data-kind="script_section"]',
        ),
      ).not.toBeNull(),
    );
    await user.click(screen.getByLabelText("提交提示给 Copilot"));
    expect(sendMessage).toHaveBeenLastCalledWith({
      text: currentRequest.prefill,
    });
    expect(
      await (
        resolver as () => Promise<Record<string, unknown>> | Record<string, unknown>
      )(),
    ).toMatchObject({
      chatContext: {
        functionKey: "script.patch",
        selection: {
          kind: "script_section",
          ids: ["section-current"],
          versionId: "version-current",
        },
      },
    });
  });

  it("[T-108] embed.request(autoSend)—— content_output subject 进 chip,项目 chip 仍常驻(项目上下文不丢)", async () => {
    const embedBase = {
      surface: "project",
      selection: { kind: "project", id: "proj-1", title: "我的作品" },
      persistKey: "project:proj-1",
    } as const;
    render(
      <AICopilotContent
        viewModel={VM}
        embed={{
          ...embedBase,
          request: {
            functionKey: "review.script",
            prefill: "审核",
            autoSend: true,
            selection: { kind: "content_output", id: "co-1", title: "我的作品" },
            nonce: 1,
          },
        }}
      />,
    );
    // 项目 chip(embed.selection)常驻(不因 request 把 subject 换成 content_output 而消失),
    // 且稿面常驻项目上下文不给「摘除」按钮(它是本页固定归属)。
    const projectChip = document.querySelector(
      '[data-slot="context-chip"][data-kind="project"][data-project-id="proj-1"]',
    );
    expect(projectChip).not.toBeNull();
    expect(
      projectChip!.querySelector('[data-slot="context-chip-remove"]'),
    ).toBeNull();
    // content_output subject 走 objectChip。
    const objectChip = document.querySelector(
      '[data-slot="context-chip"][data-kind="content_output"]',
    );
    expect(objectChip).not.toBeNull();
  });

  it("clicking a suggested-action chip fills the composer with its label", async () => {
    const user = userEvent.setup();
    render(<AICopilotContent viewModel={VM} />);
    const textarea = screen.getByLabelText("我能帮你做什么") as HTMLTextAreaElement;
    expect(textarea.value).toBe("");

    await user.click(screen.getByText("帮我写脚本开场"));
    expect(textarea.value).toBe("帮我写脚本开场");
    expect(screen.getByLabelText("提交提示给 Copilot")).not.toBeDisabled();
  });

  it("[T-231⑨] 带 prefill 的 chip → 预填完整话术(非 label),且**不自动发送**(T-055b)", async () => {
    const user = userEvent.setup();
    render(
      <AICopilotContent
        viewModel={{
          ...VM,
          chips: [
            {
              id: "script",
              label: "生成脚本",
              icon: "wand",
              functionKey: "script.draft",
              prefill: "帮我为这条内容起草一版完整的分镜口播脚本。",
            },
          ],
        }}
      />,
    );
    const textarea = screen.getByLabelText("我能帮你做什么") as HTMLTextAreaElement;
    await user.click(screen.getByText("生成脚本"));
    // 完整话术进输入框(不是 label 字条),但绝不自动发。
    expect(textarea.value).toBe("帮我为这条内容起草一版完整的分镜口播脚本。");
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("[T-1022] 对话生成出错后沿原任务自动恢复，不再把重试责任交给用户", async () => {
    vi.useFakeTimers();
    mockError = new Error("boom");
    mockMessages = [
      { id: "u1", role: "user", parts: [{ type: "text", text: "你好" }] },
    ];
    render(<AICopilotContent viewModel={VM} />);
    expect(screen.getByText("正在恢复本轮生成")).toBeInTheDocument();
    expect(screen.getByText("输入和已完成内容已保留，系统正在沿原任务自动恢复。")).toBeInTheDocument();
    expect(document.querySelector('[data-slot="copilot-error-retry"]')).toBeNull();
    expect(document.querySelector('[data-slot="copilot-error-auto-recovery"]')).not.toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(regenerate).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it("[T-1407 replaces T-1022] 模型结果未知暂停，无完整原回执不提供盲目重放", async () => {
    vi.useFakeTimers();
    mockError = new Error("CHAT_MODEL_RESPONSE_INTERRUPTED");
    mockMessages = [{ id: "u1", role: "user", parts: [{ type: "text", text: "继续生成" }] }];
    render(<AICopilotContent viewModel={VM} />);
    expect(screen.getByText("本轮生成已暂停")).toBeInTheDocument();
    expect(screen.queryByText(/系统正在沿原任务自动恢复/)).toBeNull();
    expect(document.querySelector('[data-slot="copilot-error-retry"]')).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(regenerate).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("[T-1023] 连续提交失败后停止自动请求并提供继续恢复，不永久转圈", async () => {
    vi.useFakeTimers();
    mockError = new Error("temporary upstream failure");
    mockMessages = [
      { id: "u-stalled", role: "user", parts: [{ type: "text", text: "生成可视化文件" }] },
    ];
    regenerate.mockResolvedValue(undefined);

    render(<AICopilotContent viewModel={VM} />);
    expect(screen.getByText("正在恢复本轮生成")).toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(7_100);
    });

    expect(regenerate).toHaveBeenCalledTimes(3);
    expect(screen.getByText("自动恢复暂未取得进展")).toBeInTheDocument();
    const continueButton = screen.getByRole("button", { name: "继续恢复" });
    expect(continueButton).toBeInTheDocument();
    expect(document.querySelector('[data-slot="copilot-error-auto-recovery"]')).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(regenerate).toHaveBeenCalledTimes(3);

    fireEvent.click(continueButton);
    expect(regenerate).toHaveBeenCalledTimes(4);
    vi.useRealTimers();
  });

  it.each([
    ["failed", "本轮生成失败"],
    ["waiting_user", "本轮需要你处理"],
    ["paused", "本轮生成已暂停"],
    ["blocked", "本轮生成受阻"],
  ])("[T-1495] 原任务 %s 不再反复重连并覆盖原因", async (status,title) => {
    vi.useFakeTimers();
    try {
      mockCurrentTaskId = "original";
      mockError = new Error("private upstream details");
      mockMessages = [
        {id:"u",role:"user",parts:[{type:"text",text:"帮我梳理账号定位"}]},
        {id:"a",role:"assistant",parts:[],metadata:{execution:{executionTaskId:"original",status}}},
      ];
      render(<AICopilotContent viewModel={VM} />);
      await act(async () => { await vi.advanceTimersByTimeAsync(7100); });
      expect(regenerate).not.toHaveBeenCalled();
      expect(screen.getByText(title)).toBeVisible();
      expect(screen.queryByText(/private upstream details|自动恢复暂未取得进展/)).toBeNull();
    } finally { vi.useRealTimers(); }
  });

  it("[T-1495] 定位对话保留 Codex 预检原因和设置入口", () => {
    mockSearch = "copilot=open&surface=positioning";
    mockCurrentTaskId = "current";
    mockError = new Error("本地 Codex 会话预检查未通过，本轮尚未开始。请检查本地 Codex 的登录与配置后再试。");
    mockMessages = [
      {id:"u",role:"user",parts:[{type:"text",text:"帮我梳理账号定位"}]},
      {id:"a",role:"assistant",parts:[],metadata:{execution:{executionTaskId:"current",status:"waiting_user"}}},
    ];
    render(<AICopilotContent viewModel={VM} />);
    expect(screen.getByText(mockError.message)).toBeVisible();
    expect(screen.getByRole("link",{name:"去设置 AI 模型"})).toBeVisible();
    expect(screen.queryByText("自动恢复中")).toBeNull();
  });

  it("[T-1495] Codex 目录不可用时指向引擎设置，保留原对话", () => {
    mockCurrentTaskId = "current";
    mockError = new Error("CODEX_WORKSPACE_UNSAFE");
    mockMessages = [
      {id:"u",role:"user",parts:[{type:"text",text:"你好"}]},
      {id:"a",role:"assistant",parts:[],metadata:{execution:{executionTaskId:"current",status:"waiting_user"}}},
    ];
    render(<AICopilotContent viewModel={VM} />);
    expect(screen.getByText(/无法创建独立工作目录/)).toBeVisible();
    expect(screen.getByRole("link",{name:"检查编导引擎"})).toHaveAttribute("href","/settings?highlight=assistant-engine");
    expect(screen.queryByText("自动恢复中")).toBeNull();
  });

  it.each(["waiting_user","paused"])("[T-1495] %s 只在明确继续时控制原任务并观察回执", async (status) => {
    mockSearch = "copilot=open&surface=positioning";
    mockCurrentTaskId = "resumable";
    mockError = new Error("本次执行需要你处理权限、登录或模型配置，处理后再继续。");
    mockMessages = [
      {id:"u",role:"user",parts:[{type:"text",text:"帮我梳理账号定位"}]},
      {id:"a",role:"assistant",parts:[],metadata:{execution:{executionTaskId:"resumable",status}}},
    ];
    commandExecutionTasks.mockClear().mockResolvedValue({});
    render(<AICopilotContent viewModel={VM} />);
    expect(commandExecutionTasks).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button",{name:"继续原任务"}));
    await waitFor(()=>expect(regenerate).toHaveBeenCalledTimes(1));
    expect(commandExecutionTasks).toHaveBeenCalledWith(expect.objectContaining({body:{taskIds:["resumable"],command:"resume",idempotencyKey:expect.any(String)}}));
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("[T-1495] 原回执核验被拒后不沿用旧消息的等待状态", () => {
    mockCurrentTaskId = "resumable";
    mockError = new Error("CHAT_RESULT_UNCONFIRMED");
    mockMessages = [
      {id:"u",role:"user",parts:[{type:"text",text:"帮我梳理账号定位"}]},
      {id:"a",role:"assistant",parts:[],metadata:{execution:{executionTaskId:"resumable",status:"waiting_user"}}},
    ];
    render(<AICopilotContent viewModel={VM} />);
    expect(screen.queryByRole("button",{name:"继续原任务"})).toBeNull();
    expect(screen.getByText("本轮对话已停止")).toBeVisible();
  });

  it("[T-1495] 继续回执晚到不触发下一轮观察", async () => {
    mockCurrentTaskId = "resumable";
    mockError = new Error("需要处理");
    mockMessages = [
      {id:"u",role:"user",parts:[{type:"text",text:"帮我梳理账号定位"}]},
      {id:"a",role:"assistant",parts:[],metadata:{execution:{executionTaskId:"resumable",status:"waiting_user"}}},
    ];
    let finish!:()=>void;
    commandExecutionTasks.mockReturnValueOnce(new Promise<void>(resolve=>{finish=resolve;}));
    render(<AICopilotContent viewModel={VM} />);
    fireEvent.click(screen.getByRole("button",{name:"继续原任务"}));
    mockCurrentTaskId="next";
    await act(async()=>{finish();});
    expect(regenerate).not.toHaveBeenCalled();
  });

  it("[T-1495] 旧任务失败不能阻止本轮断线恢复", () => {
    mockCurrentTaskId = "current";
    mockError = new Error("connection lost");
    mockMessages = [
      {id:"u",role:"user",parts:[{type:"text",text:"帮我梳理账号定位"}]},
      {id:"a",role:"assistant",parts:[],metadata:{execution:{executionTaskId:"old",status:"failed"}}},
    ];
    render(<AICopilotContent viewModel={VM} />);
    expect(screen.getByText("正在恢复本轮生成")).toBeVisible();
  });

  it("[TEST-T1023-04] 已有后台任务时停止重连也不把任务说成失败", async () => {
    vi.useFakeTimers();
    mockCurrentTaskId = "execution-original";
    mockError = new Error("聊天事件连接中断，已完成内容仍保存在原任务中。");
    mockMessages = [
      { id: "u-durable", role: "user", parts: [{ type: "text", text: "继续生成报告" }] },
    ];
    regenerate.mockResolvedValue(undefined);

    render(<AICopilotContent viewModel={VM} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(7_100);
    });

    expect(screen.getByText("自动恢复暂未取得进展")).toBeInTheDocument();
    expect(screen.getByText(/后台任务和已完成内容都已保留/)).toBeInTheDocument();
    expect(screen.queryByText(/任务失败/)).not.toBeInTheDocument();
    vi.useRealTimers();
  });

  it("[T-1023] 组件卸载后清理恢复计时器，不在后台继续发请求", async () => {
    vi.useFakeTimers();
    mockError = new Error("temporary upstream failure");
    mockMessages = [
      { id: "u-unmount", role: "user", parts: [{ type: "text", text: "生成报告" }] },
    ];
    const view = render(<AICopilotContent viewModel={VM} />);
    view.unmount();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(regenerate).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it.each(["CHAT_RESULT_UNCONFIRMED", "本次执行结果尚未确认，请在任务中心核对原任务，避免重复操作。"])("[T-957] 原任务结果未知时不显示重新提交按钮：%s", (message) => {
    mockError = new Error(message);
    mockMessages = [{ id: "u1", role: "user", parts: [{ type: "text", text: "复盘当前作品" }] }];
    render(<AICopilotContent viewModel={VM} />);
    expect(screen.getByText("本轮对话已停止")).toBeInTheDocument();
    expect(screen.getByText(/外部操作未返回确认结果/)).toBeInTheDocument();
    expect(document.querySelector('[data-slot="copilot-error-retry"]')).toBeNull();
    expect(screen.queryByText("刚才输入的内容还在，可以直接再试一次。")).not.toBeInTheDocument();
    expect(regenerate).not.toHaveBeenCalled();
  });

  it.each([
    ["STRUCTURED_OUTPUT_INVALID", "格式不符合要求"],
    ["模型返回的格式不符合要求，已停止自动重试。已完成内容已保留，你可以调整要求后重新生成。", "格式不符合要求"],
    ["CODEX_MODEL_AUTH_REQUIRED", "身份验证"],
    ["CODEX_MODEL_ACCESS_DENIED", "访问权限"],
    ["CODEX_MODEL_RATE_LIMITED", "请求受限"],
    ["CODEX_TOOL_SCHEMA_EXHAUSTED", "核对原任务"],
  ])("格式错误与授权拒绝已经停止时即使末条元数据缺失也不进入自动恢复 %s", (message, hint) => {
    mockError = new Error(message);
    mockMessages = [{ id: "failed-turn", role: "user", parts: [{ type: "text", text: "请求一次" }] }];
    render(<AICopilotContent viewModel={VM} />);
    const error = document.querySelector('[data-slot="copilot-error"]')!;
    expect(error).toHaveTextContent(hint);
    expect(error).not.toHaveTextContent("自动恢复");
    expect(document.querySelector('[data-slot="copilot-error-retry"]')).toBeNull();
    if (message.startsWith("CODEX_MODEL_")) {
      expect(document.querySelector('[data-slot=copilot-error-engine-settings-link]')).toHaveAttribute("href","/settings?highlight=assistant-engine");
    }
    if (message.startsWith("CODEX_")) {
      expect(screen.getByRole("button",{name:"查看历史记录"})).toHaveAttribute("data-slot","copilot-error-task-center-link");
      expect(error.querySelector('a[href="/automations"]')).toBeNull();
      expect(error).not.toHaveTextContent("任务中心");
    }
    expect(regenerate).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  function pendingChat() {
    window.localStorage.removeItem("creatoros:current-group");
    window.localStorage.setItem("copilot:conv:global","conversation-one");
    listMessages.mockResolvedValue([{id:"original",role:"user",content:"待答复的问题",modelMetadata:{chatTaskId:"saved-task"}}]);
    setMessages.mockImplementation((rows) => {
      const session = mockedLiveSession as {chat:{messages:typeof rows}};
      session.chat.messages = rows;
    });
    return {
      id:"saved-task", taskType:"copilot.assist", runtimeStatus:"running", executionTaskId:"saved-execution",
      inputData:{kind:"chat.run",sourceMessageId:"original",conversationId:"conversation-one"},
    };
  }
  it("[T-1508] 列表外任务暂时不可读时停止观察，点核对原任务只读一次并恢复真正的暂停操作",async()=>{
    const row={...pendingChat(),runtimeStatus:"waiting_user",errorCode:CHAT_MODEL_RETRY_PAUSED};
    getTask.mockRejectedValueOnce(new Error("private-upstream")).mockResolvedValueOnce(row);
    const view=render(<AICopilotContent viewModel={VM}/>);
    await waitFor(()=>expect(getTask).toHaveBeenCalledOnce());
    mockMessages=setMessages.mock.calls.at(-1)![0];
    view.rerender(<AICopilotContent viewModel={VM}/>);
    const alert=view.container.querySelector('[data-slot="copilot-error"]');
    expect(alert).toHaveTextContent("暂时无法核对原任务");
    expect(alert).not.toHaveTextContent(/自动恢复|正在恢复|private-upstream/);
    vi.useFakeTimers();
    try{await act(async()=>{await vi.advanceTimersByTimeAsync(30_000);});}
    finally{vi.useRealTimers();}
    expect(getTask).toHaveBeenCalledOnce();
    await act(async()=>{fireEvent.click(screen.getByRole("button",{name:"核对原任务"}));});
    expect(getTask).toHaveBeenCalledTimes(2);
    expect(getTask).toHaveBeenLastCalledWith({params:{taskId:"saved-task"},query:undefined,body:undefined});
    expect(screen.getByRole("button",{name:"继续原任务"})).toBeEnabled();
    expect(view.container.textContent).toContain(CHAT_MODEL_RETRY_PAUSED_MESSAGE);
    expect(commandExecutionTasks).not.toHaveBeenCalled();
    expect(regenerate).not.toHaveBeenCalled();
    expect(observeHistory).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
  });
  it.each([
    ["cancelled","原任务已取消"],["running","原任务正在执行"],["succeeded","原任务已完成"],
    ["retry_wait","原任务正在等待重试"],["failed","原任务未完成"],
  ])("[T-1507] 实时停止后核对原任务，展示服务端最新状态 %s，不重跑",async(runtimeStatus,hint)=>{
    mockCurrentTaskId="resumable";
    mockError=new Error("CODEX_MODEL_RATE_LIMITED");
    mockMessages=[{id:"u",role:"user",parts:[{type:"text",text:"请核对"}]}];
    getTask.mockResolvedValue({id:"saved-task",taskType:"copilot.assist",executionTaskId:"resumable",runtimeStatus,
      errorMessage:"private-upstream",inputData:{kind:"chat.run",conversationId:"c",sourceMessageId:"u"}});
    const view=render(<AICopilotContent viewModel={VM}/>);
    expect(getTask).not.toHaveBeenCalled();
    await act(async()=>{fireEvent.click(screen.getByRole("button",{name:"核对原任务"}));});
    expect(getTask).toHaveBeenCalledWith({params:{taskId:"saved-task"},query:undefined,body:undefined});
    const alert=view.container.querySelector('[data-slot="copilot-error"]');
    expect(alert).toHaveTextContent(hint);
    expect(alert).not.toHaveTextContent(/saved-task|resumable|private-upstream|任务中心/);
    expect(commandExecutionTasks).not.toHaveBeenCalled();
    expect(regenerate).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
  });
  it.each(["business","conversation","source","execution","late"])("[T-1507] 刷新后的停止提示只核对同一回执，拒绝错位或迟到结果 %s",async(mode)=>{
    const row={...pendingChat(),runtimeStatus:"unknown_result",errorCode:"CODEX_MODEL_RATE_LIMITED"};
    listTasks.mockResolvedValue([row]);
    let resolve!:(result:unknown)=>void;
    getTask.mockReturnValueOnce(new Promise(done=>{resolve=done;}));
    const view=render(<AICopilotContent viewModel={VM}/>);
    await waitFor(()=>expect(setMessages).toHaveBeenCalled());
    mockMessages=setMessages.mock.calls.at(-1)![0];
    view.rerender(<AICopilotContent viewModel={VM}/>);
    const button=screen.getByRole("button",{name:"核对原任务"});
    fireEvent.click(button);
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(getTask).toHaveBeenCalledOnce();
    if(mode==="late")fireEvent.click(view.container.querySelector('[data-slot="ai-copilot-new"]')!);
    await act(async()=>{resolve({...row,runtimeStatus:"succeeded",
      id:mode==="business"?"other":row.id,executionTaskId:mode==="execution"?"other":row.executionTaskId,
      inputData:{...row.inputData,conversationId:mode==="conversation"?"other":row.inputData.conversationId,
        sourceMessageId:mode==="source"?"other":row.inputData.sourceMessageId}});});
    expect(view.container.textContent).not.toContain("原任务已完成");
    if(mode!=="late")expect(view.container.textContent).toContain("无法确认原任务");
    expect(commandExecutionTasks).not.toHaveBeenCalled();
    expect(observeHistory).not.toHaveBeenCalled();
    expect(regenerate).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
  });
  it.each(["resumable","stale",null])("[T-1508] 实时暂停拒绝自动恢复，只允许匹配回执继续 %s",async(id)=>{
    mockCurrentTaskId="resumable";
    mockError=new Error(CHAT_MODEL_RETRY_PAUSED_MESSAGE);
    mockMessages=[{id:"u",role:"user",parts:[{type:"text",text:"这轮已暂停"}]}];
    if(id) mockMessages.push({id:"a",role:"assistant",parts:[],metadata:{execution:{executionTaskId:id,status:"waiting_user",attempt:3}}});
    const view=render(<AICopilotContent viewModel={VM}/>);
    const alert=view.container.querySelector('[data-slot="copilot-error"]');
    expect(alert).toHaveTextContent("本轮生成已暂停");
    expect(alert).toHaveTextContent(CHAT_MODEL_RETRY_PAUSED_MESSAGE);
    expect(alert?.querySelector('[data-slot="copilot-error-settings-link"],[data-slot="copilot-error-retry"]')).toBeNull();
    expect(commandExecutionTasks).not.toHaveBeenCalled();
    expect(regenerate).not.toHaveBeenCalled();
    if(id==="resumable"){
      fireEvent.click(screen.getByRole("button",{name:"继续原任务"}));
      await waitFor(()=>expect(regenerate).toHaveBeenCalledOnce());
      expect(commandExecutionTasks).toHaveBeenCalledWith(expect.objectContaining({body:{
        command:"resume",taskIds:["resumable"],idempotencyKey:"pi-resume:v1:3:resumable",
      }}));
    }else expect(screen.queryByRole("button",{name:"继续原任务"})).toBeNull();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  async function openPausedTurn(mode:string) {
    const paused={...pendingChat(),runtimeStatus:"waiting_user",errorCode:CHAT_MODEL_RETRY_PAUSED};
    if(mode==="off-list")getTask.mockResolvedValue(paused);
    else listTasks.mockResolvedValue([mode==="wrong-task"?{...paused,id:"wrong"}:paused]);
    const view=render(<AICopilotContent viewModel={VM}/>);
    await waitFor(()=>expect(setMessages).toHaveBeenCalled());
    mockMessages=setMessages.mock.calls.at(-1)![0];
    view.rerender(<AICopilotContent viewModel={VM}/>);
    return view;
  }
  it.each(["recent","off-list","refresh","cancel","switch"])("[T-1508] 暂停历史保持原任务，明确操作才订阅，迟到回执不串会话 %s",async(mode)=>{
    const view=await openPausedTurn(mode);
    const alert=view.container.querySelector('[data-slot="copilot-error"]');
    expect(alert).toHaveTextContent(CHAT_MODEL_RETRY_PAUSED_MESSAGE);
    expect(view.container.querySelector('[data-slot="copilot-error-retry"]')).toBeNull();
    const resume=screen.getByRole("button",{name:"继续原任务"});
    await waitFor(()=>expect(resume).toBeEnabled());
    expect(commandExecutionTasks).not.toHaveBeenCalled();
    expect(observeHistory).not.toHaveBeenCalled();
    expect(regenerate).not.toHaveBeenCalled();
    if(mode==="refresh"){
      fireEvent.click(screen.getByRole("button",{name:"刷新状态"}));
      expect(commandExecutionTasks).not.toHaveBeenCalled();
    }else{
      let finish!:()=>void;
      commandExecutionTasks.mockReturnValueOnce(new Promise<void>(resolve=>{finish=resolve;}));
      const button=mode==="cancel"?screen.getByRole("button",{name:"取消任务"}):resume;
      fireEvent.click(button);
      expect(button).toBeDisabled();
      fireEvent.click(button);
      expect(commandExecutionTasks).toHaveBeenCalledOnce();
      expect(commandExecutionTasks).toHaveBeenCalledWith(expect.objectContaining({body:{
        taskIds:["saved-execution"],command:mode==="cancel"?"cancel":"resume",idempotencyKey:expect.any(String),
      }}));
      expect(observeHistory).not.toHaveBeenCalled();
      if(mode==="switch")fireEvent.click(view.container.querySelector('[data-slot="ai-copilot-new"]')!);
      await act(async()=>{finish();});
    }
    if(mode==="switch"){
      expect(observeHistory).not.toHaveBeenCalled();
      expect(regenerate).not.toHaveBeenCalled();
    }else{
      expect(observeHistory).toHaveBeenCalledWith({
        executionTaskId:"saved-execution",sourceMessageId:"original",conversationId:"conversation-one",
      });
      expect(regenerate).toHaveBeenCalledOnce();
      expect(regenerate).toHaveBeenCalledWith({messageId:"original"});
    }
    expect(sendMessage).not.toHaveBeenCalled();
  });
  it.each(["切换同批", "切回之后"])("[T-1525] 切回缓存会话后只观察新核对的执行，旧继续回执不重复订阅 %s", async timing => {
    const running = pendingChat();
    getTask.mockResolvedValueOnce({ ...running, runtimeStatus: "waiting_user", errorCode: CHAT_MODEL_RETRY_PAUSED })
      .mockResolvedValue(running);
    const view = render(<AICopilotContent viewModel={VM} />);
    await act(async () => {});
    mockMessages = setMessages.mock.calls.at(-1)![0];
    view.rerender(<AICopilotContent viewModel={VM} />);
    const resume = screen.getByRole("button", { name: "继续原任务" });
    await waitFor(() => expect(resume).toBeEnabled());
    let finish!: () => void;
    commandExecutionTasks.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
    fireEvent.click(resume);
    expect(commandExecutionTasks).toHaveBeenCalledOnce();
    await act(async () => {
      window.localStorage.setItem("creatoros:current-group", "other");
      window.dispatchEvent(new Event("creatoros:accounts-changed"));
      window.localStorage.removeItem("creatoros:current-group");
      window.dispatchEvent(new Event("creatoros:accounts-changed"));
      if (timing === "切换同批") { finish(); await Promise.resolve(); }
    });
    expect(listMessages).toHaveBeenCalledOnce();
    expect(getTask).toHaveBeenCalledTimes(2);
    expect(observeHistory).toHaveBeenCalledOnce();
    if (timing === "切回之后") await act(async () => { finish(); });
    expect(observeHistory).toHaveBeenCalledOnce();
    expect(regenerate).toHaveBeenCalledOnce();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("[T-1508] 最近任务与历史消息保存的任务 ID 不符时不得接管",async()=>{
    const view=await openPausedTurn("wrong-task");
    expect(view.container.querySelector('[data-slot="copilot-error"]')).toBeNull();
    expect(screen.queryByRole("button",{name:"继续原任务"})).toBeNull();
    expect(observeHistory).not.toHaveBeenCalled();
    expect(regenerate).not.toHaveBeenCalled();
  });
  it("[T-1508] 关闭面板后重开，列表外的原任务仍可继续，未重新发送问题",async()=>{
    const view=await openPausedTurn("off-list");
    view.unmount();
    render(<AICopilotContent viewModel={VM}/>);
    expect(await screen.findByRole("button",{name:"继续原任务"})).toBeVisible();
    expect(commandExecutionTasks).not.toHaveBeenCalled();
    expect(listMessages).toHaveBeenCalledOnce();
    expect(observeHistory).not.toHaveBeenCalled();
    expect(regenerate).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it.each(["running","succeeded"])("刷新后只订阅原回合，复用任务列表且不提交新消息 %s",async(runtimeStatus)=>{
    const row=pendingChat();
    listTasks.mockResolvedValue([{...row,runtimeStatus}]);
    const view=render(<AICopilotContent viewModel={VM}/>);
    await waitFor(()=>expect(observeHistory).toHaveBeenCalledWith({
      conversationId:"conversation-one",sourceMessageId:"original",executionTaskId:"saved-execution",
    }));
    expect(regenerate).toHaveBeenCalledWith({messageId:"original"});
    view.rerender(<AICopilotContent viewModel={VM}/>);
    expect(regenerate).toHaveBeenCalledOnce();
    expect(getTask).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
  });
  it.each([
    ["CODEX_MODEL_AUTH_REQUIRED","unknown_result","身份验证"],
    ["CODEX_MODEL_ACCESS_DENIED","unknown_result","访问权限"],
    ["CODEX_MODEL_RATE_LIMITED","unknown_result","请求受限"],
    ["CODEX_TOOL_SCHEMA_EXHAUSTED","unknown_result","已停止自动调用"],
    ["STRUCTURED_OUTPUT_INVALID","failed","已停止自动重试"],
  ])("列表外的停止回执 %s 按历史身份核对，恢复提示且不启动观察",async(errorCode,runtimeStatus,hint)=>{
    getTask.mockResolvedValue({...pendingChat(),runtimeStatus,errorCode});
    const view=render(<AICopilotContent viewModel={VM}/>);
    await waitFor(()=>expect(getTask).toHaveBeenCalledOnce());
    mockMessages=[{id:"original",role:"user",parts:[{type:"text",text:"待答复的问题"}]}];
    view.rerender(<AICopilotContent viewModel={VM}/>);
    await waitFor(()=>expect(document.querySelector("[data-slot=copilot-error]")?.textContent).toContain(hint));
    expect(document.querySelector("[data-slot=copilot-error-retry]")).toBeNull();
    expect(observeHistory).not.toHaveBeenCalled();
    expect(regenerate).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
    expect(getTask).toHaveBeenCalledOnce();
    mockMessages=[...mockMessages,{id:"reply",role:"assistant",parts:[{type:"text",text:"已答复"}]}];
    view.rerender(<AICopilotContent viewModel={VM}/>);
    expect(document.querySelector("[data-slot=copilot-error]")).toBeNull();
  });
  it("刷新后只订阅原回合，记录被挤出列表时按历史任务身份核对一次",async()=>{
    getTask.mockResolvedValue(pendingChat());
    render(<AICopilotContent viewModel={VM}/>);
    await waitFor(()=>expect(regenerate).toHaveBeenCalledOnce());
    expect(getTask).toHaveBeenCalledOnce();
    expect(getTask).toHaveBeenCalledWith(expect.objectContaining({params:{taskId:"saved-task"}}));
    expect(sendMessage).not.toHaveBeenCalled();
  });
  it.each(["cancelled","unknown_result","waiting_user","paused","failed","other-task","other-source","other-conversation","answered"])("刷新后只订阅原回合，不接管 %s",async(mode)=>{
    const row=pendingChat();
    if(mode==="answered")listMessages.mockResolvedValue([
      {id:"original",role:"user",content:"历史",modelMetadata:{chatTaskId:"saved-task"}},
      {id:"response",role:"assistant",content:"答复"},
    ]);
    if(mode==="other-task")row.id="newer";
    else if(mode==="other-source")row.inputData.sourceMessageId="other";
    else if(mode==="other-conversation")row.inputData.conversationId="another";
    else if(mode!=="answered")row.runtimeStatus=mode;
    listTasks.mockResolvedValue([row]);
    getTask.mockResolvedValue(row);
    render(<AICopilotContent viewModel={VM}/>);
    await waitFor(()=>expect(setMessages).toHaveBeenCalled());
    expect(observeHistory).not.toHaveBeenCalled();
    expect(regenerate).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
  });
  it("刷新后只订阅原回合，查找期间切到新对话就丢弃迟到回执",async()=>{
    const row=pendingChat();
    let resolve!: (task:typeof row)=>void;
    getTask.mockReturnValue(new Promise(done=>{resolve=done;}));
    const view=render(<AICopilotContent viewModel={VM}/>);
    await waitFor(()=>expect(getTask).toHaveBeenCalledOnce());
    fireEvent.click(view.container.querySelector('[data-slot="ai-copilot-new"]')!);
    await act(async()=>{resolve(row);});
    expect(regenerate).not.toHaveBeenCalled();
    expect(observeHistory).not.toHaveBeenCalled();
  });

  it.each([
    ["CODEX_MODEL_AUTH_REQUIRED","unknown_result","身份验证"],
    ["CODEX_MODEL_ACCESS_DENIED","unknown_result","访问权限"],
    ["CODEX_MODEL_RATE_LIMITED","unknown_result","请求受限"],
    ["CODEX_TOOL_SCHEMA_EXHAUSTED","unknown_result","已停止自动调用"],
    ["STRUCTURED_OUTPUT_INVALID","failed","已停止自动重试"],
  ])("历史末条匹配服务端格式错误时恢复提示，不新增请求 %s",async(errorCode,runtimeStatus,hint)=>{
    window.localStorage.removeItem("creatoros:current-group");
    window.localStorage.setItem("copilot:conv:global","conversation-one");
    listMessages.mockResolvedValue([{id:"original",role:"user",content:"历史问题"}]);
    const issue={id:"task",taskType:"copilot.assist",executionTaskId:"failed-execution",inputData:{kind:"chat.run",sourceMessageId:"original",conversationId:"conversation-one"},errorCode,runtimeStatus};
    listTasks.mockResolvedValue([issue]);
    const view=render(<AICopilotContent viewModel={VM}/>);
    await waitFor(()=>expect(setMessages).toHaveBeenCalledWith([expect.objectContaining({id:"original"})]));
    mockMessages=[{id:"original",role:"user",parts:[{type:"text",text:"历史问题"}]}];
    view.rerender(<AICopilotContent viewModel={VM}/>);
    expect(document.querySelector("[data-slot=copilot-error]")?.textContent).toContain(hint);
    expect(document.querySelector("[data-slot=copilot-error-retry]")).toBeNull();
    mockMessages=[...mockMessages,{id:"reply",role:"assistant",parts:[{type:"text",text:"这轮已经答复"}]}];
    view.rerender(<AICopilotContent viewModel={VM}/>);
    expect(document.querySelector("[data-slot=copilot-error]")).toBeNull();
    expect(sendMessage).not.toHaveBeenCalled();
    expect(regenerate).not.toHaveBeenCalled();
    expect(listTasks).toHaveBeenCalledOnce();
  });
  it.each(["other","newer"])("不展示其他会话或已被后续执行取代的停止回执 %s",async(mode)=>{
    window.localStorage.removeItem("creatoros:current-group");
    window.localStorage.setItem("copilot:conv:global","conversation-one");
    listMessages.mockResolvedValue([{id:"original",role:"user",content:"历史问题"}]);
    const issue={id:"task",taskType:"copilot.assist",executionTaskId:"old",inputData:{kind:"chat.run",sourceMessageId:"original",conversationId:mode==="other"?"conversation-two":"conversation-one"},errorCode:"CODEX_TOOL_SCHEMA_EXHAUSTED",runtimeStatus:"unknown_result"};
    listTasks.mockResolvedValue(mode==="other"?[issue]:[{...issue,id:"newer",runtimeStatus:"running",executionTaskId:"new",errorCode:null},issue]);
    const view=render(<AICopilotContent viewModel={VM}/>);
    await waitFor(()=>expect(setMessages).toHaveBeenCalledWith([expect.objectContaining({id:"original"})]));
    mockMessages=[{id:"original",role:"user",parts:[{type:"text",text:"历史问题"}]}];
    view.rerender(<AICopilotContent viewModel={VM}/>);
    expect(document.querySelector("[data-slot=copilot-error]")).toBeNull();
    expect(regenerate).not.toHaveBeenCalled();
  });

  it("[T-957] 定位结果未知时提供开新定位对话，但不重发原任务", async () => {
    mockSearch = "copilot=open&surface=positioning";
    mockError = new Error("CHAT_RESULT_UNCONFIRMED");
    mockMessages = [{ id: "u-positioning", role: "user", parts: [{ type: "text", text: "重新定位" }] }];
    render(<AICopilotContent viewModel={VM} />);
    const button = await screen.findByRole("button", { name: "开新定位对话" });
    expect(document.querySelector('[data-slot="copilot-error-retry"]')).toBeNull();
    fireEvent.click(button);
    expect(regenerate).not.toHaveBeenCalled();
    expect(setMessages).toHaveBeenCalledWith([]);
    const body = await (initialChatTransport?.body as (() => Record<string, unknown>))();
    expect(body).toMatchObject({ chatContext: { functionKey: "positioning.generate" } });
    expect((screen.getByLabelText("定位对话内容") as HTMLTextAreaElement).value).toContain("定位路径：scratch");
  });

  it("[T-913] 模型未配置 → 直接打开模型设置，不再显示泛化重试", () => {
    mockError = new Error("LlmCredentialError: 无可用 LLM 凭据");
    mockMessages = [
      { id: "u1", role: "user", parts: [{ type: "text", text: "帮我生成一版" }] },
    ];
    render(<AICopilotContent viewModel={VM} />);

    expect(screen.getByText("完成 AI 设置后继续")).toBeInTheDocument();
    expect(screen.getByText("刚才输入的内容已经保留。完成设置后，回来即可继续。")).toBeInTheDocument();
    const settings = document.querySelector(
      '[data-slot="copilot-error-settings-link"]',
    ) as HTMLAnchorElement;
    expect(settings).not.toBeNull();
    expect(settings.getAttribute("href")).toBe("/settings?highlight=text-model");
    expect(settings.textContent).toContain("去设置 AI 模型");
    expect(document.querySelector('[data-slot="copilot-error-retry"]')).toBeNull();
  });

  it("[T-913] 定位未完成 → 直达定位中心，不误导去模型设置", () => {
    mockError = new Error("POSITIONING_MISSING");
    mockMessages = [
      { id: "u1", role: "user", parts: [{ type: "text", text: "基于我的定位出题" }] },
    ];
    render(<AICopilotContent viewModel={VM} />);

    expect(screen.getByText("先完成账号定位")).toBeInTheDocument();
    expect(screen.getByText("刚才输入的内容已经保留。保存一版定位后，回来即可继续。")).toBeInTheDocument();
    const positioning = document.querySelector(
      '[data-slot="copilot-error-positioning-link"]',
    ) as HTMLAnchorElement;
    expect(positioning).not.toBeNull();
    expect(positioning.getAttribute("href")).toBe("/positioning");
    expect(document.querySelector('[data-slot="copilot-error-settings-link"]')).toBeNull();
    expect(document.querySelector('[data-slot="copilot-error-retry"]')).toBeNull();
  });

  it("[T-715] 受管额度不足 → 显示充值入口，不显示模型设置或无意义重试", async () => {
    // 页面还有独立的引擎状态读取，不能消耗充值接口的回执。
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      if (String(input) === "/api/v1/local/ai-credits/connect") {
        return new Response(JSON.stringify({
          openUrl: "https://growth.example/credits/launch#PORTAL_CODE_123",
        }), {status: 200, headers: {"content-type": "application/json"}});
      }
      return new Response(JSON.stringify({engines: []}), {
        status: 200, headers: {"content-type": "application/json"},
      });
    });
    const user = userEvent.setup();
    mockError = new Error("AI 额度不足，请充值后再试。");
    mockMessages = [
      { id: "u1", role: "user", parts: [{ type: "text", text: "生成文案" }] },
    ];
    render(<AICopilotContent viewModel={VM} />);

    expect(screen.getByText("AI 额度需要补充")).toBeInTheDocument();
    expect(screen.getByText("刚才输入的内容已经保留。补充额度后，回来即可继续。")).toBeInTheDocument();
    expect(document.querySelector('[data-slot="copilot-error-settings-link"]')).toBeNull();
    expect(document.querySelector('[data-slot="copilot-error-retry"]')).toBeNull();
    const recharge = screen.getByRole("button", { name: "查看额度并充值" });
    await user.click(recharge);

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/local/ai-credits/connect",
        { method: "POST", headers: {}, cache: "no-store", redirect: "manual", signal: expect.any(AbortSignal) },
      ),
    );
    await waitFor(() =>
      expect(openExternalUrl).toHaveBeenCalledWith(
        "https://growth.example/credits/launch#PORTAL_CODE_123",
      ),
    );
  });

  it("[T-096 矩阵#3] 会话持久化:该 scope 存过 conversationId → 挂载读回历史(左下角开→关→再开恢复同一会话)", async () => {
    // 本例恢复原无owner会话bucket前提；只读/清指针，不提交新的消息或生成任务。
    window.localStorage.removeItem("creatoros:current-group");
    // 预置该 scope(裸打开 = global,不再借 topics 桶)的指针 + 后端返回两条历史消息。
    window.localStorage.setItem("copilot:conv:global", "conv-restore");
    listMessages.mockResolvedValueOnce([
      { id: "m1", role: "user", content: "上次问的" },
      { id: "m2", role: "assistant", content: "上次答的" },
    ]);
    render(<AICopilotContent viewModel={VM} />);

    await waitFor(() => {
      expect(listMessages).toHaveBeenCalledWith(
        expect.objectContaining({
          params: { conversationId: "conv-restore" },
        }),
      );
    });
    // 映射后的 UIMessage[] 喂给 setMessages(读回填充对话)。
    await waitFor(() => {
      expect(setMessages).toHaveBeenCalledWith([
        expect.objectContaining({
          id: "m1",
          role: "user",
          parts: [{ type: "text", text: "上次问的" }],
        }),
        expect.objectContaining({
          id: "m2",
          role: "assistant",
          parts: [{ type: "text", text: "上次答的" }],
        }),
      ]);
    });
  });

  it("[T-096] 会话持久化:指针读回失败(会话被删)→ 清失效指针 + 落服务端兜底,自愈不毁档", async () => {
    // 本例恢复原无owner会话bucket前提；只读/清指针，不提交新的消息或生成任务。
    window.localStorage.removeItem("creatoros:current-group");
    window.localStorage.setItem("copilot:conv:global", "conv-gone");
    listMessages.mockRejectedValueOnce(new Error("404 conversation not found"));
    render(<AICopilotContent viewModel={VM} />);

    await waitFor(() => {
      expect(listMessages).toHaveBeenCalled();
    });
    // 失效指针被清除;随即走服务端兜底(listConversations?scope=global,mock 空 → 诚实空会话)。
    await waitFor(() => {
      expect(window.localStorage.getItem("copilot:conv:global")).toBeNull();
    });
    await waitFor(() => {
      expect(listConversations).toHaveBeenCalledWith(
        expect.objectContaining({
          query: expect.objectContaining({ scope: "global" }),
        }),
      );
    });
  });

  it("[T-096 矩阵#4] 清 localStorage 后再开 → 服务端兜底恢复该 scope 最近会话(根因链 3/4 根治)", async () => {
    // 本例恢复原无owner会话bucket前提；只读/清指针，不提交新的消息或生成任务。
    window.localStorage.removeItem("creatoros:current-group");
    // 无任何本地指针;服务端该 scope 有一条最近会话 → 自动恢复它的消息。
    listConversations.mockResolvedValueOnce([
      { id: "conv-latest", title: "上次的全局对话", createdAt: "2026-07-01T08:00:00.000Z" },
    ]);
    listMessages.mockResolvedValueOnce([
      { id: "m1", role: "assistant", content: "我们上次聊到这里" },
    ]);
    render(<AICopilotContent viewModel={VM} />);

    // 兜底查询限定当前 scope(global),只取最近一条。
    await waitFor(() => {
      expect(listConversations).toHaveBeenCalledWith(
        expect.objectContaining({
          query: expect.objectContaining({ page: 1, pageSize: 1, scope: "global" }),
        }),
      );
    });
    // 恢复该会话:读回消息 + 指针重建。
    await waitFor(() => {
      expect(listMessages).toHaveBeenCalledWith(
        expect.objectContaining({ params: { conversationId: "conv-latest" } }),
      );
    });
    await waitFor(() => {
      expect(window.localStorage.getItem("copilot:conv:global")).toBe(
        "conv-latest",
      );
    });
  });

  it("[T-096 矩阵#5] 选题岛「新对话」只清 surface:topics 指针,global 指针纹丝不动(不同桶互不覆盖)", async () => {
    // 本例恢复原无owner会话bucket前提；只读/清指针，不提交新的消息或生成任务。
    window.localStorage.removeItem("creatoros:current-group");
    const user = userEvent.setup();
    // 左下角(global)已有延续中的会话指针;当前面板从选题岛打开(surface=topics)。
    window.localStorage.setItem("copilot:conv:global", "conv-global-keep");
    window.localStorage.setItem("copilot:conv:surface:topics", "conv-topics");
    mockSearch = "copilot=open&surface=topics";
    render(<AICopilotContent viewModel={VM} />);

    await user.click(screen.getByRole("button", { name: /新对话/ }));
    // 选题岛自己的桶被清;global 桶不受影响。
    expect(
      window.localStorage.getItem("copilot:conv:surface:topics"),
    ).toBeNull();
    expect(window.localStorage.getItem("copilot:conv:global")).toBe(
      "conv-global-keep",
    );
  });

  it("[T-096 矩阵#9] 历史记录:点开 → listConversations 只列当前 scope;点某条 → 读回该会话消息", async () => {
    const user = userEvent.setup();
    // 第一次调用是挂载时的服务端兜底(该 scope 无历史);第二次才是「历史记录」面板。
    listConversations.mockResolvedValueOnce([]);
    listConversations.mockResolvedValueOnce([
      { id: "conv-a", title: "选题：AI 浏览器", createdAt: "2026-06-20T08:30:00.000Z" },
      { id: "conv-b", title: "选题：短视频留存", createdAt: "2026-06-21T09:00:00.000Z" },
    ]);
    listMessages.mockResolvedValueOnce([
      { id: "x1", role: "assistant", content: "会话 A 的历史" },
    ]);
    render(<AICopilotContent viewModel={VM} />);
    // 等挂载兜底完成,避免与面板懒加载竞争 mock 队列。
    await waitFor(() => expect(listConversations).toHaveBeenCalledTimes(1));

    // 点「历史记录」→ 懒加载列表(限定当前 scope=global —— 跨 scope 会话不出现)。
    await user.click(screen.getByRole("button", { name: /历史记录/ }));
    await waitFor(() => {
      expect(listConversations).toHaveBeenLastCalledWith(
        expect.objectContaining({
          query: expect.objectContaining({ scope: "global" }),
        }),
      );
    });
    // 面板标注范围(诚实提示只列本入口)。
    expect(
      document.querySelector('[data-slot="copilot-history-scope"]'),
    ).not.toBeNull();
    const item = await screen.findByText("选题：AI 浏览器");
    expect(item).not.toBeNull();

    // 点某条 → 读回该会话消息(listMessages 带其 id + setMessages 填充)。
    await user.click(item);
    await waitFor(() => {
      expect(listMessages).toHaveBeenCalledWith(
        expect.objectContaining({ params: { conversationId: "conv-a" } }),
      );
    });
    await waitFor(() => {
      expect(setMessages).toHaveBeenCalledWith([
        expect.objectContaining({
          id: "x1",
          parts: [{ type: "text", text: "会话 A 的历史" }],
        }),
      ]);
    });
  });

  it("新对话:点「新对话」→ 清空会话 + 清当前 scope 的指针(同 scope 内新开一条)", async () => {
    // 本例恢复原无owner会话bucket前提；只读/清指针，不提交新的消息或生成任务。
    window.localStorage.removeItem("creatoros:current-group");
    const user = userEvent.setup();
    window.localStorage.setItem("copilot:conv:global", "conv-existing");
    render(<AICopilotContent viewModel={VM} />);

    await user.click(screen.getByRole("button", { name: /新对话/ }));
    expect(setMessages).toHaveBeenCalledWith([]);
    expect(window.localStorage.getItem("copilot:conv:global")).toBeNull();
  });

  async function switchGroup() {
    await act(async () => {
      window.localStorage.setItem("creatoros:current-group", "second-group");
      window.dispatchEvent(new Event("creatoros:accounts-changed"));
    });
  }

  describe("T-039b @项目引用", () => {
    it("[T-1518] 切组丢弃迟到的旧组项目，重新按当前组加载候选", async () => {
      let finish!: (rows: unknown[]) => void;
      listProjects.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
        .mockResolvedValue([{ id: "b", title: "新组项目" }]);
      const user = userEvent.setup();
      render(<AICopilotContent viewModel={VM} />);
      const textarea = screen.getByLabelText("我能帮你做什么");
      await user.type(textarea, "@");
      await switchGroup();
      await user.clear(textarea);
      await user.type(textarea, "@");
      await act(async () => { finish([{ id: "a", title: "旧组项目" }]); });
      expect(listProjects).toHaveBeenCalledTimes(2);
      expect(screen.queryByText("旧组项目")).toBeNull();
      expect(screen.getByText("新组项目")).not.toBeNull();
    });

    it("[T-1518] 同一批事件中切走再切回，也不能接收切走前的项目和任务响应", async () => {
      let finishProjects!: (rows: unknown[]) => void;
      let finishTasks!: (rows: unknown[]) => void;
      listProjects.mockImplementationOnce(() => new Promise(resolve => { finishProjects = resolve; }))
        .mockResolvedValue([{ id: "current", title: "最新项目" }]);
      listTasks.mockImplementationOnce(() => new Promise(resolve => { finishTasks = resolve; }))
        .mockResolvedValue([]);
      const user = userEvent.setup();
      render(<AICopilotContent viewModel={VM} />);
      const textarea = screen.getByLabelText("我能帮你做什么");
      await user.type(textarea, "@");
      await act(async () => {
        for (const group of ["second-group", "fixture-valid-empty-group"]) {
          window.localStorage.setItem("creatoros:current-group", group);
          window.dispatchEvent(new Event("creatoros:accounts-changed"));
        }
      });
      await user.clear(textarea);
      await user.type(textarea, "@");
      await act(async () => {
        finishProjects([{ id: "stale", title: "切走前的旧项目" }]);
        finishTasks([{ id: "t", taskType: "script.draft", status: "running", executionTaskId: "e", runtimeStatus: "paused" }]);
      });
      expect(screen.queryByText("切走前的旧项目")).toBeNull();
      expect(screen.getByText("最新项目")).not.toBeNull();
      expect(document.querySelector('[data-slot="task-notification"]')).toBeNull();
      expect(listTasks).toHaveBeenCalledTimes(2);
    });

    it("[T-1518] 切组后移除选中的旧项目引用，不带入新组的发送上下文", async () => {
      listProjects.mockResolvedValue([{ id: "old", title: "旧组项目" }]);
      const user = userEvent.setup();
      render(<AICopilotContent viewModel={VM} />);
      await user.type(screen.getByLabelText("我能帮你做什么"), "@");
      await user.click(await screen.findByText("旧组项目"));
      const chip = () => document.querySelector('[data-slot="context-chip"][data-project-id="old"]');
      expect(chip()).not.toBeNull();
      await switchGroup();
      expect(chip()).toBeNull();
      const body = await (initialChatTransport!.body as () => { chatContext: Record<string, unknown> })();
      expect(body.chatContext.projectId).toBeUndefined();
      expect(body.chatContext.selection).toBeUndefined();
    });

    it("输入 @ → 懒加载真项目列表(client.listProjects)并弹出补全下拉", async () => {
      const user = userEvent.setup();
      listProjects.mockResolvedValue([
        { id: "proj-1", title: "上下文工程" },
        { id: "proj-2", title: "RAG 检索优化" },
      ]);
      render(<AICopilotContent viewModel={VM} />);
      const textarea = screen.getByLabelText("我能帮你做什么") as HTMLTextAreaElement;

      await user.type(textarea, "帮我基于 @");
      // 懒加载真项目列表。
      await waitFor(() => {
        expect(listProjects).toHaveBeenCalled();
      });
      // 下拉出现 + 列出真项目。
      const menu = await screen.findByRole("listbox", { name: "引用项目" });
      expect(menu).not.toBeNull();
      expect(screen.getByText("上下文工程")).not.toBeNull();
      expect(screen.getByText("RAG 检索优化")).not.toBeNull();
      // [T-474] 下拉必须浮在 Copilot 输入卡之上。通用 Card 默认 overflow-hidden，
      // 若 composer 不显式放开溢出，bottom-full 的候选即使 z-index 再高也会被裁掉。
      const composer = document.querySelector('[data-slot="prompt-composer"]');
      expect(composer?.className).toContain("overflow-visible");
      expect(menu.className).toContain("z-50");
    });

    it("@ 后接查询串 → 按标题过滤候选", async () => {
      const user = userEvent.setup();
      listProjects.mockResolvedValue([
        { id: "proj-1", title: "上下文工程" },
        { id: "proj-2", title: "RAG 检索优化" },
      ]);
      render(<AICopilotContent viewModel={VM} />);
      const textarea = screen.getByLabelText("我能帮你做什么") as HTMLTextAreaElement;

      await user.type(textarea, "@RAG");
      await waitFor(() => expect(listProjects).toHaveBeenCalled());
      // 只剩匹配「RAG」的项目。
      await waitFor(() => {
        expect(screen.getByText("RAG 检索优化")).not.toBeNull();
      });
      expect(screen.queryByText("上下文工程")).toBeNull();
    });

    it("选中某项目 → @query 不进消息正文 + 显式项目引用标签保留完整 ID/标题", async () => {
      const user = userEvent.setup();
      listProjects.mockResolvedValue([{ id: "proj-1", title: "上下文工程" }]);
      render(<AICopilotContent viewModel={VM} />);
      const textarea = screen.getByLabelText("我能帮你做什么") as HTMLTextAreaElement;

      await user.type(textarea, "@上下");
      await waitFor(() => expect(listProjects).toHaveBeenCalled());
      const option = await screen.findByRole("option", { name: /上下文工程/ });
      await user.click(option);

      // @ 只负责选择上下文，完整标题不再塞进 textarea / 用户消息。
      await waitFor(() => {
        expect(textarea.value).not.toContain("@上下");
        expect(textarea.value).not.toContain("上下文工程");
      });
      // 显式的项目引用 chip 出现(带 projectId),= 本次对话已注入该项目的可见凭证。
      const chip = document.querySelector(
        '[data-slot="context-chip"][data-kind="project"][data-project-id="proj-1"]',
      );
      expect(chip).not.toBeNull();
      expect(chip!.textContent).toContain("项目·上下文工程");
      expect(chip!.getAttribute("title")).toBe("项目 · 上下文工程");
    });

    it("[T-055b gate-F2] URL 选中态 → 头部常驻 @项目 chip;点 × 摘除后不再注入", async () => {
      const user = userEvent.setup();
      // 模拟一键岛带项目选中态打开(kind=project)。
      mockSearch =
        "copilot=open&surface=review&selKind=project&selId=proj-9&selTitle=" +
        encodeURIComponent("22个没法看的复盘");
      render(<AICopilotContent viewModel={VM} />);
      const chip = document.querySelector(
        '[data-slot="context-chip"][data-kind="project"][data-project-id="proj-9"]',
      );
      expect(chip).not.toBeNull();
      expect(chip!.textContent).toContain("22个没法看的复盘");

      await user.click(screen.getByLabelText("移除项目上下文"));
      expect(
        document.querySelector('[data-slot="context-chip"][data-kind="project"]'),
      ).toBeNull();
      // 摘除后显式回落「未关联项目」空态(gate-F2:缺失不静默)。
      expect(
        document.querySelector('[data-slot="context-chip-empty"]'),
      ).not.toBeNull();
    });

    it("[T-055b gate-F2] 无任何上下文 → 显式「未关联项目」空 chip,不静默", () => {
      render(<AICopilotContent viewModel={VM} />);
      const empty = document.querySelector('[data-slot="context-chip-empty"]');
      expect(empty).not.toBeNull();
      expect(empty!.textContent).toContain("未关联项目");
    });

    it("移除项目引用 chip → chip 消失(撤销注入)", async () => {
      const user = userEvent.setup();
      listProjects.mockResolvedValue([{ id: "proj-1", title: "上下文工程" }]);
      render(<AICopilotContent viewModel={VM} />);
      const textarea = screen.getByLabelText("我能帮你做什么") as HTMLTextAreaElement;

      await user.type(textarea, "@");
      await waitFor(() => expect(listProjects).toHaveBeenCalled());
      const option = await screen.findByRole("option", { name: /上下文工程/ });
      await user.click(option);
      expect(
        document.querySelector('[data-slot="context-chip"][data-kind="project"]'),
      ).not.toBeNull();

      await user.click(screen.getByLabelText("移除项目上下文"));
      expect(
        document.querySelector('[data-slot="context-chip"][data-kind="project"]'),
      ).toBeNull();
    });

    it("库里没有项目 → 下拉显示诚实空态(引导先建项目,不摆假行)", async () => {
      const user = userEvent.setup();
      listProjects.mockResolvedValue([]);
      render(<AICopilotContent viewModel={VM} />);
      const textarea = screen.getByLabelText("我能帮你做什么") as HTMLTextAreaElement;

      await user.type(textarea, "@");
      await waitFor(() => expect(listProjects).toHaveBeenCalled());
      await waitFor(() => {
        expect(
          document.querySelector('[data-slot="project-mention-empty"]'),
        ).not.toBeNull();
      });
      // 没有任何候选行。
      expect(
        document.querySelector('[data-slot="project-mention-option"]'),
      ).toBeNull();
    });
  });

  // [T-239g] 长任务完成 → 对话内通知卡(SPEC §2-S7)。轮询 ai.tasks.list 检出「新到终态」的
  // 任务 → 推轻通知。本用例用「流式结束刷新」这条确定性通路驱动第二次 fetch(轮询同 refresh
  // 路径,pure diff 逻辑另在 task-notifications.test.ts 全量覆盖)。
  describe("[T-239g] 长任务完成对话内通知卡", () => {
    const wireTask = (over: Record<string, unknown>) => ({
      id: "t1",
      projectId: null,
      taskType: "script.draft",
      status: "running",
      requestedAt: "2026-07-11T00:00:00.000Z",
      errorMessage: null,
      ...over,
    });

    // ready → streaming → ready 触发组件的「流式结束刷新 feed」,拿到本次 listTasks 的新结果。
    async function driveStreamingEnd(rerender: (ui: React.ReactElement) => void) {
      mockStatus = "streaming";
      rerender(<AICopilotContent viewModel={VM} />);
      mockStatus = "ready";
      rerender(<AICopilotContent viewModel={VM} />);
    }

    describe("[T-1518] 后台任务刷新", () => {
      beforeEach(() => {
        vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
      });
      afterEach(() => { vi.useRealTimers(); });

      const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(8_000); });

      it.each(["继续原任务", "取消任务"])("[T-1525] 列表外已核实的暂停任务在刷新失败后仍能手动%s", async action => {
        const paused = { ...pendingChat(), runtimeStatus: "waiting_user", errorCode: CHAT_MODEL_RETRY_PAUSED };
        const page = Array.from({ length: 24 }, (_, i) => wireTask({ id: "running-" + i }));
        listTasks.mockResolvedValueOnce(page).mockRejectedValue(new Error("读取中断"));
        getTask.mockResolvedValue(paused);
        const view = render(<AICopilotContent viewModel={VM} />);
        await act(async () => {});
        mockMessages = setMessages.mock.calls.at(-1)![0];
        view.rerender(<AICopilotContent viewModel={VM} />);
        await act(async () => {});
        expect(screen.getByRole("button", { name: action })).toBeEnabled();
        await tick();
        expect(listTasks).toHaveBeenCalledTimes(2);
        expect(getTask).toHaveBeenCalledOnce();
        expect(commandExecutionTasks).not.toHaveBeenCalled();
        expect(observeHistory).not.toHaveBeenCalled();
        expect(regenerate).not.toHaveBeenCalled();
        expect(view.container.textContent).toContain(CHAT_MODEL_RETRY_PAUSED_MESSAGE);
        const button = screen.getByRole("button", { name: action });
        expect(button).toBeEnabled();
        await act(async () => { fireEvent.click(button); });
        expect(commandExecutionTasks).toHaveBeenCalledOnce();
        expect(commandExecutionTasks).toHaveBeenCalledWith(expect.objectContaining({ body: {
          taskIds: ["saved-execution"], command: action === "继续原任务" ? "resume" : "cancel",
          idempotencyKey: action === "继续原任务" ? "pi-resume:v1:3:saved-execution" : expect.any(String),
        } }));
        expect(observeHistory).toHaveBeenCalledOnce();
        expect(observeHistory).toHaveBeenCalledWith({
          executionTaskId: "saved-execution", sourceMessageId: "original", conversationId: "conversation-one",
        });
        expect(sendMessage).not.toHaveBeenCalled();
      });

      it("[T-1525] 已知活跃任务在暂时断联后仍接收完成通知，终态停止读取", async () => {
        listTasks.mockResolvedValueOnce([wireTask({})]).mockRejectedValueOnce(new Error("暂时断联"))
          .mockResolvedValue([wireTask({ status: "succeeded" })]);
        render(<AICopilotContent viewModel={VM} />);
        await act(async () => {});
        await tick();
        expect(document.querySelector('[data-task-id="t1"]')).toBeNull();
        await tick();
        await tick();
        expect(listTasks).toHaveBeenCalledTimes(3);
        expect(document.querySelectorAll('[data-task-id="t1"]')).toHaveLength(1);
        expect(commandExecutionTasks).not.toHaveBeenCalled();
        expect(sendMessage).not.toHaveBeenCalled();
      });

      it("前六项均已结束时，仍跟踪第七项直到通知一次，然后停止刷新", async () => {
        const done = Array.from({ length: 6 }, (_, i) => wireTask({ id: "done-" + i, status: "succeeded" }));
        listTasks.mockResolvedValueOnce([...done, wireTask({ id: "seven" })])
          .mockResolvedValue([...done, wireTask({ id: "seven", status: "succeeded" })]);
        render(<AICopilotContent viewModel={VM} />);
        await act(async () => {});
        await tick();
        await tick();
        expect(listTasks).toHaveBeenCalledTimes(2);
        expect(document.querySelectorAll('[data-task-id="seven"]')).toHaveLength(1);
      });

      it("首屏慢读期间连续结束两轮对话，只补读一次并通知新完成的任务", async () => {
        let finish!: (rows: unknown[]) => void;
        listTasks.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
          .mockResolvedValue([wireTask({ status: "succeeded" })]);
        const { rerender } = render(<AICopilotContent viewModel={VM} />);
        await driveStreamingEnd(rerender);
        await driveStreamingEnd(rerender);
        expect(listTasks).toHaveBeenCalledTimes(1);
        await act(async () => { finish([]); });
        expect(listTasks).toHaveBeenCalledTimes(2);
        expect(document.querySelector('[data-task-id="t1"]')).not.toBeNull();
      });

      it("慢轮询期间继续原任务，等待补读完成再解除忙碌，与同一时刻结束的对话共用一次刷新", async () => {
        let finishPoll!: (rows: unknown[]) => void;
        let finishRefresh!: (rows: unknown[]) => void;
        const paused = wireTask({ executionTaskId: "exec-wait", runtimeStatus: "paused" });
        listTasks.mockResolvedValueOnce([paused])
          .mockImplementationOnce(() => new Promise(resolve => { finishPoll = resolve; }))
          .mockImplementationOnce(() => new Promise(resolve => { finishRefresh = resolve; }));
        commandExecutionTasks.mockResolvedValue({});
        const { rerender } = render(<AICopilotContent viewModel={VM} />);
        await act(async () => {});
        await tick();
        const button = screen.getByRole("button", { name: "继续原任务" }) as HTMLButtonElement;
        await act(async () => { fireEvent.click(button); });
        await driveStreamingEnd(rerender);
        expect(commandExecutionTasks).toHaveBeenCalledTimes(1);
        expect(button.disabled).toBe(true);
        expect(listTasks).toHaveBeenCalledTimes(2);
        await act(async () => { finishPoll([paused]); });
        expect(listTasks).toHaveBeenCalledTimes(3);
        expect(button.disabled).toBe(true);
        await act(async () => { finishRefresh([{ ...paused, status: "succeeded", runtimeStatus: "succeeded" }]); });
        expect(screen.queryByRole("button", { name: "继续原任务" })).toBeNull();
        expect(document.querySelector('[data-task-id="t1"]')?.getAttribute("data-status")).toBe("succeeded");
        await tick();
        expect(listTasks).toHaveBeenCalledTimes(3);
      });

      it("切组立即读取新组，不接纳旧组迟到的进度或旧组待补的刷新", async () => {
        let finish!: (rows: unknown[]) => void;
        listTasks.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
          .mockResolvedValue([wireTask({ status: "succeeded" })]);
        const { rerender } = render(<AICopilotContent viewModel={VM} />);
        await driveStreamingEnd(rerender);
        await switchGroup();
        expect(listTasks).toHaveBeenCalledTimes(2);
        await act(async () => { finish([wireTask({})]); });
        await tick();
        expect(listTasks).toHaveBeenCalledTimes(2);
        expect(document.querySelector('[data-slot="task-notification"]')).toBeNull();
      });

      it("当前组已经显示的通知在切组时立即消失，新组首次读取独立播种", async () => {
        let finish!: (rows: unknown[]) => void;
        listTasks.mockResolvedValueOnce([wireTask({ executionTaskId: "t1-exec", runtimeStatus: "paused" })])
          .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
        render(<AICopilotContent viewModel={VM} />);
        await act(async () => {});
        expect(screen.queryByRole("button", { name: "继续原任务" })).not.toBeNull();
        await switchGroup();
        expect(document.querySelector('[data-slot="task-notification"]')).toBeNull();
        await act(async () => { finish([wireTask({ status: "succeeded" })]); });
        await tick();
        expect(listTasks).toHaveBeenCalledTimes(2);
        expect(document.querySelector('[data-slot="task-notification"]')).toBeNull();
      });

      it("卸载后回来的慢请求不能触发排队刷新或新的轮询", async () => {
        let finish!: (rows: unknown[]) => void;
        listTasks.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
        const { rerender, unmount } = render(<AICopilotContent viewModel={VM} />);
        await driveStreamingEnd(rerender);
        unmount();
        await act(async () => { finish([wireTask({})]); });
        await tick();
        expect(listTasks).toHaveBeenCalledTimes(1);
      });

      it("长对话收到十次相同进度，不重复提交渲染", async () => {
        mockMessages = Array.from({ length: 100 }, (_, i) => ({
          id: "m" + i, role: i % 2 ? "assistant" : "user",
          parts: [{ type: "text", text: "一个普通的输入和答复用于工作测试，不应每一轮重新渲染。" }],
        }));
        listTasks.mockImplementation(async () => [
          wireTask({}),
          wireTask({ id: "paused", executionTaskId: "ep", runtimeStatus: "paused" }),
          wireTask({ id: "chat", taskType: "copilot.assist", executionTaskId: "et", runtimeStatus: "running",
            inputData: { kind: "chat.run", conversationId: "another", sourceMessageId: "old" } }),
        ]);
        const commits: number[] = [];
        render(
          <React.Profiler id="copilot" onRender={(_, __, duration) => { commits.push(duration); }}>
            <AICopilotContent viewModel={VM} />
          </React.Profiler>,
        );
        await act(async () => {});
        const initialCommits = commits.length;
        await tick();
        const afterFirstPoll = commits.length;
        commits.length = 0;
        for (let i = 0; i < 10; i++) await tick();
        expect(listTasks).toHaveBeenCalledTimes(12);
        console.info(JSON.stringify({ case: "unchanged-feed", commits: commits.length, renderMs: commits.reduce((sum, ms) => sum + ms, 0) }));
        expect(afterFirstPoll).toBe(initialCommits);
        expect(commits).toHaveLength(0);
      });
    });

    it("[T-976] 聊天未知结果不变成后台核对通知，其他创作任务仍可通知", async () => {
      listTasks.mockResolvedValue([
        wireTask({ id: "chat-turn", taskType: "copilot.assist", inputData: { kind: "chat.run" }, executionTaskId: "chat-exec", runtimeStatus: "unknown_result" }),
        wireTask({ id: "draft", status: "running" }),
      ]);
      const { rerender } = render(<AICopilotContent viewModel={VM} />);
      await waitFor(() => expect(listTasks).toHaveBeenCalled());
      await new Promise((r) => setTimeout(r, 0));
      expect(document.querySelector('[data-task-id="chat-turn"]')).toBeNull();
      expect(screen.queryByText("刷新状态")).not.toBeInTheDocument();

      listTasks.mockResolvedValue([
        wireTask({ id: "chat-turn", taskType: "copilot.assist", inputData: { kind: "chat.run" }, executionTaskId: "chat-exec", status: "failed" }),
        wireTask({ id: "draft", status: "succeeded" }),
      ]);
      await driveStreamingEnd(rerender);
      await waitFor(() => expect(document.querySelector('[data-slot="task-notification"][data-task-id="draft"]')).not.toBeNull());
      expect(document.querySelector('[data-task-id="chat-turn"]')).toBeNull();
    });

    it("首帧已是终态的历史任务不推通知(只播种)", async () => {
      listTasks.mockResolvedValue([wireTask({ status: "succeeded" })]);
      render(<AICopilotContent viewModel={VM} />);
      // [T-354] 次区任务 feed 已下架,等待锚改为「首轮 listTasks 已发 + flush」——播种逻辑
      // 本体保留(喂通知卡),首帧终态只播种、不该推任何通知卡。
      await waitFor(() =>
        expect(listTasks).toHaveBeenCalled(),
      );
      await new Promise((r) => setTimeout(r, 0));
      expect(
        document.querySelector('[data-slot="task-notification"]'),
      ).toBeNull();
    });

    it("在途任务跑完 → 推 succeeded 通知卡,点 × 可关闭", async () => {
      const user = userEvent.setup();
      // 首帧:running(播种快照,不通知)。[T-354] 次区 feed 已下架,等待锚改为
      // 「首轮 listTasks 已发 + flush」(播种逻辑本体保留,喂通知卡)。
      listTasks.mockResolvedValue([wireTask({ status: "running" })]);
      const { rerender } = render(<AICopilotContent viewModel={VM} />);
      await waitFor(() => expect(listTasks).toHaveBeenCalled());
      await new Promise((r) => setTimeout(r, 0));
      expect(
        document.querySelector('[data-slot="task-notification"]'),
      ).toBeNull();

      // 任务转 succeeded + 触发一轮流式结束刷新 → 检出迁移 → 推通知。
      listTasks.mockResolvedValue([wireTask({ status: "succeeded" })]);
      await driveStreamingEnd(rerender);

      const card = await waitFor(() => {
        const el = document.querySelector(
          '[data-slot="task-notification"][data-task-id="t1"]',
        );
        expect(el).not.toBeNull();
        return el as HTMLElement;
      });
      expect(card.getAttribute("data-status")).toBe("succeeded");
      expect(card.textContent).toContain("脚本初稿");
      expect(card.textContent).toContain("已完成");

      // 关闭 → 通知移除。
      await user.click(
        card.querySelector(
          '[data-slot="task-notification-dismiss"]',
        ) as HTMLButtonElement,
      );
      await waitFor(() =>
        expect(
          document.querySelector('[data-slot="task-notification"][data-task-id="t1"]'),
        ).toBeNull(),
      );
    });

    it("失败任务 → 通知诚实带原因", async () => {
      listTasks.mockResolvedValue([wireTask({ status: "running" })]);
      const { rerender } = render(<AICopilotContent viewModel={VM} />);
      // [T-354] 次区 feed 已下架,等待锚改为「首轮 listTasks 已发 + flush」(播种)。
      await waitFor(() => expect(listTasks).toHaveBeenCalled());
      await new Promise((r) => setTimeout(r, 0));

      listTasks.mockResolvedValue([
        wireTask({ status: "failed", errorMessage: "渲染器超时,请重试" }),
      ]);
      await driveStreamingEnd(rerender);

      const detail = await waitFor(() => {
        const el = document.querySelector(
          '[data-slot="task-notification"][data-task-id="t1"] [data-slot="task-notification-detail"]',
        );
        expect(el).not.toBeNull();
        return el as HTMLElement;
      });
      expect(detail.textContent).toContain("渲染器超时");
    });
  });
});

it.each(["output-error","output-denied","approval-responded"])("失败或拒绝工具 %s 显示终态，历史回放不永久转圈",state=>{
  mockMessages=[{id:"terminal-tool",role:"assistant",parts:[{type:"tool-web_read",toolCallId:"read-terminal",state,...(state==="output-error"?{rawInput:'{"query":',errorText:"工具参数无效"}:{input:{query:"测试"},approval:{id:"receipt:tool",approved:false}})}]}];
  const {container}=render(<AICopilotContent viewModel={VM} />);
  expect(container.querySelector('[data-slot="copilot-tool-running"]')).toBeNull();
  expect(screen.getByText(state==="output-error"?/工具参数无效/:/已拒绝/)).toBeInTheDocument();
  expect(sendMessage).not.toHaveBeenCalled();
});

it("慢任务读取超过轮询间隔时不叠加请求，返回结果仍能停止轮询",async()=>{
 vi.useFakeTimers();
 let resolveRead!:(rows:unknown[])=>void;
 const row={id:"slow-task",projectId:null,taskType:"script.draft",status:"running",requestedAt:"2026-09-14T00:00:00Z"};
 listTasks.mockResolvedValueOnce([row]).mockImplementationOnce(()=>new Promise(r=>{resolveRead=r;}));
 const view=render(<AICopilotContent viewModel={VM}/>);
 try{
  await act(async()=>{});
  await act(async()=>{await vi.advanceTimersByTimeAsync(8000);});
  await act(async()=>{await vi.advanceTimersByTimeAsync(24000);});
  expect(listTasks).toHaveBeenCalledTimes(2);
  await act(async()=>{resolveRead([{...row,status:"succeeded"}]);});
  await act(async()=>{await vi.advanceTimersByTimeAsync(24000);});
  expect(listTasks).toHaveBeenCalledTimes(2);
 }finally{view.unmount();vi.useRealTimers();}
});

describe("T-1500 定位对话里的可选资料", () => {
  function failure(name: string, id: string, code = "transient") {
    const paid = name === "everyinfra.query";
    const summary = paid ? "请先在设置中填写万有引擎密钥。" : "网页操作失败，可调整查询或换来源后重试";
    return {
      type: "tool-" + name.replace(".", "_"), toolCallId: id, state:"output-available", input: {},
      output: {
        kind: name,
        ...(paid ? {status:"error",code:"EVERYINFRA_NOT_CONFIGURED"} : {grounding:"unavailable",items:[],error:summary}),
        __creatorosOutcome:{schemaVersion:1,callId:id,status:"error",summary,sideEffect:"none",
          error:{code:paid?"no_evidence":code,retryable:!paid,recovery:paid?summary:"修改查询或使用其他公开来源"}},
      },
    };
  }
  it("无万有配置时仍能发送，用户能在输入前看懂自述定位和可选查询的区别", async () => {
    mockSearch="copilot=open&surface=positioning";
    render(<AICopilotContent viewModel={VM}/>);
    await waitFor(()=>expect(getEveryInfra).toHaveBeenCalledOnce());
    const info=document.querySelector('[data-slot="positioning-lookup"]')!;
    expect(info).toHaveTextContent("万有引擎");
    expect(info).toHaveTextContent("可选");
    expect(info).toHaveTextContent("未配置");
    expect(info.querySelector("a")).toHaveAttribute("href","/settings?highlight=everyinfra");
    fireEvent.change(screen.getByLabelText("定位对话内容"),{target:{value:"只用我的经历给出方向"}});
    const send=screen.getByLabelText("提交提示给 Copilot");
    expect(send).toBeEnabled();
    fireEvent.click(send);
    await waitFor(()=>expect(sendMessage).toHaveBeenCalledOnce());
  });
  it("可选配置读取失败也能输入，不能把读取错误当成未配置",async()=>{
    mockSearch="copilot=open&surface=positioning";
    getEveryInfra.mockRejectedValueOnce(Error("private_config_details"));
    render(<AICopilotContent viewModel={VM}/>);
    await waitFor(()=>expect(getEveryInfra).toHaveBeenCalledOnce());
    const info=document.querySelector('[data-slot="positioning-lookup"]')!;
    expect(info).toHaveTextContent("可选");
    expect(info).not.toHaveTextContent(/未配置|private_config_details/);
    fireEvent.change(screen.getByLabelText("定位对话内容"),{target:{value:"设计师"}});
    expect(screen.getByLabelText("提交提示给 Copilot")).toBeEnabled();
  });
  it("历史照片中的 3 次平台查询和 4 次网页失败收成一处，保留正文和提案", async () => {
    mockSearch="copilot=open&surface=positioning";
    getEveryInfra.mockResolvedValueOnce({configured:true});
    mockMessages=[{id:"answer",role:"assistant",parts:[
      {type:"text",text:"我先按你的经历整理方向。"},
      ...[1,2,3].map(i=>failure("everyinfra.query","p"+i)),
      ...[1,2,3,4].map(i=>failure("material.gather","w"+i)),
      {type:"tool-positioning_generate",toolCallId:"card",state:"output-available",input:{},
        output:{kind:"positioning.suggestion",suggestion:{oneLiner:"给初学者讲历史",persona:"历史讲述者",field:"历史",audience:"初学者",differentiation:"用故事讲",capabilities:[],keywords:[]}}},
    ]}];
    render(<AICopilotContent viewModel={VM}/>);
    const list=screen.getByLabelText("助手活动记录");
    expect(list.querySelectorAll('[data-slot="copilot-tool-outcome-notice"]')).toHaveLength(0);
    expect(list.querySelectorAll('[data-slot="positioning-lookup-details"]')).toHaveLength(1);
    expect(list).not.toHaveTextContent(/everyinfra[._]query|请先在设置中填写万有引擎密钥/);
    expect(screen.getByText("给初学者讲历史")).toBeVisible();
    expect(list).toHaveTextContent("我先按你的经历整理方向");
    const details=list.querySelector('[data-slot="positioning-lookup-details"]')!;
    fireEvent.click(details.querySelector("summary")!);
    expect(details).toHaveTextContent("万有引擎");
    expect(details).toHaveTextContent("网页");
    expect((details.textContent?.match(/网页操作失败/g)??[]).length).toBeLessThanOrEqual(1);
    await waitFor(()=>expect(document.querySelector('[data-slot="positioning-lookup"]')).toHaveTextContent("已配置"));
  });
  it("本机浏览器无运行环境时同一回复提示一次并保留修复方法，下一条回复独立呈现", async () => {
    mockSearch="copilot=open&surface=positioning";
    function missingBrowser(id: string) {
      const part = failure("material.gather", id, "permission");
      Object.assign(part.output, { recoveryState:"browser_runtime_unavailable", error:"浏览器运行环境不可用" });
      Object.assign(part.output.__creatorosOutcome, {status:"blocked", summary:"浏览器运行环境不可用"});
      return part;
    }
    mockMessages=[
      {id:"first", role:"assistant", parts:[missingBrowser("b1"), missingBrowser("b2")]},
      {id:"later", role:"assistant", parts:[failure("material.gather", "w")]},
    ];
    render(<AICopilotContent viewModel={VM}/>);
    const details=document.querySelectorAll('[data-slot="positioning-lookup-details"]');
    expect(details).toHaveLength(2);
    expect(details[0]?.querySelector("summary")).toHaveTextContent("浏览器");
    expect(details[0]).toHaveTextContent("修复");
    expect(details[1]).not.toHaveTextContent("修复");
    await waitFor(()=>expect(getEveryInfra).toHaveBeenCalledOnce());
  });
  it("异步回执的登录、结果待核对和普通对话仍保留处理入口", async()=>{
    mockSearch="copilot=open&surface=positioning";
    const login=failure("material.gather","login","needs_login");
    login.output.__creatorosOutcome.status="blocked";
    const pending=failure("everyinfra.query","wait");
    pending.output.__creatorosOutcome.sideEffect="unknown";
    mockMessages=[{id:"keep",role:"assistant",parts:[login,pending]}];
    const view=render(<AICopilotContent viewModel={VM}/>);
    expect(document.querySelectorAll('[data-slot="copilot-tool-outcome-notice"]')).toHaveLength(2);
    expect(screen.getByLabelText("助手活动记录")).not.toHaveTextContent("everyinfra.query");
    view.unmount();
    getEveryInfra.mockClear();
    mockSearch="copilot=open";
    mockMessages=[{id:"regular",role:"assistant",parts:[failure("material.gather","r")]}];
    render(<AICopilotContent viewModel={VM}/>);
    expect(document.querySelectorAll('[data-slot="copilot-tool-outcome-notice"]')).toHaveLength(1);
    expect(getEveryInfra).not.toHaveBeenCalled();
  });
});
