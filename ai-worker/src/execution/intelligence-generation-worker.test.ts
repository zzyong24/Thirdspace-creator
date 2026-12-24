import {it, expect, vi, afterEach} from "vitest";
import {createHash} from 'node:crypto';
import type { LanguageModelV4 } from "@ai-sdk/provider";
import {createExecutionWorker} from "./worker-runtime";
import * as providerFactory from "../runtime/provider-factory";
import {generateIntelligenceInWorker} from "./intelligence-generation-worker";
import {structuredGenerationInputSchema,intelligenceRewriteInputSchema,type WorkerMessage} from "@creatoros/contract/execution-worker";

const spec={apiFormat:"openai_chat",baseUrl:"https://never-network.invalid/v1",model:"fixture",token:"secret-do-not-log",displayModelKey:"channel-managed"} as const;
const snapshot={snapshotVersion:1,userId:"u",accountId:"a",resolvedAt:"now",platformPolicyVersion:"1",platformPolicy:"候选",skills:[{skillId:"intelligence.topic-decompose",baseVersion:"1",overlayRevision:null,overlayVersion:null,effective:{methodSystem:"拆解正文",template:"{{transcript}}",tools:[],requiredFacets:["transcript"],contextRequirements:[],outputSchema:{type:"object",properties:{hook:{type:"string"}},required:["hook"],additionalProperties:false},completionPolicy:null,completionPolicyAdapter:null}}]};
function input(){return structuredGenerationInputSchema.parse({kind:"model.structured",operationKey:"intelligence:fixture",capability:"topic.generate",skillId:"intelligence.topic-decompose",skillSnapshot:snapshot,maxOutputTokens:8192,facets:{mode:"topic_preview",target:JSON.stringify({positioning:{oneLiner:"定位",keywords:[]},item:{title:"作品",platform:"douyin",canonicalUrl:"https://example.com"},transcript:{text:"完整的原文"}})}});}
async function run(context:unknown=input(),credential:unknown=spec,rejectPort?:string,observationTimeout?:number){
 const messages:WorkerMessage[]=[];
 const worker=createExecutionWorker({capabilities:["model.structured","intelligence.rewrite-text"],generateStructured:generateIntelligenceInWorker,generateIntelligenceText:generateIntelligenceInWorker,generate:vi.fn(),send(message){messages.push(message);if(message.type==="call")queueMicrotask(()=>worker.receive({version:1,type:"reply",requestId:message.requestId,ok:message.port!==rejectPort,errorCode:"HOST_PORT_REJECTED",data:message.port==="readTaskContext"?context:message.port==="resolveModelCredential"?credential:message.port==="reserveGenerationCall"?{callId:"fixture-call",status:"unknown"}:{}}));}});
 try{worker.receive({version:1,type:"run",requestId:"r",execution:{executionTaskId:"e",attempt:1,fenceToken:"f"},deadlineAt:null});await vi.waitFor(()=>expect(messages.some(m=>m.type==="stopped")).toBe(true),observationTimeout?{timeout:observationTimeout}:undefined);return messages;}finally{worker.close();}
}
afterEach(()=>{vi.unstubAllGlobals();vi.restoreAllMocks();});
it('T1445 模板绑定失败发生在模型提交前，必须明确失败而非未知结果',async()=>{
 const original=input();original.skillSnapshot.skills[0]!.effective.requiredFacets=['missing_fixture_facet'];
 const messages=await run(original,spec,undefined,120000);
 expect(messages.filter(m=>m.type==='call').map(m=>m.port)).not.toContain('reserveGenerationCall');
 expect(messages.find(m=>m.type==='call'&&m.port==='commitResult')).toMatchObject({data:{outcome:'failed',errorCode:'INTELLIGENCE_INPUT_INVALID'}});
});
it('T1445 模型预留被宿主明确拒绝，停止并报告失败而不无限核对未知结果',async()=>{
 const fetch=vi.fn(()=>{throw Error('不得联网');});vi.stubGlobal('fetch',fetch);
 const messages=await run(input(),spec,'reserveGenerationCall',120000);
 expect(messages.find(m=>m.type==='call'&&m.port==='commitResult')).toMatchObject({data:{outcome:'failed',errorCode:'MODEL_RESERVATION_REJECTED'}});
 expect(messages.filter(m=>m.type==='call').map(m=>m.port)).not.toContain('startCall');expect(fetch).not.toHaveBeenCalled();
});
it('T1445 已有非空策略定位的原请求参数保持不变，不破坏旧调用摘要',async()=>{
 const original=input();original.skillSnapshot.skills[0]!.effective.template='{{positioning}}\n{{transcript}}';
 const target=JSON.parse(original.facets.target!);target.positioning={oneLiner:'  原定位  ',keywords:['业务','流程']};original.facets.target=JSON.stringify(target);
 const messages=await run(original,spec,undefined,120000),request=messages.find(m=>m.type==='call'&&m.port==='reserveGenerationCall');
 expect(JSON.stringify(request)).toContain('  原定位  \\n关键词：业务、流程');expect(JSON.stringify(request)).not.toContain('定位陈述');
});
it.each(['project_artifact','imported_text'] as const)('T1382 %s无网址真实来源沿worker端口生成，未知回执不新增提交',async kind=>{
 const fetch=vi.fn(()=>{throw Error('不得联网');});vi.stubGlobal('fetch',fetch);
 const original=input(),text='真实项目来源正文',hash=`sha256:${createHash('sha256').update(text).digest('hex')}`;
 original.skillSnapshot.skills[0]!.effective.requiredFacets=['positioning','sourceTitle','sourceAuthor','sourceUrl','transcript'];
 original.facets.target=JSON.stringify({ownerType:'project',projectId:'project',generationMode:'strategy_backed',source:{kind,projectId:'project',contentHash:hash,title:'来源',authorName:null,url:null,...(kind==='project_artifact'?{artifactId:'source-artifact',artifactVersion:1}:{intakeId:'real-intake',contentText:text})},transcript:{text,hash}});
 const messages=await run(original,spec,undefined,120000);
 expect(messages.filter(m=>m.type==='call').map(m=>m.port)).toContain('reserveGenerationCall');
 expect(messages.filter(m=>m.type==='call').map(m=>m.port)).not.toContain('startCall');expect(fetch).not.toHaveBeenCalled();
});
it("真实 Pi 构造与冻结 Skill 到达预留端口，未知回执不联网",async()=>{
 const fetch=vi.fn(()=>{throw Error("不得联网");});vi.stubGlobal("fetch",fetch);
 const messages=await run();
 expect(messages.filter(m=>m.type==="call").map(m=>m.port)).toContain("reserveGenerationCall");
 expect(messages.find(m=>m.type==="call"&&m.port==="commitResult")).toMatchObject({data:{errorCode:"MODEL_CALL_REQUIRES_RECONCILIATION"}});
 expect(fetch).not.toHaveBeenCalled();expect(JSON.stringify(messages)).not.toContain(spec.token);
});
it.each([null,{type:"object"}])("真实正文专用依赖保契约 %s，未知调用不联网或重烧费",async outputSchema=>{
 const fetch=vi.fn(()=>{throw Error("不得联网");});vi.stubGlobal("fetch",fetch);
 const original=input(),skillId="intelligence.topic-adapted-draft";
 const context=intelligenceRewriteInputSchema.parse({...original,intelligenceText:"rewrite_only",skillId,facets:{mode:"topic_preview",target:JSON.stringify({generationMode:"rewrite_only",item:{title:"来源",platform:"douyin",canonicalUrl:"https://example.test/source"},transcript:{text:"完整原文"}})},skillSnapshot:{...snapshot,skills:[{...snapshot.skills[0]!,skillId,effective:{...snapshot.skills[0]!.effective,outputSchema}}]}});
 const messages=await run(context,spec,undefined,120000);
 expect(messages.filter(m=>m.type==="call"&&m.port==="reserveGenerationCall")).toHaveLength(1);
 expect(messages.find(m=>m.type==="call"&&m.port==="commitResult")).toMatchObject({data:{outcome:"unknown_result",errorCode:"MODEL_CALL_REQUIRES_RECONCILIATION"}});
 expect(messages.filter(m=>m.type==="call").map(m=>m.port)).not.toContain("startCall");expect(fetch).not.toHaveBeenCalled();
});
it.each(["readTaskContext","resolveModelCredential"])("宿主 %s 拒绝保留安全阶段",async port=>{
 const messages=await run(input(),spec,port);
 expect(messages.find(m=>m.type==="call"&&m.port==="commitResult")).toMatchObject({data:{outcome:"failed",errorCode:port==="readTaskContext"?"WORKER_CONTEXT_UNAVAILABLE":"WORKER_CREDENTIAL_UNAVAILABLE"}});
 expect(messages.filter(m=>m.type==="call").map(m=>m.port)).not.toContain("reserveGenerationCall");
});
it("损坏上下文不暴露输入且未调用模型",async()=>{
 const messages=await run({secret:spec.token});
 expect(messages.find(m=>m.type==="call"&&m.port==="commitResult")).toMatchObject({data:{errorCode:"WORKER_CONTEXT_INVALID"}});
 expect(JSON.stringify(messages)).not.toContain(spec.token);
});
it("损坏凭据回执独立诊断",async()=>{
 const messages=await run(input(),{secret:spec.token});
 expect(messages.find(m=>m.type==="call"&&m.port==="commitResult")).toMatchObject({data:{errorCode:"WORKER_CREDENTIAL_INVALID"}});
 expect(JSON.stringify(messages)).not.toContain(spec.token);
});

it("模型本地初始化失败不能谎报为已调用后结果未知",async()=>{
 vi.spyOn(providerFactory,"modelFor").mockImplementation(()=>{throw Error(spec.token);});
 const messages=await run();
 expect(messages.find(m=>m.type==="call"&&m.port==="commitResult")).toMatchObject({data:{outcome:"failed",errorCode:"INTELLIGENCE_MODEL_SETUP_FAILED"}});
 expect(messages.filter(m=>m.type==="call").map(m=>m.port)).not.toContain("reserveGenerationCall");
 expect(JSON.stringify(messages)).not.toContain(spec.token);
});

it("[T-1017] 显式 strategy_backed 旧链协议仍能到达模型预留", async () => {
 const original = input();
 const target = JSON.parse(original.facets.target!);
 original.facets.target = JSON.stringify({ ...target, generationMode: "strategy_backed", positioningVersionId: "legacy" });
 const messages = await run(original);
 expect(messages.filter(m => m.type === "call").map(m => m.port)).toContain("reserveGenerationCall");
 expect(messages.find(m => m.type === "call" && m.port === "commitResult")).toMatchObject({ data: { errorCode: "MODEL_CALL_REQUIRES_RECONCILIATION" } });
});

it.each(["format","empty","last","recorded","old-empty","old-gap","filtered","cancel"] as const)("持续恢复的 %s 有明确的响应边界并保留原回执", async mode => {
  const ctx = input(), draft = mode !== "format" && mode !== "filtered";
  const history = mode === "recorded" ? [" ", " ", "", "旧回执中的正文"] : mode==="old-empty"?[" ",""," "]:mode==="old-gap"?[" "," "]:[];
  ctx.facets.continuousRecovery = "true";
  if (history.length) ctx.facets.__recordedGenerationSteps = String(mode==="old-gap"?4:history.length);
  if (draft) {
    const skillId = "intelligence.topic-adapted-draft";
    ctx.skillSnapshot.skills = [{...ctx.skillSnapshot.skills[0]!,skillId,effective:{...ctx.skillSnapshot.skills[0]!.effective,outputSchema:null}}];
    ctx.facets.target = JSON.stringify({...JSON.parse(ctx.facets.target!),generationMode:"strategy_backed",
      reusableDecomposition:{hook:"钩子",structureSteps:["开头","问题"],coreClaims:["依据"],reusablePattern:"问题"},
      reusableCandidate:{title:"选题"}});
  }
  const result = (text:string) => ({
    content:[{type:"text" as const,text}],warnings:[],
    finishReason:{unified:mode==="filtered"?"content-filter" as const:"stop" as const,raw:"stop"},
    usage:{inputTokens:{total:2,noCache:2,cacheRead:0,cacheWrite:0},outputTokens:{total:1,text:1,reasoning:0}},
  });
  const controller = new AbortController();
  let sent=0, reserved=0, started=0;
  const saved:unknown[]=[];
  const doGenerate=async()=>{
    if(++sent>3)throw Error("测试隔离停止额外调用");
    return result(mode==="last"&&sent===2?"最后一次修正成功":draft?" ":"不是 JSON");
  };
  vi.spyOn(providerFactory,"modelFor").mockReturnValue({specificationVersion:"v4",provider:"fixture",modelId:"fixture",supportedUrls:{},doGenerate,doStream:async()=>{throw Error("不使用流")}} as never);
  const work=generateIntelligenceInWorker(ctx,spec,controller.signal,async (port,data)=>{
    if(port==="reserveGenerationCall"){
      const previous=history[reserved++];
      const callId="model-"+reserved;
      return previous!==undefined?{callId,status:"settled",providerResult:result(previous)}:{callId,status:"reserved"};
    }
    if(port==="startCall"){started++;return {callId:"model-"+reserved,status:"started"};}
    if(port==="settleGenerationCall"){if(mode==="cancel")controller.abort(Error("原任务已停止"));return {};}
    if(port==="saveGenerationResult"){saved.push(data);return {};}
    throw Error("意外端口 "+port);
  });
  if(mode==="last"||mode==="recorded"){
    const committed=await work;
    expect(JSON.parse(committed.text).value.adaptedDraft).toBe(mode==="last"?"最后一次修正成功":history[3]);
    expect(saved).toHaveLength(2);
  }else{
    if(mode==="cancel")await expect(work).rejects.toThrow("原任务已停止");
    else await expect(work).rejects.toMatchObject({outcome:"failed",errorCode:"STRUCTURED_OUTPUT_INVALID"});
    expect(saved).toEqual([]);
  }
  expect(sent).toBe(({format:3,empty:2,last:2,recorded:0,"old-empty":0,"old-gap":0,filtered:1,cancel:1})[mode]);
  expect(started).toBe(sent);
  expect(reserved).toBe(sent+history.length+(mode==="old-gap"?1:0));
});

function topicDraftRun(text: string, generationMode: "strategy_backed" | "rewrite_only") {
  const context = input();
  const skillId = "intelligence.topic-adapted-draft";
  context.skillSnapshot.skills = [{
    ...context.skillSnapshot.skills[0]!,
    skillId,
    effective: { ...context.skillSnapshot.skills[0]!.effective, outputSchema: null },
  }];
  context.facets = {
    mode: "topic_preview",
    continuousRecovery: "true",
    target: JSON.stringify({
      generationMode,
      item: { title: "样例作品", platform: "xiaohongshu", canonicalUrl: "https://example.test/item" },
      transcript: { text: "样例转写正文。" },
      reusableDecomposition: {
        hook: "开场问题",
        structureSteps: ["描述场景", "给出做法"],
        coreClaims: ["做法有据可查"],
        reusablePattern: "场景与做法",
      },
      reusableCandidate: { title: "已拆解的样例选题" },
    }),
  };
  const doGenerate = vi.fn<LanguageModelV4["doGenerate"]>()
    .mockResolvedValueOnce({
      content: [{ type: "text", text }],
      finishReason: { unified: "stop", raw: "stop" },
      usage: {
        inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 1, text: 1, reasoning: 0 },
      },
      warnings: [],
    })
    .mockRejectedValue(new Error("样例只允许调用模型一次"));
  vi.spyOn(providerFactory, "modelFor").mockReturnValue({
    specificationVersion: "v4",
    provider: "fixture",
    modelId: "fixture",
    supportedUrls: {},
    doStream: async () => { throw new Error("正文生成不走流式请求"); },
    doGenerate,
  });
  const saved: unknown[] = [];
  const result = generateIntelligenceInWorker(context, spec, new AbortController().signal, async (port, data) => {
    switch (port) {
      case "reserveGenerationCall": return { callId: "draft-fixture", status: "reserved" };
      case "startCall": return { callId: "draft-fixture", status: "started" };
      case "settleGenerationCall": return {};
      case "saveGenerationResult":
        saved.push(JSON.parse((data as { text: string }).text));
        return {};
      default: throw new Error(`未预期的测试端口：${port}`);
    }
  });
  return { result, saved, doGenerate };
}

it.each(["strategy_backed", "rewrite_only"] as const)("%s 保存的初稿正文剥离模型思考段", async (mode) => {
  const body = "这里是讲给观众的思考方法。\n\n再讲第二点。";
  const { result, saved, doGenerate } = topicDraftRun(`<THINK class="fixture">隐藏过程</THINK>\n${body}`, mode);

  await result;

  expect(doGenerate).toHaveBeenCalledTimes(1);
  expect(saved).toEqual([
    expect.objectContaining({ kind: "checkpoint", stage: "draft", value: expect.objectContaining({ contentText: body }) }),
    expect.objectContaining({ kind: "result", value: expect.objectContaining({ adaptedDraft: body }) }),
  ]);
});

it.each(["strategy_backed", "rewrite_only"] as const)("%s 只有未闭合的思考段时明确失败且不重发生成", async (mode) => {
  const { result, saved, doGenerate } = topicDraftRun("<think>没有可用正文", mode);

  await expect(result).rejects.toMatchObject({ outcome: "failed", errorCode: "STRUCTURED_OUTPUT_INVALID" });

  expect(doGenerate).toHaveBeenCalledTimes(1);
  expect(saved).toEqual([]);
});

it.each(['timeout','cancel','late'] as const)('T1413真实普通正文入口%s中止provider且迟到正文不保存或结算',async mode=>{
 const timeout=new AbortController(),parent=new AbortController(),timeoutBudgets:number[]=[],calls:Array<{port:string;data:unknown}>=[];
 const originalTimeout=AbortSignal.timeout.bind(AbortSignal);
 vi.spyOn(AbortSignal,'timeout').mockImplementation(ms=>{if(ms===180000){timeoutBudgets.push(ms);return timeout.signal;}return originalTimeout(ms);});
 let entered!:()=>void,release!:()=>void,providerAborted=false;
 const atProvider=new Promise<void>(resolve=>{entered=resolve;}),late=new Promise<void>(resolve=>{release=resolve;});
 const usage={inputTokens:{total:1,noCache:1,cacheRead:0,cacheWrite:0},outputTokens:{total:1,text:1,reasoning:0}};
 const model={specificationVersion:'v4',provider:'fixture',modelId:'fixture',supportedUrls:{},doStream:async()=>{throw Error('不使用流');},doGenerate:async(request:any)=>{
  const abort=request.abortSignal as AbortSignal;entered();
  const stopped=new Promise<never>((_resolve,reject)=>abort.addEventListener('abort',()=>{providerAborted=true;reject(Object.assign(Error('request timeout'),{name:'TimeoutError',code:'ETIMEDOUT'}));},{once:true}));
  if(mode==='late'){await Promise.race([late,stopped.catch(()=>late)]);return {content:[{type:'text',text:'迟到正文不得采纳'}],finishReason:{unified:'stop',raw:null},usage,warnings:[]};}
  return stopped;
 }};
 vi.spyOn(providerFactory,'modelFor').mockReturnValue(model as never);
 const original=input(),skillId='intelligence.topic-adapted-draft';
 const context=intelligenceRewriteInputSchema.parse({...original,intelligenceText:'rewrite_only',skillId,facets:{...original.facets,continuousRecovery:'true',target:JSON.stringify({generationMode:'rewrite_only',item:{title:'来源',platform:'douyin',canonicalUrl:'https://example.test/source'},transcript:{text:'完整原文'}})},skillSnapshot:{...snapshot,skills:[{...snapshot.skills[0]!,skillId,effective:{...snapshot.skills[0]!.effective,outputSchema:null}}]}});
 const work=generateIntelligenceInWorker(context,spec,parent.signal,async(port,data)=>{
  calls.push({port,data});if(port==='reserveGenerationCall')return {callId:'timed-text',status:'reserved'};
  if(port==='startCall')return {callId:'timed-text',status:'started'};
  if(port==='settleGenerationCall')return {};if(port==='saveGenerationResult')return {};
  throw Error(`禁止端口 ${port}`);
 });
 const settled=work.then(value=>({ok:true,value}),error=>({ok:false,error}));
 await atProvider;
 if(mode==='cancel')parent.abort(Error('TEST_PARENT_CANCEL'));else timeout.abort(new DOMException('单次超时','TimeoutError'));
 release();const result=await settled;
 expect(timeoutBudgets).toEqual([180000]);expect(providerAborted).toBe(true);expect(result.ok).toBe(false);
 expect(calls.filter(call=>call.port==='saveGenerationResult')).toHaveLength(0);
 expect(calls.filter(call=>call.port==='settleGenerationCall').some(call=>(call.data as {status:string}).status==='settled')).toBe(false);
 if(mode==='timeout')expect(result).toMatchObject({error:{outcome:'retry_wait'}});
},120000);
