import {afterEach,beforeEach,describe,expect,it,vi,type Mock} from 'vitest';
import {constants,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

type Step={value?:unknown;error?:unknown;before?:()=>void};
type SessionRecord={binary:string;args:string[];options:{cwd:string;env:NodeJS.ProcessEnv;signal:AbortSignal};requests:Array<{method:string;params:unknown;timeout?:number}>;initialized:Mock<()=>void>;close:Mock<()=>Promise<void>>};
const fixture=vi.hoisted(()=>({
 sessions:[] as SessionRecord[],steps:[] as Step[],firstConfig:{} as unknown,secondConfig:{} as unknown,
 overrides:[] as Array<Step & {method:string;session:number}>,
 capabilities:{} as unknown,models:{} as unknown,accountIndex:0,
 artifactMetadata:'/t1294-locked-artifact/@openai/codex/package.json',
 platformMetadata:'/t1294-locked-artifact/platform/package.json',binary:'/t1294-locked-artifact/codex',
 requireInputs:[] as string[],resolveInputs:[] as string[],
 supportsProbe:vi.fn(),direct:vi.fn(),finishProbe:vi.fn(),
 readFile:vi.fn(),realpath:vi.fn(),access:vi.fn(),execFile:vi.fn(),mkdtemp:vi.fn(),rm:vi.fn(),
}));
vi.mock('./codex-direct-check',()=>({supportsDirectCheck:fixture.supportsProbe,startDirectCheck:fixture.direct}));
vi.mock('node:module',async original=>{
 const actual=await original<typeof import('node:module')>();
 return {...actual,createRequire:(file:string)=>{
  fixture.requireInputs.push(String(file));
  return {resolve:(specifier:string)=>{
   fixture.resolveInputs.push(specifier);
   if(specifier==='@openai/codex/package.json')return fixture.artifactMetadata;
   if(specifier===`@openai/codex-${process.platform}-${process.arch}/package.json`)return fixture.platformMetadata;
   throw Error('不允许解析其它 artifact: '+specifier);
  }};
 }};
});
vi.mock('node:fs/promises',async original=>({...await original<typeof import('node:fs/promises')>(),readFile:fixture.readFile,realpath:fixture.realpath,access:fixture.access,mkdtemp:fixture.mkdtemp,rm:fixture.rm}));
vi.mock('node:child_process',async original=>({...await original<typeof import('node:child_process')>(),execFile:fixture.execFile}));
vi.mock('./codex-app-server-protocol',async original=>{
 const actual=await original<typeof import('./codex-app-server-protocol')>();
 return {...actual,CodexRpcSession:class{
  readonly record:SessionRecord;
  constructor(binary:string,args:string[],options:SessionRecord['options']){
   this.record={binary,args,options,requests:[],initialized:vi.fn(),close:vi.fn(async()=>{})};fixture.sessions.push(this.record);
  }
  initialized(){this.record.initialized();}
  close(){return this.record.close();}
  async request(method:string,params:unknown,timeout?:number){
   this.record.requests.push({method,params,timeout});
   const override=fixture.overrides.find(value=>value.method===method&&value.session===fixture.sessions.indexOf(this.record));
   if(override){override.before?.();if(Object.hasOwn(override,'error'))throw override.error;return override.value;}
   if(method==='initialize')return {};
   if(method==='config/read')return fixture.sessions.indexOf(this.record)===0?fixture.firstConfig:fixture.secondConfig;
   if(method==='account/read'){
    const step=fixture.steps[fixture.accountIndex++];if(!step)throw Error('不允许第三次账户读取');
    step.before?.();if(Object.hasOwn(step,'error'))throw step.error;return step.value;
   }
   if(method==='modelProvider/capabilities/read')return fixture.capabilities;
   if(method==='model/list')return fixture.models;
   throw Error('本测试禁止其它协议方法: '+method);
  }
 }};
});
import {CODEX_RUNTIME_VERSION,CodexHostError,createControlledCodexSession,createCodexStatusProbe} from './codex-app-server';

// 明确的 0.159.3 配置响应夹具；原 factory 仍执行完整配置校验。
function configuration(image=false){return {config:{web_search:'disabled',mcp_servers:{'fixture-mcp':{enabled:false}},features:{
 apps:false,plugins:false,hooks:false,multi_agent:false,multi_agent_v2:false,image_generation:image,
 browser_use:false,computer_use:false,code_mode:image?{enabled:false,direct_only_tool_namespaces:['image_gen']}:false,
 code_mode_host:false,tool_suggest:false,shell_tool:false,unified_exec:false,view_image:false,
 skill_search:false,skill_mcp_dependency_install:false,omit_app_server_notification_media:false,
}}};}
const account={account:{type:'chatgpt',planType:'plus'},requiresOpenaiAuth:true};
const internal=()=>new CodexHostError('CODEX_RPC_REJECTED',{rpcMethod:'account/read',rpcCode:-32603});
function session(index=1){const value=fixture.sessions[index];if(!value)throw Error('缺少原会话 '+index);return value;}
const requests=(index=1)=>fixture.sessions[index]?.requests??[];
const reads=()=>requests().filter(r=>r.method==='account/read');
function assertFactoryBoundary(controller:AbortController){
 expect(fixture.sessions).toHaveLength(2);
 expect(fixture.sessions.every(s=>s.binary===fixture.binary&&s.options.signal===controller.signal)).toBe(true);
 expect(session(0).options).toEqual({cwd:'/t1294-owned-workspace',env:{HOME:'/t1294-owned-home',PATH:'/t1294-owned-path'},signal:controller.signal});
 expect(session(0).requests.map(r=>r.method)).toEqual(['initialize','config/read']);
 expect(fixture.sessions.every(s=>s.initialized.mock.calls.length===1)).toBe(true);
 expect(session(0).close).toHaveBeenCalledTimes(1);
 expect(session().args).toContain('mcp_servers={"fixture-mcp"={enabled=false}}');
 expect(session().args).toContain('web_search="disabled"');
 expect(requests().slice(0,2)).toEqual([
  {method:'initialize',params:{clientInfo:{name:'creatoros',title:'CreatorOS',version:'1'},capabilities:{experimentalApi:true}},timeout:undefined},
  {method:'config/read',params:{includeLayers:false,cwd:'/t1294-owned-workspace'},timeout:undefined},
 ]);
 expect(fixture.resolveInputs).toEqual(['@openai/codex/package.json',`@openai/codex-${process.platform}-${process.arch}/package.json`]);
 expect(fixture.readFile).toHaveBeenCalledExactlyOnceWith(fixture.artifactMetadata,'utf8');
 expect(fixture.realpath).toHaveBeenCalledTimes(1);expect(fixture.access).toHaveBeenCalledExactlyOnceWith(fixture.binary,process.platform==='win32'?constants.F_OK:constants.X_OK);
 expect(fixture.execFile).toHaveBeenCalledTimes(1);
 expect(fixture.execFile.mock.calls[0]!.slice(0,2)).toEqual([fixture.binary,['--version']]);
 expect(fixture.execFile.mock.calls[0]![2]).toMatchObject({timeout:120000,maxBuffer:4096});
 expect(fixture.sessions.flatMap(s=>s.requests).every(r=>!['thread/start','turn/start'].includes(r.method))).toBe(true);
}
const create=(c:AbortController,image=false)=>createControlledCodexSession('/t1294-owned-workspace',c.signal,{HOME:'/t1294-owned-home',PATH:'/t1294-owned-path'},image);
beforeEach(()=>{
 vi.clearAllMocks();fixture.sessions=[];fixture.steps=[{value:account}];fixture.accountIndex=0;fixture.requireInputs=[];fixture.resolveInputs=[];fixture.overrides=[];
 fixture.firstConfig={config:{mcp_servers:{'fixture-mcp':{enabled:true}}}};
 fixture.secondConfig=configuration();fixture.capabilities={imageGeneration:true,namespaceTools:true};fixture.models={data:[{isDefault:true,inputModalities:['text','image']}]};
 fixture.readFile.mockImplementation(async(file:string)=>{expect(file).toBe(fixture.artifactMetadata);return JSON.stringify({version:'0.159.3'});});
 fixture.realpath.mockImplementation(async(file:string)=>{expect(file.replaceAll('\\','/')).toMatch(/vendor\/.+\/bin\/codex(?:\.exe)?$/);return fixture.binary;});
 fixture.access.mockResolvedValue(undefined);
 fixture.execFile.mockImplementation((...args:unknown[])=>{const callback=args[3] as (error:Error|null,stdout:string,stderr:string)=>void;callback(null,'codex-cli 0.159.3\n','');});
});

describe('T1513 提前禁用工具不沿用上次授权或减弱本次校验',()=>{
 let home:string;
 const open=(c=new AbortController())=>createControlledCodexSession('/fixture',c.signal,{CODEX_HOME:home});
 const calls=(method:string)=>fixture.sessions.flatMap(s=>s.requests).filter(r=>r.method===method);
 const rejected=(rpcMethod:string)=>new CodexHostError('CODEX_RPC_REJECTED',{rpcMethod,rpcCode:-32602});
 function settings(enabled:boolean,source='user'){
  const raw=configuration();
  raw.config.mcp_servers['fixture-mcp'].enabled=enabled;
  return {...raw,origins:{
   'mcp_servers.fixture-mcp.url':{name:{type:source,file:join(home,'config.toml')}},
   'mcp_servers.fixture-mcp.enabled':{name:{type:enabled?source:'sessionFlags',file:join(home,'config.toml')}},
  }};
 }
 beforeEach(()=>{
  home=mkdtempSync(join(tmpdir(),'creatoros-mcp-'));
  writeFileSync(join(home,'config.toml'),'# fixture');
  fixture.firstConfig=settings(true);
  fixture.secondConfig=settings(false);
 });
 afterEach(()=>rmSync(home,{recursive:true,force:true}));
 describe('T1514 全新文字会话的慢连接复核',()=>{
  let now=0;
  const flag='features.system_proxy_fallback=false';
  const fresh=(env:NodeJS.ProcessEnv={},c=new AbortController())=>
   createControlledCodexSession('/fixture',c.signal,{CODEX_HOME:home,...env},false,true,false,'fresh-text');
  const close=async(env:NodeJS.ProcessEnv={})=>{const s=await fresh(env);await s.rpc.close();return s;};
  const routing={accountRoutingOverride:'NO_CONSTRAINT',backendOrigin:'https://chatgpt.com',chatgptAccountId:'fixture'};
  const sample=(ms:number,plan='plus')=>({before:()=>{now+=ms;},value:{...account,account:{...account.account,email:null,planType:plan},workspaceRouting:routing}});
  function text(enabled:boolean,applied=false){
   const raw=settings(enabled);
   Object.assign(raw.config.features,{code_mode:{enabled:false,direct_only_tool_namespaces:['functions']}});
   if(applied){
    Object.assign(raw.config.features,{system_proxy_fallback:false});
    Object.assign(raw.origins,{'features.system_proxy_fallback':{name:{type:'sessionFlags'}}});
   }
   return raw;
  }
  const used=()=>fixture.sessions.filter(s=>s.args.includes(flag)).length;
  const appliedAt=(index=3)=>fixture.overrides.push({session:index,method:'config/read',value:text(false,true)});
  beforeEach(()=>{
   now=100;vi.spyOn(performance,'now').mockImplementation(()=>now);
   fixture.supportsProbe.mockReturnValue(true);
   fixture.direct.mockReturnValue({finish:fixture.finishProbe});
   fixture.finishProbe.mockReturnValue(true);
   fixture.firstConfig=text(true);fixture.secondConfig=text(false);
   fixture.steps=[sample(9000),sample(5100),sample(200)];
  });
  afterEach(()=>{vi.restoreAllMocks();});
  it('默认发现慢读取，第二次先带完整名单按默认配置启动，直连才再启一次并核对当前账号',async()=>{
   await close();expect(fixture.direct).not.toHaveBeenCalled();
   appliedAt();await close();
   expect(fixture.sessions).toHaveLength(4);
   expect(fixture.direct).toHaveBeenCalledOnce();expect(fixture.finishProbe).toHaveBeenCalledOnce();
   expect(session(2).args).toContain('mcp_servers={"fixture-mcp"={enabled=false}}');
   expect(session(3).args).toEqual([...session(2).args,'-c',flag]);
   expect(session(2).close.mock.invocationCallOrder[0]).toBeLessThan(session(3).initialized.mock.invocationCallOrder[0]!);
   expect(requests(2).map(r=>r.method)).toEqual(['initialize','config/read']);
   expect(requests(3).map(r=>r.method)).toEqual(['initialize','config/read','account/read']);
   expect(fixture.sessions.every(s=>s.close.mock.calls.length===1)).toBe(true);
   expect(calls('account/read')).toHaveLength(2);expect(calls('turn/start')).toHaveLength(0);
  });
  it.each(['短等待','过期','不确定','已切换到组织','未登录','未确认工作区','检测未完成','无MCP','本机代理','代理标记'])('保持原流程 %s',async mode=>{
   if(mode==='短等待')fixture.steps[0]=sample(25);
   if(mode==='已切换到组织')fixture.steps[0]=sample(9000,'enterprise');
   if(mode==='不确定')fixture.steps[0]=sample(9000,'unknown');
   if(mode==='未登录')fixture.steps[0]={before:()=>{now+=9000},value:{account:null,requiresOpenaiAuth:true}};
   if(mode==='未确认工作区')fixture.steps[0]={before:()=>{now+=9000},value:account};
   if(mode==='无MCP'){
    const cfg=text(false);Object.assign(cfg.config,{mcp_servers:{}});Object.assign(cfg,{origins:{}});
    fixture.firstConfig=fixture.secondConfig=cfg;
   }
   await close();
   if(mode==='过期')now+=600_000;
   if(mode==='检测未完成')fixture.finishProbe.mockReturnValueOnce(false);
   await close(mode==='本机代理'?{HTTPS_PROXY:'http://proxy.invalid'}:mode==='代理标记'?{CREATOROS_CODEX_PROXY_ENV:'1'}:{});
   expect(used()).toBe(0);
   expect(fixture.sessions).toHaveLength(mode==='无MCP'?2:3);
   expect(calls('account/read')).toHaveLength(2);
  });
  it.each(['system_proxy_fallback','respect_system_proxy','chatgpt_base_url','model_provider','openai_base_url','profile','额外来源','未知来源'])('显式配置和额外来源始终优先 %s',async field=>{
   await close();const raw=text(false);
   if(field.endsWith('来源'))Object.assign(raw.origins,{network:{name:{type:field==='额外来源'?'system':'unknown'}}});
   else if(field.includes('proxy'))Object.assign(raw.config.features,{[field]:false});
   else Object.assign(raw.config,{[field]:'custom'});
   fixture.secondConfig=raw;
   await close();expect(used()).toBe(0);expect(fixture.sessions).toHaveLength(3);
  });
  it.each([
   {workspaceRouting:'unexpected'}, {workspaceRouting:[]}, {workspaceRouting:{}},
   {workspaceRouting:{...routing,backendOrigin:'https://example.invalid'}},
   {workspaceRouting:{...routing,accountRoutingOverride:'us'}},
   {workspaceRouting:{...routing,chatgptAccountId:' '}},
   {requiresOpenaiAuth:false}, {requiresOpenaiAuth:undefined}, {account:{type:'chatgpt',planType:'plus'}},
  ])('个人登录和工作区未完整确认，不启动检查 %#',async invalid=>{
   const step=sample(9100);
   fixture.steps[0]={...step,value:{...step.value,...invalid}};
   await close();await close();
   expect(fixture.direct).not.toHaveBeenCalled();expect(calls('account/read')).toHaveLength(2);
  });
  it.each(['profiles','model_providers','modelProviders','另一份配置','缺文件名','缺少检测能力'])('不确定的连接条件不尝试变更 %s',async field=>{
   const raw=text(false);
   if(field==='缺少检测能力')fixture.supportsProbe.mockReturnValue(false);
   else if(field==='另一份配置'||field==='缺文件名')
    Object.assign(raw.origins,{other:{name:{type:'user',file:field==='另一份配置'?join(home,'other.toml'):undefined}}});
   else Object.assign(raw.config,{[field]:[]});
   fixture.secondConfig=raw;
   await close();await close();
   expect(fixture.direct).not.toHaveBeenCalled();expect(used()).toBe(0);
  });
  it('配置参数被拒绝时等待原进程回收完成再恢复',async()=>{
   await close();
   let release!:()=>void,closing!:()=>void;
   const ready=new Promise<void>(resolve=>{closing=resolve;});
   const pending=new Promise<void>(resolve=>{release=resolve;});
   fixture.overrides.push({method:'config/read',session:3,error:rejected('config/read'),before:()=>{
    session(3).close.mockImplementation(async()=>{closing();await pending;});
   }});
   const retry=close();
   try{
    await ready;
    await new Promise<void>(resolve=>setImmediate(resolve));
    expect(fixture.sessions).toHaveLength(4);expect(calls('account/read')).toHaveLength(1);
   }finally{release();await retry;}
   expect(fixture.sessions).toHaveLength(5);expect(session(4).args).toEqual(session(2).args);
  });
  it.each(['initialize','config/read'])('仅参数被 %s 明确拒绝，恢复一次默认策略，下一轮不再提速',async method=>{
   await close();fixture.overrides.push({method,session:3,error:rejected(method)});
   await close();expect(used()).toBe(1);
   expect(session(4).args).toEqual(session(2).args);
   await close();expect(used()).toBe(1);expect(calls('account/read')).toHaveLength(3);
   expect(fixture.sessions.every(s=>s.close.mock.calls.length===1)).toBe(true);
  });
  it('读取失败只在同进程重读一次，停止沿用加速条件',async()=>{
   await close();appliedAt();fixture.steps.splice(1,0,{error:internal()});
   await close();await close();
   expect(used()).toBe(1);expect(fixture.sessions).toHaveLength(5);
   expect(requests(3).filter(r=>r.method==='account/read')).toHaveLength(2);
  });
  it('切换为托管账号后不继续沿用慢读取提示',async()=>{
   await close();appliedAt();fixture.steps[1]=sample(9000,'business');
   await close();await close();expect(used()).toBe(1);expect(fixture.sessions).toHaveLength(5);
  });
  it('账号明确拒绝时释放进程，不回退或重启',async()=>{
   await close();appliedAt();fixture.steps[1]={error:rejected('account/read')};
   await expect(fresh()).rejects.toMatchObject({rpcMethod:'account/read'});
   expect(fixture.sessions).toHaveLength(4);expect(used()).toBe(1);
   expect(calls('account/read')).toHaveLength(2);expect(session(3).close).toHaveBeenCalledOnce();
  });
  it('检测期间取消，回收检查和初始进程',async()=>{
   await close();const c=new AbortController();
   fixture.overrides.push({session:2,method:'config/read',value:text(false),before:()=>c.abort()});
   await expect(fresh({},c)).rejects.toMatchObject({name:'AbortError'});
   expect(fixture.finishProbe).toHaveBeenCalledOnce();
   expect(session(2).close).toHaveBeenCalledOnce();expect(used()).toBe(0);expect(calls('account/read')).toHaveLength(1);
  });
  it.each(['权限变化','文件变化','来源变化','用户层变更'])('二次进程重新核验 %s，问题进程不能读取账号',async mode=>{
   await close();const raw=text(false,true);
   if(mode==='权限变化')raw.config.features.shell_tool=true;
   if(mode==='来源变化')Object.assign(raw.origins,{'features.system_proxy_fallback':{name:{type:'user'}}});
   if(mode==='用户层变更')Object.assign(raw.origins,{'mcp_servers.fixture-mcp.url':{name:{type:'project'}}});
   fixture.overrides.push({session:3,method:'config/read',value:raw,before:()=>{
    if(mode==='文件变化')writeFileSync(join(home,'config.toml'),'# different config');
   }});
   await expect(fresh()).rejects.toBeInstanceOf(CodexHostError);
   expect(used()).toBe(1);expect(calls('account/read')).toHaveLength(1);expect(session(3).close).toHaveBeenCalledOnce();
  });
 });
 async function learn(){
  const current=await open();
  expect(current.authenticated).toBe(true);
  await current.rpc.close();
  expect(fixture.sessions).toHaveLength(2);
  fixture.steps.push({value:{account:null,requiresOpenaiAuth:true}});
 }
 it('命中禁用提示后退出登录，仍读取新进程的真实状态',async()=>{
  await learn();
  const owned=await open();
  expect(owned.loginStatus).toBe('unauthenticated');
  expect(fixture.sessions).toHaveLength(3);
  expect(session(2).args).toContain('mcp_servers={"fixture-mcp"={enabled=false}}');
  expect(requests(2).map(r=>r.method)).toEqual(['initialize','config/read','account/read']);
  expect(fixture.execFile).toHaveBeenCalledTimes(2);
  await owned.rpc.close();
 });
 it.each(['project','unknown','sessionFlags'])('不从 %s 层学习名字',async source=>{
  fixture.firstConfig=settings(true,source);
  await learn();
  fixture.overrides=[{method:'config/read',session:2,value:settings(true)}];
  await (await open()).rpc.close();
  expect(fixture.sessions).toHaveLength(4);
  expect(session(2).args.some(v=>v.startsWith('mcp_servers='))).toBe(false);
 });
 it('命中后发现同名项目级覆盖，丢弃提示，重新按当次配置发现',async()=>{
  await learn();
  fixture.overrides=[
   {method:'config/read',session:2,value:settings(false,'project')},
   {method:'config/read',session:3,value:settings(true,'project')},
   {method:'config/read',session:4,value:settings(false,'project')},
  ];
  await (await open()).rpc.close();
  expect(fixture.sessions).toHaveLength(5);
  expect(session(2).close).toHaveBeenCalledTimes(1);
  expect(session(3).args.some(v=>v.startsWith('mcp_servers='))).toBe(false);
  expect(calls('account/read')).toHaveLength(2);
 });
 it('工作目录带来新服务时按新旧全名单关闭，未验证的进程不读账号',async()=>{
  await learn();
  function added(original:boolean,enabled:boolean){
   const raw=settings(original);
   Object.assign(raw.config.mcp_servers,{'extra':{enabled}});
   Object.assign(raw.origins,{'mcp_servers.extra.url':{name:{type:'project'}}});
   return raw;
  }
  fixture.overrides=[
   {method:'config/read',session:2,value:added(false,true)},
   {method:'config/read',session:3,value:added(true,true)},
   {method:'config/read',session:4,value:added(false,false)},
  ];
  const current=await open();
  expect(current.mcpNames).toEqual(['fixture-mcp','extra']);
  expect(session(4).args).toContain('mcp_servers={"fixture-mcp"={enabled=false},"extra"={enabled=false}}');
  expect(fixture.sessions.slice(2,4).every(s=>s.close.mock.calls.length===1&&
   s.requests.every(r=>r.method!=='account/read'))).toBe(true);
  expect(calls('account/read')).toHaveLength(2);
  await current.rpc.close();
 });
 it('用户配置增删服务后不保留旧名单',async()=>{
  await learn();
  writeFileSync(join(home,'config.toml'),'# new version');
  fixture.overrides=[{method:'config/read',session:2,value:settings(true)}];
  const current=await open();
  expect(session(2).args.some(v=>v.startsWith('mcp_servers='))).toBe(false);
  expect(fixture.sessions).toHaveLength(4);
  await current.rpc.close();
 });
 it.each(['initialize','config/read'])('仅提示参数被 %s 明确拒绝可退回一次，不能重发账号或回合',async method=>{
  await learn();
  fixture.overrides=[
   {method,session:2,error:rejected(method)},
   {method:'config/read',session:3,value:settings(true)},
  ];
  await (await open()).rpc.close();
  expect(fixture.sessions).toHaveLength(5);
  expect(session(2).close).toHaveBeenCalledTimes(1);
  expect(session(3).args.some(v=>v.startsWith('mcp_servers='))).toBe(false);
  expect(calls('account/read')).toHaveLength(2);
  expect(calls('turn/start')).toHaveLength(0);
 });
 it.each(['permission','timeout','abort','account'] as const)('命中后 %s 不另启进程或扩大重试',async mode=>{
  await learn();
  const c=new AbortController();
  if(mode==='permission')fixture.secondConfig=settings(true);
  if(mode==='timeout')fixture.overrides=[{method:'initialize',session:2,error:new CodexHostError('CODEX_RPC_TIMEOUT')}];
  if(mode==='abort')fixture.overrides=[{method:'config/read',session:2,error:rejected('config/read'),before:()=>c.abort()}];
  if(mode==='account')fixture.steps=[{value:account},{error:internal()},{error:internal()}];
  const failure={permission:'CODEX_CAPABILITY_UNVERIFIED',timeout:'CODEX_RPC_TIMEOUT',abort:'',account:'CODEX_RPC_REJECTED'};
  await expect(open(c)).rejects.toMatchObject(mode==='abort'?{name:'AbortError'}:{code:failure[mode]});
  expect(fixture.sessions).toHaveLength(3);
  expect(session(2).close).toHaveBeenCalledTimes(1);
  expect(requests(2).filter(x=>x.method==='account/read')).toHaveLength(mode==='account'?2:0);
 });
});

describe('T1507 只读状态复用同一次已验证的账号和模型读取',()=>{
 const probe=(controller=new AbortController())=>createCodexStatusProbe('/t1294-owned-workspace',controller.signal,{HOME:'/t1294-owned-home',PATH:'/t1294-owned-path'});
 const status=async(controller?:AbortController)=>{
  const owned=await probe(controller);
  try{return await owned.read();}finally{await owned.close();}
 };
 const model={id:'default-id',isDefault:true,inputModalities:['text','image']};
 beforeEach(()=>{
  fixture.secondConfig=configuration(true);
  fixture.models={data:[{id:'original',inputModalities:['text']},model]};
 });
 it('状态 IPC 每次只核验一次随包版本，安装状态与建目录顺序不变，执行会话仍独立核验',async()=>{
  const send=vi.fn();
  let receive!:(message:unknown)=>Promise<void>;
  vi.stubGlobal('process',Object.create(process,{
   connected:{value:true},send:{value:send},
   on:{value:(event:string,listener:typeof receive)=>{if(event==='message')receive=listener;}},
  }));
  try{
   await import('./codex-status-entry');
   expect(send).toHaveBeenCalledExactlyOnceWith({type:'ready'});
   const check=async(requestId:string,value:Record<string,unknown>)=>{
    await receive({type:'status',requestId,deadlineAt:Date.now()+120000});
    expect(send).toHaveBeenLastCalledWith({type:'result',requestId,value:expect.objectContaining(value)});
   };
   fixture.mkdtemp.mockResolvedValueOnce('/t1507-owned-probe');
   fixture.firstConfig=configuration(true);
   await check('ok',{installed:true,version:CODEX_RUNTIME_VERSION,available:true});
   expect(fixture.execFile).toHaveBeenCalledTimes(1);
   expect(fixture.execFile.mock.invocationCallOrder[0]).toBeLessThan(fixture.mkdtemp.mock.invocationCallOrder[0]!);
   expect(fixture.rm).toHaveBeenCalledExactlyOnceWith('/t1507-owned-probe',{recursive:true,force:true});
   expect(session(0).options.cwd).toBe('/t1507-owned-probe');
   expect(session(0).close).toHaveBeenCalledOnce();
   fixture.execFile.mockImplementationOnce((...args:unknown[])=>{
    (args[3] as (error:null,stdout:string,stderr:string)=>void)(null,'codex-cli 0.0.0\n','');
   });
   await check('changed',{installed:false,version:null,available:false,errorCode:'CODEX_VERSION_UNSUPPORTED'});
   expect(fixture.mkdtemp).toHaveBeenCalledTimes(1);
   fixture.mkdtemp.mockRejectedValueOnce(new Error('directory unavailable'));
   await check('no-dir',{installed:true,version:CODEX_RUNTIME_VERSION,available:false,errorCode:'CODEX_STATUS_UNAVAILABLE'});
   expect(fixture.execFile).toHaveBeenCalledTimes(3);
   expect(fixture.rm).toHaveBeenCalledTimes(1);
   expect(fixture.sessions).toHaveLength(1);
   fixture.secondConfig=configuration(false);
   fixture.steps.push({value:account});
   const execution=await create(new AbortController());
   try{expect(fixture.execFile).toHaveBeenCalledTimes(4);}
   finally{await execution.rpc.close();}
  }finally{vi.unstubAllGlobals();}
 });
 it('同一个只读探针无可执行 RPC；只读一次账号、列表、图片能力，所有结果均无身份原文',async()=>{
  const c=new AbortController();
  fixture.steps=[{value:{account:{...account.account,email:'private@example.invalid'}}}];
  const owned=await probe(c);
  try{
   expect(Object.keys(owned).sort()).toEqual(['close','read']);
   const [first,second]=await Promise.all([owned.read(),owned.read()]);
   expect(first).toEqual(second);
   expect(first).toEqual({
    available:true,loginStatus:'authenticated',defaultModelId:'default-id',
    availableModels:[{id:'original',inputModalities:['text']},{id:'default-id',inputModalities:['text','image']}],
    capabilities:{text:true,imageUnderstanding:true,imageGeneration:true,imageEditing:'unverified'},
   });
   assertFactoryBoundary(c);
   expect(requests().map(row=>row.method)).toEqual(['initialize','config/read','account/read','model/list','modelProvider/capabilities/read']);
   expect(reads()[0]!.params).toEqual({refreshToken:false});
   expect(requests()[3]!.params).toEqual({includeHidden:false});
   expect(session().args).toContain('features.code_mode={enabled=false,direct_only_tool_namespaces=["image_gen"]}');
  }finally{await owned.close();}
  expect(session().close).toHaveBeenCalledTimes(1);
 });
 it.each([
  ['免费账号',{account:{type:'chatgpt',planType:'free'}},'authenticated','CODEX_IMAGE_CAPABILITY_UNAVAILABLE'],
  ['API Key',{account:{type:'apiKey'}},'authenticated','CODEX_IMAGE_CAPABILITY_UNAVAILABLE'],
  ['免登录',{account:null,requiresOpenaiAuth:false},'not-required','CODEX_LOGIN_REQUIRED'],
 ] as const)('%s 保留文本和读图，不能开启生成或重读账号',async(_name,response,loginStatus,imageErrorCode)=>{
  fixture.steps=[{value:response}];
  expect(await status()).toMatchObject({available:true,loginStatus,defaultModelId:model.id,capabilities:{text:true,imageUnderstanding:true,imageGeneration:false,imageEditing:'unverified',imageErrorCode}});
  expect(reads()).toHaveLength(1);expect(fixture.sessions).toHaveLength(2);
 });
 it('未登录不读模型或图片能力，也不触发第二次登录',async()=>{
  fixture.steps=[{value:{account:null,requiresOpenaiAuth:true}}];
  expect(await status()).toEqual({available:false,loginStatus:'unauthenticated',errorCode:'CODEX_LOGIN_REQUIRED',capabilities:{text:false,imageUnderstanding:false,imageGeneration:false,imageEditing:'unavailable',imageErrorCode:'CODEX_LOGIN_REQUIRED'}});
  expect(requests().map(row=>row.method)).toEqual(['initialize','config/read','account/read']);
 });
 it.each(['imageGeneration','namespaceTools','rpc','no-image','text-only-config'] as const)('图片 %s 不可用保留文本结果，不带入异常正文',async reason=>{
  if(reason==='rpc')fixture.overrides=[{session:1,method:'modelProvider/capabilities/read',error:new Error('provider secret')}];
  else if(reason==='no-image')fixture.models={data:[{...model,inputModalities:['text']}]};
  else if(reason==='text-only-config')fixture.secondConfig=configuration(false);
  else fixture.capabilities={imageGeneration:true,namespaceTools:true,[reason]:false};
  const result=await status();
  expect(result).toMatchObject({available:true,defaultModelId:model.id,capabilities:{text:true,imageUnderstanding:reason!=='no-image',imageGeneration:false,
   imageErrorCode:reason==='no-image'?'CODEX_IMAGE_MODEL_UNAVAILABLE':reason==='text-only-config'?'CODEX_CAPABILITY_UNVERIFIED':'CODEX_IMAGE_CAPABILITY_UNAVAILABLE'}});
  expect(JSON.stringify(result)).not.toContain('provider secret');
  expect(reads()).toHaveLength(1);expect(fixture.sessions).toHaveLength(2);expect(session().close).toHaveBeenCalledOnce();
 });
 function disabledImageWithNamespace(){
  const mixed=configuration(true);
  mixed.config.features.image_generation=false;
  return mixed;
 }
 it('仅图片被关闭但仍保留 image_gen 时，关闭原进程后只用重验通过的纯文本进程读账号',async()=>{
  fixture.firstConfig=disabledImageWithNamespace();
  fixture.secondConfig=configuration(false);
  expect(await status()).toMatchObject({available:true,defaultModelId:model.id,capabilities:{
   text:true,imageUnderstanding:true,imageGeneration:false,imageErrorCode:'CODEX_CAPABILITY_UNVERIFIED',
  }});
  expect(fixture.sessions).toHaveLength(2);
  expect(requests(0).map(r=>r.method)).toEqual(['initialize','config/read']);
  expect(session(0).close.mock.invocationCallOrder[0]).toBeLessThan(session(1).initialized.mock.invocationCallOrder[0]!);
  expect(session(1).args).toContain('features.image_generation=false');
  expect(session(1).args).toContain('features.code_mode=false');
  expect(requests(1).map(r=>r.method)).toEqual(['initialize','config/read','account/read','model/list']);
  expect(fixture.sessions.every(s=>s.close.mock.calls.length===1)).toBe(true);
  expect(fixture.execFile).toHaveBeenCalledTimes(1);
 });
 it.each(['namespace','shell','mcp','new-mcp','invalid-text','unknown-image'] as const)('图片配置异常且保留命名空间，%s 仍拒绝且不读账号',async mode=>{
  const mixed=disabledImageWithNamespace();
  if(mode==='unknown-image')Object.assign(mixed.config.features,{image_generation:'false'});
  if(mode==='namespace')Object.assign(mixed.config.features,{code_mode:{enabled:false,direct_only_tool_namespaces:['image_gen','functions']}});
  if(mode==='shell')mixed.config.features.shell_tool=true;
  if(mode==='mcp')mixed.config.mcp_servers['fixture-mcp'].enabled=true;
  if(mode==='new-mcp')Object.assign(mixed.config.mcp_servers,{'unexpected':{enabled:false}});
  if(mode==='invalid-text')fixture.firstConfig=mixed;
  fixture.secondConfig=mixed;
  await expect(status()).rejects.toMatchObject({code:mode==='new-mcp'?'CODEX_CONFIG_CHANGED':'CODEX_CAPABILITY_UNVERIFIED'});
  expect(fixture.sessions).toHaveLength(2);
  expect(fixture.sessions.every(s=>s.close.mock.calls.length===1&&s.requests.every(r=>r.method!=='account/read'))).toBe(true);
 });
 it.each([true,false])('执行进程 imageGeneration=%s 不能借用只读探针的纯文本重验',async image=>{
  fixture.firstConfig=disabledImageWithNamespace();
  await expect(create(new AbortController(),image)).rejects.toMatchObject({code:'CODEX_CAPABILITY_UNVERIFIED'});
  expect(fixture.sessions).toHaveLength(1);
  expect(requests(0).map(r=>r.method)).toEqual(['initialize','config/read']);
  expect(session(0).close).toHaveBeenCalledOnce();
 });
 it('不选取重复默认模型或折叠冻结身份，未知模态不写入状态',async()=>{
  fixture.models={data:[model,{...model,inputModalities:['text',123]},{id:'',isDefault:true}]};
  const result=await status();
  expect(result).not.toHaveProperty('defaultModelId');
  expect(result.availableModels).toEqual([{id:model.id,inputModalities:model.inputModalities},{id:model.id,inputModalities:['text']}]);
  expect(result.capabilities.imageUnderstanding).toBe(false);
 });
 it('读账号之前的配置明确拒绝，仅在关闭后重开原受控文本配置，保持同 RPC 恢复预算',async()=>{
  const error=new CodexHostError('CODEX_RPC_REJECTED',{rpcMethod:'config/read',rpcCode:-32602});
  // 明确模拟文本配置仍有启用的 MCP，验证必须再启动一次并按名禁用。
  fixture.overrides=[{session:0,method:'config/read',error},{session:1,method:'config/read',value:fixture.firstConfig}];
  fixture.secondConfig=configuration(false);
  fixture.steps=[{error:internal()},{value:account}];
  const result=await status();
  expect(result).toMatchObject({available:true,capabilities:{text:true,imageUnderstanding:true,imageGeneration:false,imageErrorCode:error.code}});
  expect(fixture.sessions).toHaveLength(3);
  expect(session(0).close.mock.invocationCallOrder[0]).toBeLessThan(session(1).initialized.mock.invocationCallOrder[0]!);
  expect(fixture.sessions.every(s=>s.close.mock.calls.length===1)).toBe(true);
  expect(session(2).args).toContain('features.image_generation=false');
  expect(session(2).args).toContain('mcp_servers={"fixture-mcp"={enabled=false}}');
  const attempts=fixture.sessions.flatMap(s=>s.requests.filter(r=>r.method==='account/read'));
  expect(attempts).toHaveLength(2);expect(attempts[0]!.params).toBe(attempts[1]!.params);
  expect(requests(2).map(r=>r.method)).toEqual(['initialize','config/read','account/read','account/read','model/list']);
  expect(fixture.execFile).toHaveBeenCalledTimes(1);
 });
 it.each(['untrusted','changed','cancel','cleanup','timeout'] as const)('配置 %s 不触发回退或读账号',async mode=>{
  const c=new AbortController(),bad=configuration(true);
  if(mode==='untrusted')bad.config.mcp_servers['fixture-mcp'].enabled=true;
  else if(mode==='changed')Object.assign(bad.config.mcp_servers,{'new':{enabled:false}});
  else fixture.overrides=[{session:1,method:'config/read',error:new CodexHostError(mode==='timeout'?'CODEX_RPC_TIMEOUT':'CODEX_RPC_REJECTED',{rpcMethod:'config/read',rpcCode:-32602}),before:()=>{
   if(mode==='cancel')c.abort();
   if(mode==='cleanup')session(1).close.mockRejectedValueOnce(new Error('close failed'));
  }}];
  fixture.secondConfig=bad;
  await expect(status(c)).rejects.toThrow();
  expect(fixture.sessions).toHaveLength(2);expect(reads()).toHaveLength(0);
 });
 it.each(['account','account-twice','models','cancel-caps'] as const)('账号阶段及之后 %s 不重启、不误报文本成功',async mode=>{
  const c=new AbortController();
  const denied=new CodexHostError('CODEX_RPC_REJECTED',{rpcMethod:mode==='models'?'model/list':'account/read',rpcCode:-32602});
  if(mode==='account')fixture.steps=[{error:denied}];
  if(mode==='account-twice')fixture.steps=[{error:internal()},{error:denied}];
  if(mode==='models')fixture.overrides=[{session:1,method:'model/list',error:denied}];
  if(mode==='cancel-caps')fixture.overrides=[{session:1,method:'modelProvider/capabilities/read',before:()=>c.abort(denied),error:denied}];
  await expect(status(c)).rejects.toBe(denied);
  expect(fixture.sessions).toHaveLength(2);expect(reads()).toHaveLength(mode==='account-twice'?2:1);expect(session().close).toHaveBeenCalledOnce();
 });
});

describe('T1294 原 factory 的 account/read 单次有限恢复（全 stub，无 CLI/网络）',()=>{
 it('MCP 全部显式关闭时只启动一次，仍保留线程级核验名单',async()=>{
  fixture.firstConfig=configuration();
  const result=await create(new AbortController());
  try{
   expect(fixture.sessions).toHaveLength(1);
   expect(result).toMatchObject({authenticated:true,mcpNames:['fixture-mcp']});
   expect(requests(0).map(r=>r.method)).toEqual(['initialize','config/read','account/read']);
  }finally{await result.rpc.close();}
  expect(session(0).close).toHaveBeenCalledOnce();
 });
 it('MCP 已关闭但其余权限不合规仍拒绝，不发账号请求',async()=>{
  fixture.firstConfig={config:{...configuration().config,web_search:'enabled'}};
  await expect(create(new AbortController())).rejects.toMatchObject({code:'CODEX_CAPABILITY_UNVERIFIED'});
  expect(reads()).toHaveLength(0);
  expect(session(0).close).toHaveBeenCalledOnce();
 });
 it('版本验证中已取消时不拉起 app-server',async()=>{
  const controller=new AbortController();
  fixture.execFile.mockImplementationOnce((...args:unknown[])=>{
   controller.abort();
   (args[3] as (error:Error|null,stdout:string,stderr:string)=>void)(null,'codex-cli 0.159.3\n','');
  });
  await expect(create(controller)).rejects.toMatchObject({name:'AbortError'});
  expect(fixture.sessions).toHaveLength(0);
 });
 it('未配置 MCP 时在同一受控进程校验所有开关和账号，不另启进程',async()=>{
  fixture.firstConfig={config:{...configuration().config,mcp_servers:{}}};
  const result=await create(new AbortController());
  try{
   expect(fixture.sessions).toHaveLength(1);
   expect(result).toMatchObject({authenticated:true,mcpNames:[],defaultModelEndpoint:true});
   expect(requests(0).map(r=>r.method)).toEqual(['initialize','config/read','account/read']);
   expect(session(0).close).not.toHaveBeenCalled();
  }finally{await result.rpc.close();}
  expect(session(0).close).toHaveBeenCalledTimes(1);
 });
 it('自定义端点不借用官方模型能力，不回传地址',async()=>{
  fixture.firstConfig={config:{...configuration().config,mcp_servers:{},openai_base_url:'https://fixture.invalid/v1'}};
  const result=await create(new AbortController());
  try{
   expect(result).toMatchObject({authenticated:true,defaultModelEndpoint:false});
   expect(JSON.stringify({...result,rpc:undefined})).not.toContain('fixture.invalid');
  }finally{await result.rpc.close();}
 });
 it('无 MCP 但权限配置不可信时仍须拒绝，关闭后不读取账号',async()=>{
  fixture.firstConfig={config:{...configuration().config,mcp_servers:{},web_search:'enabled'}};
  await expect(create(new AbortController())).rejects.toMatchObject({code:'CODEX_CAPABILITY_UNVERIFIED'});
  expect(fixture.sessions).toHaveLength(1);
  expect(requests(0).map(r=>r.method)).toEqual(['initialize','config/read']);
  expect(session(0).close).toHaveBeenCalledTimes(1);
 });
 it('首次成功只读一次，保持原两个会话、配置/MCP、版本/权限路径及正常close',async()=>{
  const c=new AbortController();const result=await create(c);
  try{expect(CODEX_RUNTIME_VERSION).toBe('0.159.3');expect(result).toMatchObject({authenticated:true,loginStatus:'authenticated',mcpNames:['fixture-mcp']});
   expect(reads()).toEqual([{method:'account/read',params:{refreshToken:false},timeout:undefined}]);assertFactoryBoundary(c);
   expect(session().close).not.toHaveBeenCalled();
  }finally{await result.rpc.close();}
  expect(session().close).toHaveBeenCalledTimes(1);
 });
 it('只有精确typed内部拒绝才在原RPC原params重读一次，第二真实response决定身份',async()=>{
  const c=new AbortController();fixture.steps=[{error:internal()},{value:account}];
  const result=await create(c);try{
   expect(result.authenticated).toBe(true);assertFactoryBoundary(c);expect(reads()).toHaveLength(2);
   expect(reads()[0]!.params).toEqual({refreshToken:false});expect(reads()[1]!.params).toBe(reads()[0]!.params);
   expect(requests().map(r=>r.method)).toEqual(['initialize','config/read','account/read','account/read']);
  }finally{await result.rpc.close();}
  expect(session().close).toHaveBeenCalledTimes(1);
 });
 it.each(['普通Error','同精确内部拒绝'])('第二次%s原对象抛出，无第三次/新会话，原RPC正常关闭',async kind=>{
  const c=new AbortController(),second=kind==='普通Error'?new Error('fixture-second-read'):internal();fixture.steps=[{error:internal()},{error:second}];
  await expect(create(c)).rejects.toBe(second);assertFactoryBoundary(c);expect(reads()).toHaveLength(2);expect(session().close).toHaveBeenCalledTimes(1);
 });
 const negatives:Array<[string,()=>unknown]>=[
  ['普通Error',()=>new Error('fixture-untyped')],
  ['同字段普通对象',()=>({code:'CODEX_RPC_REJECTED',rpcMethod:'account/read',rpcCode:-32603})],
  ['RPC timeout',()=>new CodexHostError('CODEX_RPC_TIMEOUT',{rpcMethod:'account/read',rpcCode:-32603})],
  ['明确登录拒绝',()=>new CodexHostError('CODEX_LOGIN_REQUIRED',{rpcMethod:'account/read',rpcCode:-32603})],
  ['其它method',()=>new CodexHostError('CODEX_RPC_REJECTED',{rpcMethod:'config/read',rpcCode:-32603})],
  ['其它上游code',()=>new CodexHostError('CODEX_RPC_REJECTED',{rpcMethod:'account/read',rpcCode:-32602})],
  ['缺method/code',()=>new CodexHostError('CODEX_RPC_REJECTED')],
  ['缺code',()=>new CodexHostError('CODEX_RPC_REJECTED',{rpcMethod:'account/read',rpcCode:undefined})],
  ['缺method但有code',()=>Object.assign(new CodexHostError('CODEX_RPC_REJECTED'),{rpcCode:-32603})],
 ];
 it.each(negatives)('%s不重读、不越过原错误',async(_name,errorFor)=>{
  const c=new AbortController(),error=errorFor();fixture.steps=[{error},{value:account}];
  await expect(create(c)).rejects.toBe(error);assertFactoryBoundary(c);expect(reads()).toHaveLength(1);expect(session().close).toHaveBeenCalledTimes(1);
 });
 it('首次精确拒绝时原signal已取消：抛原取消原因，只读一次并close',async()=>{
  const c=new AbortController(),cancel=new DOMException('fixture-cancelled','AbortError');fixture.steps=[{error:internal(),before:()=>c.abort(cancel)},{value:account}];
  await expect(create(c)).rejects.toBe(cancel);assertFactoryBoundary(c);expect(reads()).toHaveLength(1);expect(session().close).toHaveBeenCalledTimes(1);
 });
 it('第二次真实未登录响应保持unauthenticated；不拿第一次失败伪造ready',async()=>{
  const c=new AbortController();fixture.steps=[{error:internal()},{value:{account:null,requiresOpenaiAuth:true}}];
  const result=await create(c);try{expect(result).toMatchObject({authenticated:false,loginStatus:'unauthenticated'});assertFactoryBoundary(c);expect(reads()).toHaveLength(2);}finally{await result.rpc.close();}
 });
 it('原无需认证响应仍保not-required，非重读成功猜登录',async()=>{
  const c=new AbortController();fixture.steps=[{value:{account:null,requiresOpenaiAuth:false}}];const result=await create(c);
  try{expect(result).toMatchObject({authenticated:true,loginStatus:'not-required'});expect(reads()).toHaveLength(1);}finally{await result.rpc.close();}
 });
 it('图片精确重读成功后仍执行原capabilities与真实default image模型校验',async()=>{
  const c=new AbortController();fixture.secondConfig=configuration(true);fixture.steps=[{error:internal()},{value:account}];
  const result=await create(c,true);try{assertFactoryBoundary(c);expect(result.authenticated).toBe(true);
   expect(requests().map(r=>r.method)).toEqual(['initialize','config/read','account/read','account/read','modelProvider/capabilities/read','model/list']);
   expect(session().args).toContain('features.image_generation=true');
   expect(session().args).toContain('features.code_mode={enabled=false,direct_only_tool_namespaces=["image_gen"]}');
  }finally{await result.rpc.close();}
 });
 it.each([
  ['未登录',{account:null,requiresOpenaiAuth:true},'CODEX_LOGIN_REQUIRED'],
  ['free',{account:{type:'chatgpt',planType:'free'}},'CODEX_IMAGE_CAPABILITY_UNAVAILABLE'],
  ['非chatgpt',{account:{type:'apiKey'}},'CODEX_IMAGE_CAPABILITY_UNAVAILABLE'],
 ] as const)('重读后图片%s仍拒绝',async(_name,response,code)=>{
  const c=new AbortController();fixture.secondConfig=configuration(true);fixture.steps=[{error:internal()},{value:response}];
  await expect(create(c,true)).rejects.toMatchObject({code});expect(reads()).toHaveLength(2);expect(fixture.sessions).toHaveLength(2);expect(session().close).toHaveBeenCalledTimes(1);
 });
 it.each(['imageGeneration','namespaceTools'])('重读后图片能力%s缺失仍拒绝',async key=>{
  const c=new AbortController();fixture.secondConfig=configuration(true);fixture.capabilities={imageGeneration:true,namespaceTools:true,[key]:false};fixture.steps=[{error:internal()},{value:account}];
  await expect(create(c,true)).rejects.toMatchObject({code:'CODEX_IMAGE_CAPABILITY_UNAVAILABLE'});expect(reads()).toHaveLength(2);expect(requests().some(r=>r.method==='model/list')).toBe(false);expect(session().close).toHaveBeenCalledTimes(1);
 });
 it('重读后default模型不支持image仍拒绝',async()=>{
  const c=new AbortController();fixture.secondConfig=configuration(true);fixture.models={data:[{isDefault:true,inputModalities:['text']}]};fixture.steps=[{error:internal()},{value:account}];
  await expect(create(c,true)).rejects.toMatchObject({code:'CODEX_IMAGE_MODEL_UNAVAILABLE'});expect(reads()).toHaveLength(2);expect(session().close).toHaveBeenCalledTimes(1);
 });
 it.each(['web_search','notification','mcp-enabled','unexpected-mcp','dangerous-feature','image-namespace'])('原%s配置边界仍在account/read前拒绝',async fault=>{
  const c=new AbortController(),config=configuration(fault==='image-namespace');
  if(fault==='web_search')config.config.web_search='enabled';
  if(fault==='notification')config.config.features.omit_app_server_notification_media=true;
  if(fault==='mcp-enabled')config.config.mcp_servers['fixture-mcp'].enabled=true;
  if(fault==='unexpected-mcp')Object.assign(config.config.mcp_servers,{'unexpected':{enabled:false}});
  if(fault==='dangerous-feature')config.config.features.shell_tool=true;
  if(fault==='image-namespace')config.config.features.code_mode={enabled:false,direct_only_tool_namespaces:['untrusted']};
  fixture.secondConfig=config;
  await expect(create(c,fault==='image-namespace')).rejects.toMatchObject({code:fault==='unexpected-mcp'?'CODEX_CONFIG_CHANGED':'CODEX_CAPABILITY_UNVERIFIED'});
  expect(reads()).toHaveLength(0);expect(fixture.sessions).toHaveLength(2);expect(session().close).toHaveBeenCalledTimes(1);
 });
});

it.each([false,true])('T1298 任务函数直连配置完整读回，图片=%s',async image=>{
 const c=new AbortController(),config=configuration(image);
 (config.config.features as any).code_mode={enabled:false,direct_only_tool_namespaces:[...(image?['image_gen']:[]),'functions']};fixture.secondConfig=config;
 const owned=await createControlledCodexSession('/t1294-owned-workspace',c.signal,{HOME:'/t1294-owned-home',PATH:'/t1294-owned-path'},image,true);
 try{expect(owned.authenticated).toBe(true);expect(session().args).toContain('features.code_mode_host=false');expect(session().args).toContain(`features.code_mode={enabled=false,direct_only_tool_namespaces=${JSON.stringify([...(image?['image_gen']:[]),'functions'])}}`);}finally{await owned.rpc.close();}
});
it.each([[],['functions','functions'],['functions','shell'],['image_gen','functions']].map(list=>({list})))('T1298 任务函数读回名单缺失/重复/越界拒绝 $list',async({list})=>{
 const config=configuration();(config.config.features as any).code_mode={enabled:false,direct_only_tool_namespaces:list};fixture.secondConfig=config;
 await expect(createControlledCodexSession('/t1294-owned-workspace',new AbortController().signal,{HOME:'/t1294-owned-home',PATH:'/t1294-owned-path'},false,true)).rejects.toMatchObject({code:'CODEX_CAPABILITY_UNVERIFIED'});
 expect(reads()).toHaveLength(0);
});
it('T1298 直连模式不能重新启用code-mode host',async()=>{
 const config=configuration();(config.config.features as any).code_mode={enabled:false,direct_only_tool_namespaces:['functions']};(config.config.features as any).code_mode_host=true;fixture.secondConfig=config;
 await expect(createControlledCodexSession('/t1294-owned-workspace',new AbortController().signal,{HOME:'/t1294-owned-home',PATH:'/t1294-owned-path'},false,true)).rejects.toMatchObject({code:'CODEX_CAPABILITY_UNVERIFIED'});
});

describe('T1337 自主任务自动Skill目录隔离配置',()=>{
 const isolated=()=>{
  const value=configuration();value.config.features.code_mode={enabled:false,direct_only_tool_namespaces:['functions']};
  return {...value,config:{...value.config,skills:{include_instructions:false}}};
 };
 it('显式opt-in在两次真实session startup均传false，保原MCP/账号读取路径',async()=>{
  const c=new AbortController();fixture.secondConfig=isolated();
  const owned=await createControlledCodexSession('/t1294-owned-workspace',c.signal,{HOME:'/t1294-owned-home',PATH:'/t1294-owned-path'},false,true,true);
  try{assertFactoryBoundary(c);expect(owned.authenticated).toBe(true);expect(reads()).toHaveLength(1);
   for(const row of fixture.sessions)expect(row.args.filter(v=>v==='skills.include_instructions=false')).toHaveLength(1);
  }finally{await owned.rpc.close();}
 });
 it.each([undefined,true,'false',null,0,{},[]])('最终配置非boolean false（%j）在账号/模型前拒绝并关闭原session',async value=>{
  const config=isolated();(config.config.skills as {include_instructions:unknown}).include_instructions=value;fixture.secondConfig=config;
  await expect(createControlledCodexSession('/t1294-owned-workspace',new AbortController().signal,{HOME:'/t1294-owned-home',PATH:'/t1294-owned-path'},false,true,true)).rejects.toMatchObject({code:'CODEX_CAPABILITY_UNVERIFIED'});
  expect(fixture.sessions).toHaveLength(2);expect(reads()).toHaveLength(0);expect(session().close).toHaveBeenCalledTimes(1);
 });
 it.each([false,true])('不显式opt-in的任务工具caller保持原默认；用户当前值=%s',async include=>{
  const config=isolated();config.config.skills.include_instructions=include;fixture.secondConfig=config;
  const owned=await createControlledCodexSession('/t1294-owned-workspace',new AbortController().signal,{HOME:'/t1294-owned-home',PATH:'/t1294-owned-path'},false,true);
  try{expect(owned.authenticated).toBe(true);expect(fixture.sessions.every(row=>!row.args.some(v=>v.startsWith('skills.')))).toBe(true);}finally{await owned.rpc.close();}
 });
});
