import {closeChatWebReadResources} from "./chat-web-read-resources";
import {closeChatResearchResources} from "./chat-research-worker";
import {closeTopicWorkerResources} from "./topic-worker-reads";
import { generateText, streamText } from "ai";
import { modelFor } from "../runtime/provider-factory";
import { createExecutionWorker } from "./worker-runtime";
import { generationFailure } from "./generation-error";

const observeException=(event:unknown)=>{if(process.connected)process.send?.({version:1,type:"observability",event});};
process.on("uncaughtExceptionMonitor",error=>{try{observeException({eventId:crypto.randomUUID(),module:"worker",code:"UNCLASSIFIED_EXCEPTION",occurredAt:new Date().toISOString(),referenceId:null,stack:Buffer.from(error.stack??"").subarray(0,16000).toString("utf8"),message:Buffer.from(error.message).subarray(0,4000).toString("utf8")});}catch{/* 保原崩溃 */}});

if (!process.send) throw new Error("执行 Worker 只能由宿主私有 IPC 启动");
// 包内 Pi 引擎能力尚待真实产物验证；未装配 runAgentic 时不声明该 capability。
const worker = createExecutionWorker({
  observeException,
  // 这些入口仍随同一份 CJS 打包，首次使用时才初始化对应模板与运行时。
  // 普通聊天不用为转写、剪辑、封面或另一种执行引擎支付冷启动成本。
  runAssetProcessing:async (...args) => (await import("./asset-processing-worker")).runAssetProcessingInWorker(...args),
  runAsset:async (...args) => (await import("./asset-worker-run")).runAssetInWorker(...args),
  runVideo:async (...args) => (await import("./video-decisions-worker")).runVideoDecisionsInWorker(...args),
  runTranscribe:async (...args) => (await import("./transcribe-worker-run")).runTranscribeInWorker(...args),
  runAssetAsr:async (...args) => (await import("./asset-asr-worker-run")).runAssetAsrInWorker(...args),
  runCover:async (...args) => (await import("./cover-worker-run")).runCoverInWorker(...args),
  generateStructured:async (...args) => (await import("./structured-worker-generation")).generateStructuredInWorker(...args),
  runChat:async (...args) => (await import("./chat-worker-run")).runChatInWorker(...args),
  runExternalChat:async (...args) => (await import("./external-chat-worker-run")).runExternalChatInWorker(...args),
  supportsChatWebRead:true,
  supportsChatHooks:true,
  supportsChatScriptDraft:true,
  supportsChatResearch:true,
  supportsChatStructured:true,
  send(message) {if (process.connected) process.send!(message);},
  async generate(input, spec, signal, onText) {
    if("engine" in spec){
      try{const result=await generateText({model:modelFor(spec),prompt:input.prompt,system:input.system,maxOutputTokens:input.maxOutputTokens,maxRetries:0,abortSignal:signal});
        signal.throwIfAborted();if(!result.text.trim())throw Error('CODEX_TEXT_RESULT_UNKNOWN');
        await onText(result.text);return {text:result.text,usage:result.totalUsage};
      }catch(error){throw generationFailure(error,false);}
    }
    let streamFailed = false;
    let streamError: unknown;
    const result = streamText({model: modelFor(spec), prompt: input.prompt, system: input.system,
      maxOutputTokens: input.maxOutputTokens, maxRetries: 0, abortSignal: signal,
      onError(event) {streamFailed = true; streamError = event.error;}});
    let text = "";
    try {
      for await (const chunk of result.textStream) {text += chunk; await onText(chunk);}
    const usage = await result.totalUsage;
    signal.throwIfAborted();
    if (streamFailed || await result.finishReason === "error" || !text.trim()) {
      throw streamError ?? new Error("MODEL_OUTPUT_UNAVAILABLE");
    }
    return {text, usage};
    } catch (error) {throw generationFailure(streamError ?? error, text.length > 0);}
  },
});
process.on("message", message => worker.receive(message));
let shuttingDown=false;
const shutdown=async()=>{if(shuttingDown)return;shuttingDown=true;worker.close();await Promise.all([closeTopicWorkerResources(),closeChatResearchResources(),closeChatWebReadResources()]);process.exit(0);};
process.on("disconnect", () => {void shutdown();});
process.on("SIGTERM", () => {void shutdown();});
worker.ready();
