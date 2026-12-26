import {afterAll,beforeAll,expect,it} from 'vitest';
import {createDb,executionCalls,eq,type Db} from '@creatoros/backend';
import {chatWorkerInputSchema,createContinuousExecutionBudget,type ExecutionRef} from '@creatoros/contract/execution-worker';
import {createExecutionCallLedgerService} from './execution-call-ledger.service';
import {createExecutionWorkerOutcomeService} from './execution-worker-outcome.service';
import {createExecutionChatFallbackService} from './execution-chat-fallback.service';
import {createPersistentTaskService} from './persistent-task.service';
import {createExecutionGenerationPorts} from './execution-generation-ports.service';
let db:Db,close:()=>Promise<void>,seq=0;
const now=()=> '2026-10-11T00:00:00Z',ctx={userId:'image-reserve-u',accountId:'image-reserve-a',requestId:'test',source:'user' as const},budget={maxCalls:4,maxTokens:100000,deadlineMs:120000};
beforeAll(async()=>{const f=await createDb();db=f.db;close=()=>f.client.close();});afterAll(async()=>close?.());
async function fixture(maxOutputTokens=128,executionBudget=budget){
 const id=`image-reserve-${++seq}`,tasks=createPersistentTaskService(db,{now}),skillId='asset.classify';
 const modelInput={kind:'model.structured',operationKey:id,capability:skillId,maxOutputTokens,skillId,facets:{__assetProcessing:JSON.stringify({taskType:skillId,assetId:'owned-image',fileId:'owned-file',checksum:'original-checksum',fileName:'原用户图片.png',mimeType:'image/png',skipModel:false})},skillSnapshot:{snapshotVersion:1,userId:ctx.userId,accountId:ctx.accountId,resolvedAt:now(),platformPolicyVersion:'1',platformPolicy:'按原图片分类',skills:[{skillId,baseVersion:'1',overlayRevision:null,overlayVersion:null,effective:{methodSystem:'按原图片分类',template:'',tools:[],requiredFacets:[],contextRequirements:[],outputSchema:{type:'object'},completionPolicy:null,completionPolicyAdapter:null}}]}};
 const task=await tasks.enqueue(ctx,{kind:'ai_task',ownerType:'ai_task',ownerId:id,idempotencyKey:id,payload:{modelInput}}),claimed=(await tasks.claimTask({taskId:task.id,workerId:'worker'}))!,ref={executionTaskId:task.id,attempt:claimed.lease.attempt,fenceToken:claimed.lease.fenceToken};
 return {ref,id,ports:createExecutionGenerationPorts(db,{now,budget:executionBudget})};
}
it('asset.classify真实SDK7图片data envelope只预留视觉预算，不将base64传输长度计作文本token',async()=>{
 const f=await fixture(),request={operationKey:`${f.id}/model/1`,request:{maxOutputTokens:128,modelId:'codex-default',provider:'codex-app-server',prompt:[{role:'user',content:[{type:'file',mediaType:'image/png',data:{type:'data',data:Buffer.alloc(300000).toString('base64')}},{type:'text',text:'原授权分类'}]}]}};
 const receipt=await f.ports.reserveGenerationCall(f.ref,request);expect(receipt).toMatchObject({status:'reserved'});expect(await f.ports.reserveGenerationCall(f.ref,request)).toEqual(receipt);
 const [call]=await db.select().from(executionCalls).where(eq(executionCalls.id,receipt.callId));expect(call!.reservedTokens).toBeGreaterThan(65536);expect(call!.reservedTokens).toBeLessThan(70000);
 await expect(f.ports.reserveGenerationCall(f.ref,{...request,request:{...request.request,prompt:[{role:'user',content:[{type:'file',mediaType:'image/png',data:{type:'data',data:'different'}}]}]}})).rejects.toThrow('同一操作键');
});
it('真实探针同尺寸1.414MB图片与65536输出预算可入场，原冻结输出预算仍严格拒改',async()=>{
 const f=await fixture(65536,{maxCalls:6,maxTokens:1000000,deadlineMs:1800000}),request={operationKey:`${f.id}/model/1`,request:{maxOutputTokens:65536,provider:'codex-app-server',modelId:'codex-default',prompt:[{role:'user',content:[{type:'file',mediaType:'image/png',data:{type:'data',data:Buffer.alloc(1414662).toString('base64')}}]}]}};
 const receipt=await f.ports.reserveGenerationCall(f.ref,request);expect(receipt.status).toBe('reserved');
 const [call]=await db.select().from(executionCalls).where(eq(executionCalls.id,receipt.callId));expect(call!.reservedTokens).toBeLessThan(150000);
 await expect(f.ports.reserveGenerationCall(f.ref,{...request,request:{...request.request,maxOutputTokens:65535}})).rejects.toThrow('冻结值不符');
});
it('非图片文件仍按原输入计量，不能借SDK envelope绕过预算',async()=>{
 const f=await fixture();await expect(f.ports.reserveGenerationCall(f.ref,{operationKey:`${f.id}/model/1`,request:{maxOutputTokens:128,prompt:[{role:'user',content:[{type:'file',mediaType:'application/pdf',data:{type:'data',data:'x'.repeat(110000)}}]}]}})).rejects.toThrow('预算不足');
});

it.each(["主模型","主转备","只重试备用"])("Pi 手动继续 %s 只允许原步骤，回放和成功后的下一步正常",async route=>{
  let ms=Date.parse("2026-12-26T00:00:00.000Z");
  const now=()=>new Date(ms).toISOString(),budget=createContinuousExecutionBudget(),id=`pi-step-${++seq}`;
  const tasks=createPersistentTaskService(db,{now}),ledger=createExecutionCallLedgerService(db,{now,budget});
  const ports=createExecutionGenerationPorts(db,{now,budget}),outcomes=createExecutionWorkerOutcomeService(db,{now,random:()=>0});
  const modelInput=chatWorkerInputSchema.parse({kind:"chat.run",executionEngine:"pi",operationKey:id,capability:"copilot.assist",
    userId:ctx.userId,accountId:ctx.accountId,conversationId:id,sourceMessageId:id,system:"fixture",
    messages:[{role:"user",content:"fixture"}],maxSteps:4,maxOutputTokens:128,tools:[]});
  const task=await tasks.enqueue(ctx,{kind:"ai_task",ownerType:"ai_task",ownerId:id,idempotencyKey:id,
    executionBudget:budget,payload:{aiTaskId:id,modelInput}});
  const claim=async():Promise<ExecutionRef>=>{
    const c=await tasks.claimTask({taskId:task.id,workerId:id});
    if(!c)throw Error("原任务未领取");
    return {executionTaskId:task.id,attempt:c.lease.attempt,fenceToken:c.lease.fenceToken};
  };
  const reserve=(ref:ExecutionRef,key:string)=>ports.reserveGenerationCall(ref,{operationKey:key,request:{maxOutputTokens:128,prompt:[]}});
  const start=async(ref:ExecutionRef,key:string)=>{
    const {callId}=await reserve(ref,key);
    await ledger.start(ref,callId);
    return callId;
  };
  const succeed=(ref:ExecutionRef,callId:string)=>ports.settleGenerationCall(ref,{callId,status:"settled",usage:{totalTokens:2},
    providerResult:{content:[{type:"text",text:"已完成"}],finishReason:{unified:"stop"},usage:{inputTokens:{total:1},outputTokens:{total:1}},warnings:[]}});
  const prefix=id+"/model/1",main=id+"/model/2",fallback=main+"/fallback/model/1",next=id+"/model/3";
  const switchToBackup=async(ref:ExecutionRef,key:string)=>{
    const callId=await start(ref,key);
    await ports.settleGenerationCall(ref,{callId,status:"rejected",rejectionCode:"CHAT_MODEL_RETRYABLE_REJECTION"});
    await createExecutionChatFallbackService(db,{now,resolve:async()=>({
      apiFormat:"openai_chat",baseUrl:"https://unused.invalid",model:"fixture",token:"unused",
    })}).resolve(ref,key);
  };
  const replayKey=route==="只重试备用"?prefix+"/fallback/model/1":prefix;
  const retryKey=route==="只重试备用"?fallback:main;
  for(let round=1;round<=3;round++){
    const ref=await claim();
    if(round===1){
      if(replayKey!==prefix)await switchToBackup(ref,prefix);
      await succeed(ref,await start(ref,replayKey));
      if(retryKey===fallback)await switchToBackup(ref,main);
    }
    await ports.settleGenerationCall(ref,{callId:await start(ref,retryKey),status:"superseded"});
    const result=await outcomes.recordFailure(ref,{outcome:"retry_wait",errorCode:"MODEL_TIMEOUT"});
    expect(result.status).toBe(round===3?"waiting_user":"retry_wait");
    ms+=120000;
  }
  await tasks.command(ctx,{taskIds:[task.id],command:"resume",idempotencyKey:id+"-resume"});
  const ref=await claim(),before=(await ledger.inspect(ref)).calls;
  if(replayKey!==prefix)expect((await reserve(ref,prefix)).status).toBe("rejected");
  expect((await reserve(ref,replayKey)).status).toBe("settled");
  await expect(reserve(ref,next)).rejects.toThrow("原模型步骤");
  expect((await ledger.inspect(ref)).calls).toEqual(before);
  if(retryKey===fallback)expect((await reserve(ref,main)).status).toBe("rejected");
  if(route==="主转备")await switchToBackup(ref,main);
  const key=route==="主模型"?main:fallback;
  const callId=await start(ref,key);
  expect((await reserve(ref,key)).callId).toBe(callId);
  await expect(reserve(ref,next)).rejects.toThrow("原模型步骤");
  await succeed(ref,callId);
  expect((await reserve(ref,next)).status).toBe("reserved");
});
