import {it,afterEach,afterAll,vi} from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {tmpdir} from 'node:os';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {createLocalCodexStatusService} from './local-codex-status.service';

// 公共service→实际request IO→真实Node fork→实际producer；只替外部SDK，不读取用户认证或执行模型。
const repoRoot=fileURLToPath(new URL('../../../../',import.meta.url));
const esbuild=createRequire(path.join(repoRoot,'ai-worker/package.json'))('esbuild') as {
 build(options:Record<string,unknown>):Promise<unknown>; stop():void;
};
const WAIT_MS=120000,CASE_MS=2160000;
const ownedRoots:string[]=[];
afterEach(()=>vi.unstubAllEnvs());
afterAll(()=>{esbuild.stop();for(const root of ownedRoots)fs.rmSync(root,{recursive:true,force:true});},120000);
async function waitUntil(fn:()=>boolean,label:string){
 const deadline=Date.now()+WAIT_MS;
 while(Date.now()<deadline){if(fn())return;await new Promise(resolve=>setTimeout(resolve,20));}
 throw Error('OBSERVATION_DEADLINE:'+label);
}
type Kind='fifo'|'authenticated'|'text-only'|'runtime-failure'|'cancel'|'cleanup-failure';
type Event={type:string;time:number;pid:number;cwd?:string;requestId?:string;cwdRemoved?:boolean;image?:boolean;method?:string;message?:{type:string;requestId?:string}};
const statusInput=(event:Event)=>event.type==='input'&&event.message?.type==='status';
const resultOutput=(event:Event)=>event.type==='output'&&event.message?.type==='result';

function assertFifoHandoff(log:Event[]){
 const requests=log.filter(statusInput),replies=log.filter(resultOutput);
 const sessions=log.filter(x=>x.type==='session');
 assert.equal(new Set(log.map(x=>x.pid)).size,1,'复用同一个真实状态进程');
 assert.deepEqual(requests.map(x=>x.message?.requestId?.split(':')[0]),['fifo0','fifo1','fifo2'],'三个请求按序各发送一次');
 assert.equal(sessions.length,3,'第三个排队请求必须进入真实会话');
 assert.equal(new Set(sessions.map(x=>x.cwd)).size,3,'每个请求使用独立目录');
 assert.equal(log.filter(x=>x.type==='cleanup-finished').length,3);
 assert.equal(replies.length,3);
 // 两个槽独立释放。第三个请求只能在其中一个清理并回复后发送。
 assert.ok(log.indexOf(replies[0]!)<log.indexOf(requests[2]!));
 for(const request of requests){
  const id=request.message?.requestId;
  assert.ok(id);
  const session=sessions.find(x=>x.requestId===id);
  const closed=log.find(x=>x.type==='cleanup-finished'&&x.requestId===id);
  const reply=replies.find(x=>x.message?.requestId===id);
  assert.ok(session?.cwd&&closed&&reply);
  assert.equal(closed.cwd,session.cwd);
  assert.equal(reply.requestId,id);
  assert.ok(log.indexOf(request)<log.indexOf(session)&&log.indexOf(session)<log.indexOf(closed));
  assert.ok(log.indexOf(closed)<log.indexOf(reply),'清理完成后才能回复对应请求');
  assert.equal(reply.cwdRemoved,true,'回复前必须删除对应会话目录');
  assert.equal(fs.existsSync(session.cwd),false);
 }
}
async function exercise(kind:Kind){
 const root=fs.mkdtempSync(path.join(tmpdir(),'creatoros-status-public-regression-'));fs.chmodSync(root,0o700);ownedRoots.push(root);
 // 仅临时目录指向本case；不覆盖HOME/CODEX_HOME。外部SDK fixture根本不访问认证文件。
 for(const key of ['TMPDIR','TEMP','TMP'])vi.stubEnv(key,root);
 const events=path.join(root,'events.ndjson'),gate=path.join(root,'release-cleanup');
 // fixture 先于 producer 注册监听器，沿真实异步调用链记录请求归属和发回结果时的目录状态。
 const fixture=`const fs=require('node:fs');
 const {AsyncLocalStorage}=require('node:async_hooks'),context=new AsyncLocalStorage();
 const log=x=>fs.appendFileSync(${JSON.stringify(events)},JSON.stringify({...x,requestId:context.getStore()?.requestId,time:Date.now(),pid:process.pid})+'\\n');
 const send=process.send.bind(process);process.send=(...args)=>{
  const cwd=context.getStore()?.cwd;
  log({type:'output',message:args[0],cwdRemoved:cwd&&!fs.existsSync(cwd)});return send(...args);
 };
 process.on('message',m=>{context.enterWith({requestId:m.requestId});log({type:'input',message:m});});
 export function createRequire(){return {resolve:()=>'/fixture/package.json'};}
 export async function readFile(){return '{"version":"0.159.3"}';}
 export async function realpath(){return 'external-protocol-fixture-not-executed';}
 export async function access(){}
 export function execFile(binary,args,options,callback){
  if(binary!=='external-protocol-fixture-not-executed'||args.join()!=='--version')throw Error('UNEXPECTED_EXEC');
  callback(${kind==='runtime-failure'?"new Error('fixture-runtime-failure')":"null"},'codex-cli 0.159.3');
 }
 export class CodexHostError extends Error{constructor(code){super(code);this.code=code;}}
 export class CodexRpcSession{
  constructor(binary,args,{cwd}){this.cwd=cwd;context.getStore().cwd=cwd;log({type:'session',cwd,image:args.includes('features.image_generation=true')});}
  initialized(){}
  async request(method){
   log({type:'rpc',method});
   if(method==='initialize')return {};
   if(method==='config/read')return {config:{web_search:'disabled',mcp_servers:{},features:{
    apps:false,plugins:false,hooks:false,multi_agent:false,multi_agent_v2:false,image_generation:true,
    browser_use:false,computer_use:false,code_mode:{enabled:false,direct_only_tool_namespaces:['image_gen']},
    code_mode_host:false,tool_suggest:false,shell_tool:false,unified_exec:false,view_image:false,
    skill_search:false,skill_mcp_dependency_install:false,omit_app_server_notification_media:false,
   }}};
   if(method==='account/read')return {account:${kind==='authenticated'||kind==='text-only'?"{type:'chatgpt',planType:'plus'}":"null"},requiresOpenaiAuth:true};
   if(method==='model/list')return {data:[{id:'fixture-real-model-id',isDefault:true,inputModalities:['text','image']}]};
   if(method==='modelProvider/capabilities/read')return {imageGeneration:${kind==='authenticated'},namespaceTools:true};
   throw Error('UNEXPECTED_RPC');
  }
  async close(){const cwd=this.cwd;log({type:'cleanup-start',cwd});${kind==='cleanup-failure'?"throw Error('external-close-fixture-failure');":kind==='fifo'||kind==='cancel'?`const deadline=Date.now()+120000;while(!fs.existsSync(${JSON.stringify(gate)})){if(Date.now()>=deadline)throw Error('FIXTURE_CLEANUP_DEADLINE');await new Promise(r=>setTimeout(r,20));}`:''}log({type:'cleanup-finished',cwd});}
 }`;
 const sdk=path.join(root,'external-sdk-fixture.ts'),worker=path.join(root,'worker.cjs');fs.writeFileSync(sdk,fixture);
 const source=path.join(repoRoot,'ai-worker/src/execution/codex-status-entry.ts');
 const server=path.join(repoRoot,'ai-worker/src/execution/codex-app-server.ts');
 let isolated=false;
 await esbuild.build({entryPoints:[source],outfile:worker,bundle:true,platform:'node',format:'cjs',logLevel:'silent',plugins:[{
  name:'external-sdk-protocol-fixture-only',setup(builder:{onResolve(options:{filter:RegExp},callback:(args:{importer:string})=>{path:string}|undefined):void}){
   // 走真实状态探针和配置检查；只隔离二进制定位及 RPC，绝不接入本机账号。
   builder.onResolve({filter:/^\.\/codex-app-server-protocol$/},()=>{isolated=true;return {path:sdk};});
   builder.onResolve({filter:/^node:(?:module|fs\/promises|child_process)$/},args=>args.importer===server?{path:sdk}:undefined);
  }
 }]});
 assert.ok(isolated,'必须先隔离真实 RPC 才能启动测试宿主');
 const rows=():Event[]=>fs.existsSync(events)?fs.readFileSync(events,'utf8').trim().split('\n').filter(Boolean).map(line=>JSON.parse(line)):[];
 const io=createLocalCodexStatusService({entryPath:()=>worker});
 const controllers=Array.from({length:kind==='fifo'||kind==='cancel'?3:1},()=>new AbortController());
 const jobs=controllers.map((controller,n)=>io.read({userId:controllers.length===3?'fixture-status-user-'+n:'fixture-status-user',accountId:null,groupId:'fixture-status-group',requestId:kind+n,source:'user'},controller.signal));
 jobs.forEach(job=>{void job.catch(()=>undefined);});
 try{
  if(kind==='fifo'){
   await waitUntil(()=>rows().filter(x=>x.type==='cleanup-start').length===2,'two-owned-cleanups');
   const blocked=rows();
   assert.equal(blocked.filter(statusInput).length,2,'两个槽仍在清理时第三个请求必须排队');
   assert.equal(blocked.filter(resultOutput).length,0,'清理期间不能提前回复');
   fs.writeFileSync(gate,'release');
   await waitUntil(()=>rows().filter(x=>x.type==='session').length>=3,'third-session-created');
   const values=await Promise.all(jobs);assert.equal(values.length,3);
   for(const value of values){assert.equal(value.loginStatus,'unauthenticated');assert.equal(value.errorCode,'CODEX_LOGIN_REQUIRED');assert.equal(value.version,'0.159.3');}
   assertFifoHandoff(rows());
  }else if(kind==='cancel'){
   await waitUntil(()=>rows().filter(x=>x.type==='cleanup-start').length===2,'original-two-close-gates');controllers[0]!.abort();
   await assert.rejects(jobs[0]!,{name:'AbortError'});
   assert.equal(rows().filter(x=>x.type==='input'&&x.message?.type==='status').length,2,'observer cancellation cannot recycle real in-flight slot before cleanup');
   fs.writeFileSync(gate,'release');const values=await Promise.all(jobs.slice(1));
   for(const value of values){assert.equal(value.loginStatus,'unauthenticated');assert.equal(value.errorCode,'CODEX_LOGIN_REQUIRED');}
   // 被取消的观察者已提前拒绝；另两个结果不能证明其 producer 清理已经完成。
   await waitUntil(()=>rows().filter(x=>x.type==='cleanup-finished').length===3,'cancelled-producer-cleanup-finished');
   assert.equal(rows().filter(x=>x.type==='input'&&x.message?.type==='status').length,3);
   assert.equal(rows().filter(x=>x.type==='input'&&x.message?.type==='cancel').length,1);assert.equal(rows().filter(x=>x.type==='cleanup-finished').length,3);
  }else{
   const [value]=await Promise.all(jobs);assert.ok(value);
   if(kind==='authenticated'||kind==='text-only'){
    assert.deepEqual(value,{engine:'codex',installed:true,available:true,version:'0.159.3',defaultModelId:'fixture-real-model-id',availableModels:[{id:'fixture-real-model-id',inputModalities:['text','image']}],loginStatus:'authenticated',capabilities:{text:true,imageUnderstanding:true,imageGeneration:kind==='authenticated',imageEditing:'unverified',...(kind==='text-only'?{imageErrorCode:'CODEX_IMAGE_CAPABILITY_UNAVAILABLE'}:{})}});
    assert.deepEqual(rows().filter(x=>x.type==='session').map(x=>x.image),[true]);
    assert.deepEqual(rows().filter(x=>x.type==='rpc').map(x=>x.method),['initialize','config/read','account/read','model/list','modelProvider/capabilities/read']);
    assert.equal(rows().filter(x=>x.type==='cleanup-finished').length,1);
    const reply=rows().find(x=>x.type==='output'&&x.message?.type==='result');assert.ok(reply);
    assert.ok(rows().filter(x=>x.type==='cleanup-finished').every(x=>x.time<=reply.time));
   }else{
    assert.equal(value.available,false);assert.equal(value.loginStatus,'unchecked');assert.equal(value.version,null);
    assert.equal(value.errorCode,kind==='runtime-failure'?'CODEX_RUNTIME_UNAVAILABLE':'CODEX_STATUS_UNAVAILABLE');
    if(kind==='cleanup-failure')assert.equal(rows().filter(x=>x.type==='output'&&x.message?.type==='result').length,0,'failed cleanup must never ACK a false positive');
   }
  }
 }finally{
  fs.writeFileSync(gate,'release-final');controllers.forEach(controller=>controller.abort());await Promise.allSettled(jobs);await io.stop();
  for(const pid of new Set(rows().map(x=>x.pid))){let present=true;try{process.kill(pid,0);}catch(error){if((error as NodeJS.ErrnoException).code==='ESRCH')present=false;else throw error;}
   assert.equal(present,false,'owned producer closed after public stop');}
 }
}
it('第三个FIFO状态请求须在前两个真实清理后获准，不能丢请求或提前ACK',()=>exercise('fifo'),CASE_MS);
it.each(['authenticated','text-only','runtime-failure','cancel','cleanup-failure'] as const)('公共状态宿主保留%s边界',kind=>exercise(kind),CASE_MS);
