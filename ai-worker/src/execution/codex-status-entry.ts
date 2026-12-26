import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {localCodexStatusRequestSchema,localCodexStatusSchema} from '@creatoros/contract/execution-worker';
import {createCodexStatusProbe,resolveBundledCodex,CODEX_RUNTIME_VERSION,CodexHostError} from './codex-app-server';
if(!process.send)throw Error('LOCAL_CODEX_STATUS_PRIVATE_IPC_REQUIRED');
const active=new Map<string,AbortController>();
process.on('message',async raw=>{
 const parsed=localCodexStatusRequestSchema.safeParse(raw);if(!parsed.success)return;
 const request=parsed.data;
 if(request.type==='cancel'){active.get(request.requestId)?.abort();return;}
 if(active.size>=2||active.has(request.requestId))return;
 const controller=new AbortController();active.set(request.requestId,controller);
 const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(Math.max(1,request.deadlineAt-Date.now()))]);
 let reply:unknown;
 let installed=false,owned:Awaited<ReturnType<typeof createCodexStatusProbe>>|undefined,cwd:string|undefined;
 try{
  await resolveBundledCodex();installed=true;signal.throwIfAborted();
  cwd=await mkdtemp(join(tmpdir(),'creatoros-codex-status-'));
  owned=await createCodexStatusProbe(cwd,signal);
  const snapshot=await owned.read();
  signal.throwIfAborted();
  reply={type:'result',requestId:request.requestId,value:localCodexStatusSchema.parse({engine:'codex',installed,version:CODEX_RUNTIME_VERSION,...snapshot})};
 }catch(error){
  reply={type:'result',requestId:request.requestId,value:{engine:'codex',installed,available:false,version:installed?CODEX_RUNTIME_VERSION:null,loginStatus:'unchecked',errorCode:signal.aborted?'CODEX_STATUS_CANCELLED':error instanceof CodexHostError?error.code:'CODEX_STATUS_UNAVAILABLE'}};
 }finally{
  // The parent pumps the next FIFO request on result; retain the slot until owned cleanup completes.
  try{await owned?.close();}finally{if(cwd)await rm(cwd,{recursive:true,force:true});active.delete(request.requestId);}
 }
 if(process.connected&&reply)process.send!(reply as never);
});
process.on('disconnect',()=>{for(const controller of active.values())controller.abort();setTimeout(()=>process.exit(0),1200).unref();});
process.send!({type:'ready'});
