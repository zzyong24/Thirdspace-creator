import { expect, it, vi } from "vitest";
import { createResearchWorkerTools } from "./research-worker-tools";
import { runChatResearchInWorker } from "./chat-research-worker";
import type { Browser, BrowserServer, BrowserContext } from "@playwright/test";
import { WebReaderLoginRequiredError } from "../runtime/browser/web-reader";
import { createServer } from "node:http";
const outcome={status:"ok",summary:"窗口",evidence:[{sourceUrl:"https://example.com",text:"正文"}],data:{text:"正文"},error:null,continuation:null,sideEffect:"none"};
function fixture(){
  const controller=new AbortController();
  const ctx={close:vi.fn(async()=>{}),route:vi.fn(async()=>{}),routeWebSocket:vi.fn(async()=>{}),storageState:vi.fn(async()=>({cookies:[],origins:[]})),newPage:vi.fn()};
  const browser={isConnected:vi.fn(()=>true),newContext:vi.fn(async()=>ctx as unknown as BrowserContext),close:vi.fn(async()=>{})};
  const server={process:()=>({pid:12345}),wsEndpoint:()=>"ws://local-fixture",close:vi.fn(async()=>{})};
  const call=vi.fn(async(port:string)=>port==="readBrowserSession"?{domain:"example.com",stateJson:JSON.stringify({cookies:[],origins:[]}),revision:"version-private"}:port==="saveBrowserSession"?{saved:false,revision:"new-version"}:outcome);
  const read=vi.fn(async(_url:unknown,_opts:unknown,deps:unknown)=>{
    const opened=await (deps as {openContext:()=>Promise<{close():Promise<void>}>}).openContext();await opened.close();
    return {text:"正文",title:"标题",finalUrl:"https://example.com",extractor:"readability" as const,extractPath:"readability" as const,turnCount:null};
  });
  const launchServer=vi.fn(async()=>server as unknown as BrowserServer);
  const tools=createResearchWorkerTools({call,signal:controller.signal,launchServer,connect:async()=>browser as unknown as Browser,guardUrl:async()=>{},read});
  return {tools,call,read,ctx,browser,server,launchServer,controller};
}
it("已取消的研究工具不启动浏览器或调用宿主",async()=>{
  const call=vi.fn(),launchServer=vi.fn();const signal=AbortSignal.abort();
  const tools=createResearchWorkerTools({call,signal,launchServer});
  await expect(tools.execute("web.search",{query:"研究"},{callId:"call",signal})).rejects.toThrow();
  await tools.close();expect(call).not.toHaveBeenCalled();expect(launchServer).not.toHaveBeenCalled();
});
it("首读在Worker执行，CAS冲突仍返回正文，session与revision不进入工具结果",async()=>{
  const f=fixture();try{
    expect(await f.tools.execute("web.read",{url:"https://example.com"},{callId:"read",signal:f.controller.signal})).toEqual(outcome);
    expect(f.read).toHaveBeenCalledTimes(1);expect(f.ctx.route).toHaveBeenCalled();expect(f.ctx.routeWebSocket).toHaveBeenCalled();
    expect(f.call.mock.calls.map(row=>row[0])).toEqual(["readBrowserSession","saveBrowserSession","settleResearchRead"]);
    expect(f.tools.browserProcessIds()).toEqual([12345]);
    expect(JSON.stringify(outcome)).not.toContain("version-private");
  }finally{await f.tools.close();}
  expect(f.ctx.close).toHaveBeenCalled();expect(f.browser.close).toHaveBeenCalled();expect(f.server.close).toHaveBeenCalled();
});
it("快照续读只调用host证据窗口，不读取登录态也不启动浏览器",async()=>{
  const f=fixture();try{
    expect(await f.tools.execute("web.read",{url:"https://example.com",snapshotId:"snapshot"},{callId:"read",signal:f.controller.signal})).toEqual(outcome);
    expect(f.launchServer).not.toHaveBeenCalled();expect(f.read).not.toHaveBeenCalled();expect(f.call.mock.calls.map(row=>row[0])).toEqual(["executeEvidenceRead"]);
  }finally{await f.tools.close();}
});
it("首次浏览器启动失败后下一已授权工具调用可重新启动",async()=>{
  const f=fixture();f.launchServer.mockRejectedValueOnce(new Error("启动瞬态失败"));
  try{
    expect(await f.tools.execute("web.read",{url:"https://example.com"},{callId:"first",signal:f.controller.signal})).toMatchObject({status:"error",error:{code:"transient"}});
    expect(await f.tools.execute("web.read",{url:"https://example.com"},{callId:"second",signal:f.controller.signal})).toEqual(outcome);expect(f.launchServer).toHaveBeenCalledTimes(2);
  }finally{await f.tools.close();}
});
it("浏览器断线后只在下一已授权工具调用重新启动",async()=>{
  const f=fixture();try{
    await f.tools.execute("web.read",{url:"https://example.com"},{callId:"first",signal:f.controller.signal});
    f.browser.isConnected.mockReturnValueOnce(false);
    expect(await f.tools.execute("web.read",{url:"https://example.com"},{callId:"second",signal:f.controller.signal})).toEqual(outcome);
    expect(f.launchServer).toHaveBeenCalledTimes(2);expect(f.read).toHaveBeenCalledTimes(2);
  }finally{await f.tools.close();}
});
it("launch期间取消会关闭迟到server且不connect",async()=>{
  const controller=new AbortController();let resolve!:(server:BrowserServer)=>void;
  const launched=new Promise<BrowserServer>(done=>{resolve=done;});const connect=vi.fn();const close=vi.fn(async()=>{});
  const launchServer=vi.fn(()=>launched);
  const tools=createResearchWorkerTools({call:vi.fn(),signal:controller.signal,launchServer,connect});
  const run=tools.execute("web.search",{query:"查询"},{callId:"search",signal:controller.signal});const rejected=expect(run).rejects.toThrow();
  await vi.waitFor(()=>expect(launchServer).toHaveBeenCalledTimes(1));
  controller.abort();resolve({process:()=>({pid:2}),wsEndpoint:()=>"ws://fixture",close} as unknown as BrowserServer);
  await rejected;await tools.close();expect(close).toHaveBeenCalled();expect(connect).not.toHaveBeenCalled();
});
it("登录墙返回可持久blocked，同域不重复访问",async()=>{
  const f=fixture();f.read.mockRejectedValue(new WebReaderLoginRequiredError("example.com"));
  try{for(let i=0;i<2;i++)expect(await f.tools.execute("web.read",{url:"https://example.com"},{callId:`read-${i}`,signal:f.controller.signal})).toMatchObject({status:"blocked",error:{code:"needs_login",retryable:false}});expect(f.read).toHaveBeenCalledTimes(1);}finally{await f.tools.close();}
});
it("host读取结算回执丢失不可伪装网页瞬态失败",async()=>{
  const f=fixture();const original=f.call.getMockImplementation()!;
  f.call.mockImplementation(async(port:string)=>{if(port==="settleResearchRead")throw new Error("receipt lost");return original(port);});
  try{await expect(f.tools.execute("web.read",{url:"https://example.com"},{callId:"read",signal:f.controller.signal})).rejects.toMatchObject({outcome:"unknown_result"});}finally{await f.tools.close();}
});
it("newContext挂起时取消先关闭browser，不能等资源创建完成才释放连接",async()=>{
  const controller=new AbortController();let began!:()=>void;const started=new Promise<void>(done=>{began=done;});let rejectContext!:(error:Error)=>void;
  const browser={newContext:()=>{began();return new Promise((_resolve,reject)=>{rejectContext=reject;});},close:vi.fn(async()=>{rejectContext?.(new Error("closed"));})};
  const server={process:()=>({pid:321}),wsEndpoint:()=>"ws://fixture",close:vi.fn(async()=>{})};
  const tools=createResearchWorkerTools({call:vi.fn(),signal:controller.signal,launchServer:async()=>server as unknown as BrowserServer,connect:async()=>browser as unknown as Browser});
  const run=tools.execute("web.search",{query:"查询"},{callId:"search",signal:controller.signal});const failed=expect(run).rejects.toThrow();await started;
  controller.abort();await tools.close();await failed;expect(browser.close).toHaveBeenCalled();
});
it("真实临时Chromium首读本地fixture并关闭，不把session带入观察回执",async()=>{
  const page=createServer((_req,res)=>{res.writeHead(200,{"content-type":"text/html; charset=utf-8"});res.end(`<html><head><title>Worker真实阅读</title></head><body><article><h1>Worker真实阅读</h1><p>${"这是用于本地浏览器集成测试的正文。".repeat(80)}</p></article></body></html>`);});
  await new Promise<void>(done=>page.listen(0,"127.0.0.1",done));
  const url=`http://127.0.0.1:${(page.address() as {port:number}).port}`;const signal=new AbortController().signal;
  const observations:unknown[]=[];
  const tools=createResearchWorkerTools({signal,guardUrl:async(target)=>{if(new URL(target).origin!==url)throw new Error("fixture之外不允许访问");},call:async(port,input)=>{
    if(port==="readBrowserSession")return {domain:"127.0.0.1",stateJson:null,revision:null};
    if(port==="saveBrowserSession")return {saved:true,revision:"fixture-revision"};
    if(port==="settleResearchRead"){observations.push(input);return outcome;}
    throw new Error("unexpected port");
  }});
  try{
    expect(await tools.execute("web.read",{url},{callId:"real-read",signal})).toEqual(outcome);
    expect(observations).toHaveLength(1);expect(JSON.stringify(observations)).toContain("这是用于本地浏览器集成测试的正文");
    expect(JSON.stringify(observations)).not.toContain("stateJson");expect(tools.browserProcessIds().length).toBeGreaterThan(0);
  }finally{await tools.close();page.closeAllConnections();await new Promise<void>(done=>page.close(()=>done()));}
},30000);

it("原始读取保留完整抽取诊断，只读会话而不结算研究工具", async () => {
  const f=fixture();
  const read={text:"长对话全文",title:"分享对话",finalUrl:"https://example.com/final",extractor:"chatgpt-share" as const,extractPath:"ssr" as const,turnCount:73};
  f.read.mockResolvedValueOnce(read as never);
  try {
    expect(await f.tools.readDocument("https://example.com",{callId:"read",signal:f.controller.signal})).toEqual(read);
    expect(f.call.mock.calls.map(row=>row[0])).toEqual(["readBrowserSession"]);
  } finally {await f.tools.close();}
});

it("原始读取保留 HTTP 错误身份和状态供共享编排选择备用来源", async () => {
  const {WebCaptureError}=await import("../runtime/browser/web-capture");
  const f=fixture(),error=new WebCaptureError("页面返回 HTTP 403",{status:403});f.read.mockRejectedValueOnce(error);
  try {
    await expect(f.tools.readDocument("https://example.com",{callId:"read",signal:f.controller.signal})).rejects.toBe(error);
    expect(f.call.mock.calls.map(row=>row[0])).toEqual(["readBrowserSession"]);
  } finally {await f.tools.close();}
});

it("原始读取登录墙保留类型，同域后续读取不再次导航", async () => {
  const f=fixture();f.read.mockRejectedValue(new WebReaderLoginRequiredError("example.com"));
  try {
    for(let i=0;i<2;i++)await expect(f.tools.readDocument("https://example.com",{callId:`read-${i}`,signal:f.controller.signal})).rejects.toBeInstanceOf(WebReaderLoginRequiredError);
    expect(f.read).toHaveBeenCalledTimes(1);
  } finally {await f.tools.close();}
});

it("宿主明确阻止会话时保留 blocked，不能转换成 HTTP 失败", async () => {
  const {ResearchReadBlockedError}=await import("./research-worker-tools");
  const f=fixture(),blocked={...outcome,status:"blocked",error:{code:"permission",retryable:false,recovery:"等待"}};
  f.call.mockResolvedValueOnce({status:"blocked",outcome:blocked} as never);
  try {
    await expect(f.tools.readDocument("https://example.com",{callId:"read",signal:f.controller.signal})).rejects.toBeInstanceOf(ResearchReadBlockedError);
    expect(f.read).not.toHaveBeenCalled();expect(f.launchServer).not.toHaveBeenCalled();
  }finally{await f.tools.close();}
});

it("排队原始读取被取消后不创建新的 context，读取身份在排队时冻结", async () => {
  const f=fixture();let release!:()=>void;
  const held=new Promise<void>(resolve=>{release=resolve;});const original=f.read.getMockImplementation()!;
  f.read.mockImplementationOnce(async(...args)=>{await held;return original(...args);});
  const controller=new AbortController(),scope={callId:"queued",signal:controller.signal};
  try {
    const first=f.tools.readDocument("https://example.com",{callId:"first",signal:f.controller.signal});
    await vi.waitFor(()=>expect(f.read).toHaveBeenCalledTimes(1));
    const pending=f.tools.readDocument("https://example.com",scope);const rejected=expect(pending).rejects.toThrow();
    scope.callId="changed";scope.signal=f.controller.signal;controller.abort();release();
    await first;await rejected;expect(f.read).toHaveBeenCalledTimes(1);expect(f.browser.newContext).toHaveBeenCalledTimes(1);
  }finally{release();await f.tools.close();}
});

const baiduRow = (url: string, title = "资料") =>
  `<div class="result c-container" mu="${url}"><h3><a>${title}</a></h3></div>`;
const alternativeRow = '<div class="result"><a class="result__a" href="https://example.org/b">备用结果</a></div>';

function searchFixture() {
  const f = fixture();
  let url = "";
  const goto = vi.fn(async (target: string) => { url = target; return null; });
  const content = vi.fn(async () => url.includes("baidu.com") ? baiduRow("https://example.org/a") : alternativeRow);
  const screenshot = vi.fn(async () => new Uint8Array([1]));
  f.ctx.newPage.mockResolvedValue({ goto, content, screenshot, url: () => url });
  const scope = { callId: "search", signal: f.controller.signal };
  const search = () => f.tools.execute("web.search", {query: "测试"}, scope);
  return { ...f, goto, content, screenshot, scope, search };
}

it("[T-1506] 对话搜集素材仅丢弃坏链接，合法结果进入真实观察校验且不截图", async () => {
  const f = searchFixture();
  f.content.mockResolvedValueOnce(baiduRow("https://bad link.example/") + baiduRow("https://example.org/good"));
  const call = vi.fn(async (port: string, input: unknown) => {
    if (port === "prepareChatResearch") return {available: true, query: "测试", count: 10};
    expect(port).toBe("settleChatResearch");
    expect(input).toMatchObject({observation: {status: "ok", results: [{url: "https://example.org/good"}]}});
    return outcome;
  });
  try {
    await runChatResearchInWorker(f.scope.callId, f.scope.signal, call, f.tools);
    expect(call).toHaveBeenCalledTimes(2);
    expect(f.goto).toHaveBeenCalledTimes(1);
    expect(f.screenshot).not.toHaveBeenCalled();
    expect(f.ctx.close).toHaveBeenCalledTimes(1);
  } finally { await f.tools.close(); }
});

it("[T-1506] 原始搜索与对话检索均不等待无接收方的截图", async () => {
  const f = searchFixture();
  try {
    await expect(f.tools.searchBrowser({baseUrl: "https://www.baidu.com/s?wd={q}", query: "测试"}, f.scope))
      .resolves.toMatchObject([{url: "https://example.org/a"}]);
    await expect(f.search()).resolves.toMatchObject({status: "ok"});
    expect(f.screenshot).not.toHaveBeenCalled();
    expect(f.ctx.close).toHaveBeenCalledTimes(2);
  } finally { await f.tools.close(); }
});

it.each(["导航", "内容", "坏链接", "验证页"])("[T-1506] 首选来源%s异常后仅切换一次，保留备用来源有效结果", async (reason) => {
  const f = searchFixture();
  if (reason === "导航") f.goto.mockRejectedValueOnce(new Error("导航中断"));
  if (reason === "内容") f.content.mockRejectedValueOnce(new Error("页面已关闭"));
  if (reason === "坏链接") f.content.mockResolvedValueOnce(baiduRow("https://bad link.example/"));
  if (reason === "验证页") f.content.mockResolvedValueOnce("<p>请完成人机验证</p>");
  try {
    await expect(f.search()).resolves.toMatchObject({status: "ok", evidence: [{sourceUrl: "https://example.org/b"}]});
    expect(f.goto).toHaveBeenCalledTimes(2);
    expect(f.ctx.close).toHaveBeenCalledTimes(2);
    expect(f.screenshot).not.toHaveBeenCalled();
  } finally { await f.tools.close(); }
});

it("[T-1506] 两个来源都无法读取 DOM 时如实失败，不把失败缓存为空成功", async () => {
  const f = searchFixture();
  f.content.mockRejectedValue(new Error("页面已关闭"));
  try {
    await expect(f.search()).resolves.toMatchObject({status: "error", error: {code: "transient"}});
    expect(f.goto).toHaveBeenCalledTimes(2);
    expect(f.ctx.close).toHaveBeenCalledTimes(2);
    expect(f.screenshot).not.toHaveBeenCalled();
  } finally { await f.tools.close(); }
});

it("[T-1506] 查询词含 captcha 的导航超时仍可重试，下一次查询不受冷却影响", async () => {
  const f = searchFixture();
  const timeout = async (target: string): Promise<never> => {
    throw new Error(`page.goto: Timeout exceeded while navigating to "${target}"`);
  };
  f.goto.mockImplementationOnce(timeout).mockImplementationOnce(timeout);
  try {
    const first = await f.tools.execute("web.search", {query: "captcha"}, f.scope);
    const next = await f.search();
    expect(first).toMatchObject({status: "error", error: {code: "transient", retryable: true}});
    expect(next).toMatchObject({status: "ok", evidence: [{sourceUrl: "https://example.org/a"}]});
    expect(f.goto).toHaveBeenCalledTimes(3);
    expect(f.ctx.close).toHaveBeenCalledTimes(3);
  } finally { await f.tools.close(); }
});

it("[T-1506] 单引擎导航错误保留检索错误类型，不回传原始地址和查询词", async () => {
  const f = searchFixture();
  f.goto.mockImplementationOnce(async target => { throw new Error(`page.goto: net::ERR_FAILED at ${target}`); });
  try {
    await expect(f.tools.searchBrowser({baseUrl: "https://www.baidu.com/s?wd={q}", query: "private-query"}, f.scope))
      .rejects.toMatchObject({name: "SearchExecutionError", message: "browser 检索导航失败"});
    expect(f.ctx.close).toHaveBeenCalledTimes(1);
  } finally { await f.tools.close(); }
});

it("[T-1506] 两个搜索页都返回验证时如实结算，后续请求不重复打开验证页", async () => {
  const f = searchFixture();
  f.content.mockResolvedValueOnce("<main>人机验证</main>")
    .mockResolvedValueOnce('<form id="challenge-form"><div class="anomaly-modal__description">Confirm this search</div></form>');
  const call = vi.fn(async (port: string, input: unknown) => {
    if (port === "prepareChatResearch") return {available: true, query: "测试", count: 10};
    expect(port).toBe("settleChatResearch");
    expect(input).toMatchObject({observation:{status:"blocked",error:{code:"captcha",retryable:false}}});
    return outcome;
  });
  try {
    await runChatResearchInWorker(f.scope.callId, f.scope.signal, call, f.tools);
    expect(call).toHaveBeenCalledTimes(2);
    await expect(f.search()).resolves.toMatchObject({status:"blocked",error:{code:"captcha",retryable:false}});
    expect(f.goto).toHaveBeenCalledTimes(2);
    expect(f.ctx.close).toHaveBeenCalledTimes(2);
    expect(f.screenshot).not.toHaveBeenCalled();
  } finally { await f.tools.close(); }
});

it("[T-1506] 读取 DOM 挂起期间取消，不截图或改走备用来源", async () => {
  const f = searchFixture();
  let release!: () => void;
  const held = new Promise<string>((resolve) => { release = () => resolve(baiduRow("https://example.org/a")); });
  f.content.mockImplementationOnce(() => held);
  f.ctx.close.mockImplementation(async () => release());
  const cancelled = new AbortController();
  try {
    const pending = f.tools.execute("web.search", {query: "测试"}, {...f.scope, signal: cancelled.signal});
    const rejected = expect(pending).rejects.toMatchObject({name: "AbortError"});
    await vi.waitFor(() => expect(f.content).toHaveBeenCalledTimes(1));
    cancelled.abort();
    await rejected;
    expect(f.goto).toHaveBeenCalledTimes(1);
    expect(f.screenshot).not.toHaveBeenCalled();
    expect(f.ctx.close).toHaveBeenCalledTimes(1);
  } finally { release(); await f.tools.close(); }
});

it("原始搜索只访问指定引擎，保留结果且不触发宿主结算或会话", async () => {
  const f=fixture();const goto=vi.fn(async(_url:string)=>null);
  f.ctx.newPage.mockResolvedValue({goto,url:()=>"https://www.bing.com/search?q=test",content:async()=>'<li class="b_algo"><h2><a href="https://example.com/article">真实解析标题</a></h2><p>摘要</p></li>',screenshot:async()=>new Uint8Array()} as never);
  try {
    const results=await f.tools.searchBrowser({baseUrl:"https://www.bing.com/search?q={q}",query:"test",count:1},{callId:"search",signal:f.controller.signal});
    expect(results).toMatchObject([{url:"https://example.com/article",title:"真实解析标题",snippet:"摘要"}]);
    expect(goto).toHaveBeenCalledTimes(1);expect(goto.mock.calls[0]?.[0]).toBe("https://www.bing.com/search?q=test");
    expect(f.call).not.toHaveBeenCalled();expect(f.ctx.close).toHaveBeenCalledTimes(1);
  }finally{await f.tools.close();}
});

it("原始搜索空结果不私自切引擎，导航错误保留供上层选择备用来源",async()=>{
  const f=fixture(),goto=vi.fn(async(_url:string)=>null);
  f.ctx.newPage.mockResolvedValue({goto,url:()=>"https://www.bing.com/search?q=test",content:async()=>"无结果",screenshot:async()=>new Uint8Array()} as never);
  try {
    expect(await f.tools.searchBrowser({baseUrl:"https://www.bing.com/search?q={q}",query:"test"},{callId:"empty",signal:f.controller.signal})).toEqual([]);
    goto.mockRejectedValueOnce(new Error("导航断线"));
    await expect(f.tools.searchBrowser({baseUrl:"https://www.bing.com/search?q={q}",query:"test"},{callId:"fail",signal:f.controller.signal})).rejects.toThrow("导航断线");
    expect(goto).toHaveBeenCalledTimes(2);expect(f.call).not.toHaveBeenCalled();
  }finally{await f.tools.close();}
});

it("原始搜索与读取串行排队，排队后修改 signal 不改变取消归属",async()=>{
  const f=fixture();let release!:()=>void;const held=new Promise<void>(resolve=>{release=resolve;});
  const original=f.read.getMockImplementation()!;f.read.mockImplementationOnce(async(...args)=>{await held;return original(...args);});
  const controller=new AbortController(),scope={callId:"search",signal:controller.signal};
  try {
    const first=f.tools.readDocument("https://example.com",{callId:"first",signal:f.controller.signal});
    await vi.waitFor(()=>expect(f.read).toHaveBeenCalledTimes(1));
    const pending=f.tools.searchBrowser({baseUrl:null,query:"test"},scope),rejected=expect(pending).rejects.toThrow();
    scope.signal=f.controller.signal;controller.abort();release();await first;await rejected;
    expect(f.browser.newContext).toHaveBeenCalledTimes(1);expect(f.ctx.newPage).not.toHaveBeenCalled();
  }finally{release();await f.tools.close();}
});

it("T-1500 搜索引擎切换不能修复本机浏览器缺失，保留原修复标记",async()=>{
  const {BrowserRuntimeUnavailableError}=await import("../runtime/browser/browser-launch");
  const signal=new AbortController().signal;
  const launchServer=vi.fn(async()=>{throw new BrowserRuntimeUnavailableError(Error("private-path"));});
  const tools=createResearchWorkerTools({call:vi.fn(),signal,launchServer});
  try{
    const observation=await tools.execute("web.search",{query:"补充公开资料"},{callId:"search",signal});
    expect(observation).toMatchObject({status:"blocked",data:{recoveryState:"browser_runtime_unavailable"},error:{code:"permission",retryable:false}});
    expect(JSON.stringify(observation)).not.toContain("private-path");
    expect(launchServer).toHaveBeenCalledTimes(1);
  }finally{await tools.close();}
});
