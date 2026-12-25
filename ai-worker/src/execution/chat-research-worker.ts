import {agenticToolOutcomeSchema,chatResearchPreparationSchema,chatResearchObservationSchema,type AgenticToolOutcome,type WorkerPort} from "@creatoros/contract/execution-worker";
import type {ResearchToolExecutor} from "./research-worker-tools";
/** 只将原始搜索观察交回宿主；卡片格式与结算由宿主根据真实父调用确定。 */
export async function runChatResearchInWorker(callId:string,signal:AbortSignal,call:(port:WorkerPort,input:unknown,signal?:AbortSignal)=>Promise<unknown>,research:ResearchToolExecutor){
 const prepared=chatResearchPreparationSchema.parse(await call("prepareChatResearch",{callId},signal));signal.throwIfAborted();
 const output=!prepared.available?{status:"error",summary:"应用的浏览器搜索能力未接入",error:{code:"no_evidence",retryable:false,recovery:"当前任务没有搜索端口，可基于已有资料继续"}}:!prepared.query?{status:"ok",data:{results:[]},error:null}:await research.execute("web.search",{query:prepared.query,count:prepared.count},{callId,signal});
 signal.throwIfAborted();
 const observation=chatResearchObservationSchema.parse(output.status==="ok"?{status:"ok",results:(output as {data?:{results?:unknown}}).data?.results}:{status:output.status,summary:output.summary,error:output.error,...((output as {data?:{recoveryState?:unknown}}).data?.recoveryState==="browser_runtime_unavailable"?{recoveryState:"browser_runtime_unavailable"}:{})});
 // 回执丢失只重发同一结算，不重复搜索；宿主回读第一次保存的结果。
 return agenticToolOutcomeSchema.parse(await call("settleChatResearch",{callId,observation}).catch(()=>call("settleChatResearch",{callId,observation})));
}

const resources=new Set<{close():Promise<void>}>();
const MAX_POSITIONING_SEARCH_FAILURES = 2;

function skippedPositioningSearch(repeated: boolean): AgenticToolOutcome {
  return {
    status: "blocked",
    summary: repeated ? "同一查询已失败，本轮未重复访问。" : "网页检索连续失败，本轮暂停补充搜索。",
    evidence: [],
    error: {code: "no_evidence", retryable: false, recovery: "请根据已有资料继续定位，标明尚未核实的内容。"},
    continuation: null,
    sideEffect: "none",
  };
}

type SearchScope = Parameters<ResearchToolExecutor["execute"]>[2];

/** 排在其他请求后面、或复用同一查询时，单个等待者的取消不应移除其他人正在使用的结果。 */
async function waitForSearch(pending: Promise<AgenticToolOutcome>, signal: AbortSignal) {
  signal.throwIfAborted();
  let onAbort: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, {once:true});
  });
  try {
    return await Promise.race([pending, cancelled]);
  } finally {
    signal.removeEventListener("abort", onAbort!);
  }
}

/** 浏览器本来就按顺序执行。定位在真正启动下一个查询前看上一个结果，环境缺失时只尝试一次。 */
function positioningSearch(executor: ResearchToolExecutor, signal: AbortSignal) {
  const failedQueries = new Set<string>();
  let failures = 0;
  let unavailable: AgenticToolOutcome | undefined;
  let tail = Promise.resolve();

  async function run(key: string, input: unknown, scope: SearchScope) {
    signal.throwIfAborted();
    scope.signal.throwIfAborted();
    if (unavailable) return unavailable;
    if (failedQueries.has(key) || failures >= MAX_POSITIONING_SEARCH_FAILURES) {
      return skippedPositioningSearch(failedQueries.has(key));
    }
    const result = await executor.execute("web.search", input, scope);
    signal.throwIfAborted();
    scope.signal.throwIfAborted();
    if (result.status === "ok") failures = 0;
    else if (result.status === "error" && result.sideEffect === "none" && result.error?.code === "transient") {
      failedQueries.add(key);
      failures++;
      return {...result, error: {...result.error, retryable: failures < MAX_POSITIONING_SEARCH_FAILURES,
        recovery: "可根据已有资料继续定位，无需重复查询。"}};
    } else if (result.status === "blocked" && result.sideEffect === "none" && result.data && typeof result.data === "object" &&
               "recoveryState" in result.data && result.data.recoveryState === "browser_runtime_unavailable") {
      unavailable = result;
    }
    return result;
  }

  return (key: string, input: unknown, scope: SearchScope) => {
    const request = tail.then(() => run(key, input, scope));
    // 取消或失败只属于该请求，不能让后续请求继承拒绝状态。
    tail = request.then(() => {}, () => {});
    return request;
  };
}

/** 仅在一次请求内共享，不跨任务、用户或会话。成功结果可复用，未成功的结果由定位策略决定是否可再试。 */
export async function createChatResearchResources(
  signal: AbortSignal,
  call: (port: WorkerPort, input: unknown, signal?: AbortSignal) => Promise<unknown>,
  capability?: string,
) {
  signal.throwIfAborted();
  const {createResearchWorkerTools} = await import("./research-worker-tools");
  signal.throwIfAborted();
  const executor = createResearchWorkerTools({signal, call});
  resources.add(executor);
  const searches = new Map<string, Promise<AgenticToolOutcome>>();
  const search = capability === "positioning.generate" ? positioningSearch(executor, signal) : undefined;
  return {
    ...executor,
    async execute(name: string, input: unknown, scope: SearchScope) {
      if (name !== "web.search") return executor.execute(name, input, scope);
      scope.signal.throwIfAborted();
      signal.throwIfAborted();
      const key = JSON.stringify(input);
      let pending = searches.get(key);
      if (!pending) {
        pending = search ? search(key, input, scope) : executor.execute(name, input, scope);
        searches.set(key, pending);
        const forget = () => { if (searches.get(key) === pending) searches.delete(key); };
        void pending.then(result => { if (result.status !== "ok") forget(); }, forget);
      }
      const output = search ? await waitForSearch(pending, AbortSignal.any([signal, scope.signal])) : await pending;
      scope.signal.throwIfAborted();
      signal.throwIfAborted();
      return structuredClone(output);
    },
    async close() {
      try { await executor.close(); }
      finally { searches.clear(); resources.delete(executor); }
    },
  };
}
export async function closeChatResearchResources(){await Promise.all([...resources].map(resource=>resource.close()));resources.clear();}
