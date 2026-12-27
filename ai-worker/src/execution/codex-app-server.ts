import {access, readFile, realpath} from 'node:fs/promises';
import {constants} from 'node:fs';
import {createRequire} from 'node:module';
import {dirname,join} from 'node:path';
import {execFile} from 'node:child_process';
import {CodexHostError,CodexRpcSession} from './codex-app-server-protocol';
import {beginCodexMcpHint} from './codex-mcp-hint';
import {hasProxyEnvironment,matchesOfficialRoute,slowPersonalRead,usesDefaultModelEndpoint} from './codex-account-route';
import {startDirectCheck,supportsDirectCheck} from './codex-direct-check';
export {CodexHostError,CodexRpcSession};
export const CODEX_RUNTIME_VERSION='0.159.3';
export interface CodexDynamicTool {name:string;description:string;inputSchema:Record<string,unknown>}
const DISABLED_FEATURES=['apps','plugins','hooks','multi_agent','multi_agent_v2','image_generation','browser_use','computer_use','code_mode','code_mode_host','tool_suggest','shell_tool','unified_exec','view_image','skill_search','skill_mcp_dependency_install'];
const record=(value:unknown):Record<string,unknown>=>value && typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{};
// SEMANTIC_BOUNDARY_ALLOW: 锁定协议的工具暴露名单；不选择内容或扩大工具注册/身份权限。
function directNamespaces(imageGeneration:boolean,taskTools:boolean){return [...(imageGeneration?['image_gen']:[]),...(taskTools?['functions']:[])];}
export function codexProcessArguments(mcpNames:readonly string[]=[],imageGeneration=false,taskTools=false,omitAutomaticSkillInstructions=false):string[]{
  const direct=directNamespaces(imageGeneration,taskTools);
  const configs=['web_search="disabled"',...(omitAutomaticSkillInstructions===true?['skills.include_instructions=false']:[]),...DISABLED_FEATURES.map(name=>name==='code_mode'&&direct.length?`features.code_mode={enabled=false,direct_only_tool_namespaces=${JSON.stringify(direct)}}`:`features.${name}=${name==='image_generation'&&imageGeneration?'true':'false'}`), 'features.omit_app_server_notification_media=false',
    ...(mcpNames.length ? [`mcp_servers={${mcpNames.map(name=>`${JSON.stringify(name)}={enabled=false}`).join(",")}}`] : [])];
  return ['app-server','--stdio',...configs.flatMap(config=>['-c',config])];
}
export function codexThreadParameters(cwd:string,tools:readonly CodexDynamicTool[]){
  return {cwd,ephemeral:true,approvalPolicy:'never',sandbox:'read-only',environments:[],
    dynamicTools:tools.map(tool=>({name:tool.name,description:tool.description,inputSchema:tool.inputSchema}))};
}
/** SEMANTIC_BOUNDARY_ALLOW: protocol projection rejects permission overrides;
 * it does not select or interpret creative content. */
export function codexTurnParameters(threadId:string,text:string,_untrusted?:unknown){return {threadId,input:[{type:'text',text}]};}
export function readCodexConfigSummary(raw:unknown){
  const config=record(record(raw).config),features=record(config.features),servers=record(config.mcp_servers);
  return {mcpServers:Object.entries(servers).map(([name,value])=>({name,enabled:record(value).enabled!==false})),
    webSearch:config.web_search=== 'disabled'?'disabled':'unknown',notificationMedia:features.omit_app_server_notification_media===false,directNamespaces:Array.isArray(record(features.code_mode).direct_only_tool_namespaces)?record(features.code_mode).direct_only_tool_namespaces:[],
    automaticSkillInstructions:typeof record(config.skills).include_instructions==='boolean'?record(config.skills).include_instructions:null,
    features:Object.fromEntries(DISABLED_FEATURES.map(name=>[name,(features[name]===false||name==='code_mode'&&record(features[name]).enabled===false)?false:features[name]===true?true:null]))};
}
class DisabledImageNamespace extends CodexHostError {}
function assertConfiguration(summary:ReturnType<typeof readCodexConfigSummary>,names:readonly string[],imageMode:boolean|'status',taskTools:boolean,omitAutomaticSkillInstructions:boolean){
  const imageGeneration=imageMode==='status'?summary.features.image_generation===true:imageMode;
  if((omitAutomaticSkillInstructions===true&&summary.automaticSkillInstructions!==false)||
     !summary.notificationMedia||summary.webSearch!=='disabled'||summary.mcpServers.some(server=>server.enabled)||
     DISABLED_FEATURES.some(name=>summary.features[name]!==(name==='image_generation'&&imageGeneration)))throw new CodexHostError('CODEX_CAPABILITY_UNVERIFIED');
  if(summary.mcpServers.some(server=>!names.includes(server.name)))throw new CodexHostError('CODEX_CONFIG_CHANGED');
  const namespaces=JSON.stringify(summary.directNamespaces);
  if(namespaces!==JSON.stringify(directNamespaces(imageGeneration,taskTools))){
    // 图片被禁用但启动参数仍留下 image_gen。禁止在这个进程中读账号，仅状态探针可以重验纯文本配置。
    if(imageMode==='status'&&summary.features.image_generation===false&&namespaces===JSON.stringify(directNamespaces(true,false))){
      throw new DisabledImageNamespace('CODEX_CAPABILITY_UNVERIFIED');
    }
    throw new CodexHostError('CODEX_CAPABILITY_UNVERIFIED');
  }
}
export function assertCodexMcpDisabled(raw:unknown,expectedNames:readonly string[]){
  const data=record(raw).data;
  if(!Array.isArray(data))throw new CodexHostError('CODEX_CAPABILITY_UNVERIFIED');
  const statuses=data.map(row=>record(row));
  if(statuses.some(row=>typeof row.name!=='string'||row.runtimeStatus!=='disabled')||expectedNames.some(name=>!statuses.some(row=>row.name===name)))throw new CodexHostError('CODEX_CAPABILITY_UNVERIFIED');
}
export function codexRuntimeEnvironment(source:NodeJS.ProcessEnv=process.env):NodeJS.ProcessEnv{
  const env={} as NodeJS.ProcessEnv;
  for(const key of ['HOME','USERPROFILE','PATH','SYSTEMROOT','WINDIR','TEMP','TMP','TMPDIR','LANG','LC_ALL','LC_CTYPE','CODEX_HOME','HTTP_PROXY','HTTPS_PROXY','NO_PROXY','SSL_CERT_FILE','SSL_CERT_DIR'])if(source[key]!==undefined)env[key]=source[key];
  return env;
}
export async function resolveBundledCodex():Promise<string>{
  const require=createRequire(typeof __filename === "string" ? __filename : import.meta.url);
  const main=require.resolve('@openai/codex/package.json');
  const metadata=JSON.parse(await readFile(main,'utf8')) as {version?:string};
  if(metadata.version!==CODEX_RUNTIME_VERSION)throw new CodexHostError('CODEX_VERSION_UNSUPPORTED');
  const target=({darwin:{arm64:'aarch64-apple-darwin',x64:'x86_64-apple-darwin'},linux:{arm64:'aarch64-unknown-linux-musl',x64:'x86_64-unknown-linux-musl'},win32:{arm64:'aarch64-pc-windows-msvc',x64:'x86_64-pc-windows-msvc'}} as Record<string,Record<string,string>>)[process.platform]?.[process.arch];
  if(!target)throw new CodexHostError('CODEX_PLATFORM_UNSUPPORTED');
  const platformRequire=createRequire(main);
  const packagePath=platformRequire.resolve(`@openai/codex-${process.platform}-${process.arch}/package.json`);
  const binary=await realpath(join(dirname(packagePath),'vendor',target,'bin',process.platform==='win32'?'codex.exe':'codex'));
  await access(binary,process.platform==='win32'?constants.F_OK:constants.X_OK);
  await new Promise<void>((resolve,reject)=>execFile(binary,['--version'],{timeout:120000,maxBuffer:4096,env:codexRuntimeEnvironment()},(error,stdout)=>{
    if(error)reject(new CodexHostError('CODEX_RUNTIME_UNAVAILABLE'));
    else if(stdout.trim()!==`codex-cli ${CODEX_RUNTIME_VERSION}`)reject(new CodexHostError('CODEX_VERSION_UNSUPPORTED'));else resolve();
  }));
  return binary;
}
type CodexWorkspace=string|(()=>Promise<string>);
/** 每次请求独立核验随包版本。只读探针可在确认已安装后再创建临时目录。 */
async function prepareCodexRuntime(workspace:CodexWorkspace,signal:AbortSignal,probeEnv?:NodeJS.ProcessEnv){
  signal.throwIfAborted();
  const binary=await resolveBundledCodex();
  const cwd=typeof workspace==='string'?workspace:await workspace();
  return {binary,cwd,signal,env:codexRuntimeEnvironment(probeEnv)};
}
function rejectedConfigParameters(error:unknown) {
  return error instanceof CodexHostError && error.code==='CODEX_RPC_REJECTED' && error.rpcCode===-32602 &&
    (error.rpcMethod==='initialize'||error.rpcMethod==='config/read');
}
/** 禁用提示只能节省一次发现进程，实际配置和账号始终由本次新进程核验。 */
async function openVerifiedConfig(runtime:Awaited<ReturnType<typeof prepareCodexRuntime>>,imageMode:boolean|'status',taskTools=false,omitAutomaticSkillInstructions=false,checkSlowRoute=false){
  const {binary,cwd,signal,env}=runtime;
  const imageGeneration=imageMode!==false;
  signal.throwIfAborted();
  const hint=await beginCodexMcpHint(env);
  const discover=async (disabled:readonly string[],direct=false)=>{
    signal.throwIfAborted();
    const args=codexProcessArguments(disabled,imageGeneration,taskTools,omitAutomaticSkillInstructions);
    if(direct)args.push('-c','features.system_proxy_fallback=false');
    const first=new CodexRpcSession(binary,args,{cwd,env,signal});
    try {
      await first.request('initialize',{clientInfo:{name:'creatoros',title:'CreatorOS',version:'1'},capabilities:{experimentalApi:true}});
      first.initialized();
      const raw=await first.request('config/read',{includeLayers:false,cwd});
      signal.throwIfAborted();
      return {first,config:{raw,summary:readCodexConfigSummary(raw)}};
    }catch(error){await first.close();throw error;}
  };
  const tryHint=async()=>{
    if(!hint?.names.length)return;
    let result:Awaited<ReturnType<typeof discover>>;
    try {result=await discover(hint.names);}
    catch(error){
      signal.throwIfAborted();
      // 仅启动参数被明确拒绝时允许去掉提示，恢复一次原发现流程。
      if(rejectedConfigParameters(error))return;
      throw error;
    }
    const servers=result.config.summary.mcpServers;
    if(servers.some(s=>s.enabled&&hint.names.includes(s.name))){
      await result.first.close();
      throw new CodexHostError('CODEX_CAPABILITY_UNVERIFIED');
    }
    if(await hint.matches(result.config.raw,servers.map(s=>s.name)))return result;
    await result.first.close();
  };
  // 只利用默认进程的启动窗口。取消、异常或检测来不及完成都不能让登录等待。
  const check=checkSlowRoute&&hint?.slow?startDirectCheck(signal):undefined;
  let hinted:Awaited<ReturnType<typeof tryHint>>,confirmed=false;
  try{hinted=await tryHint();}finally{confirmed=check?.finish()===true;}
  const {first,config}=hinted??await discover([]);
  const {mcpServers}=config.summary;
  const names=mcpServers.map(server=>server.name);
  let current={first,config},direct=false;
  if(mcpServers.some(server=>server.enabled)){
    await first.close();
    current=await discover(names);
  }else if(hinted&&confirmed&&matchesOfficialRoute(config.raw,false)){
    // 两个进程严格串行，逐名禁用完全相同。先按默认策略核对，绝不盖掉用户的选择。
    try{assertConfiguration(config.summary,names,imageMode,taskTools,omitAutomaticSkillInstructions);}
    finally{await first.close();}
    try{
      current=await discover(names,true);
      direct=true;
    }catch(error){
      signal.throwIfAborted();
      if(!rejectedConfigParameters(error))throw error;
      current=await discover(names);
    }
  }
  const {first:rpc,config:{raw:effective,summary}}=current;
  try {
    assertConfiguration(summary,names,imageMode,taskTools,omitAutomaticSkillInstructions);
    signal.throwIfAborted();
    const mcpNames=summary.mcpServers.map(server=>server.name);
    if(hinted&&rpc!==first&&(!await hint?.matches(effective,mcpNames)||!matchesOfficialRoute(effective,direct)))
      throw new CodexHostError('CODEX_CONFIG_CHANGED');
    if(hinted)hint?.retain();
    else if(rpc!==first && summary.mcpServers.length===names.length)await hint?.remember(config.raw,effective,names);
    signal.throwIfAborted();
    const imageErrorCode:string|undefined=imageMode==='status'&&summary.features.image_generation===false?'CODEX_CAPABILITY_UNVERIFIED':undefined;
    const observe=checkSlowRoute&&hint&&(!check||direct)&&matchesOfficialRoute(effective,direct)
      ? (result:Record<string,unknown>,ms:number)=>{
          if(!signal.aborted&&slowPersonalRead(result,ms,direct))hint.markSlow();
        }:undefined;
    return {rpc,defaultModelEndpoint:usesDefaultModelEndpoint(effective),mcpNames,imageErrorCode,observe};
  }catch(error){await rpc.close();throw error;}
}
async function readAccount(rpc:CodexRpcSession,signal:AbortSignal,observe?:(value:Record<string,unknown>,ms:number)=>void){
  const params={refreshToken:false};
  const start=performance.now();
  try{
    const result=record(await rpc.request('account/read',params));
    observe?.(result,performance.now()-start);
    return result;
  }
  catch(error){
    // SEMANTIC_BOUNDARY_ALLOW: 固定非付费协议错误只决定一次原RPC重读，不做内容选择。
    if(!(error instanceof CodexHostError)||error.code!=='CODEX_RPC_REJECTED'||error.rpcMethod!=='account/read'||error.rpcCode!==-32603)throw error;
    signal.throwIfAborted();
    return record(await rpc.request('account/read',params));
  }
}
function loginState(account:Record<string,unknown>){
  const loginStatus=account.account?'authenticated' as const:account.requiresOpenaiAuth===false?'not-required' as const:'unauthenticated' as const;
  return {loginStatus,authenticated:loginStatus!=='unauthenticated'};
}
async function verifyImageProvider(rpc:CodexRpcSession,account:Record<string,unknown>){
  const capabilities=record(await rpc.request('modelProvider/capabilities/read',{}));
  const identity=record(account.account);
  if(identity.type!=='chatgpt'||identity.planType==='free'||capabilities.imageGeneration!==true||capabilities.namespaceTools!==true)throw new CodexHostError(!account.account?'CODEX_LOGIN_REQUIRED':'CODEX_IMAGE_CAPABILITY_UNAVAILABLE');
}
function verifyImageModel(raw:unknown){
  const models=record(raw);
  if(!Array.isArray(models.data)||!models.data.some(raw=>{const model=record(raw);return model.isDefault===true&&Array.isArray(model.inputModalities)&&model.inputModalities.includes('image');}))throw new CodexHostError('CODEX_IMAGE_MODEL_UNAVAILABLE');
}
/** 执行型调用仍严格要求所选能力，不能因状态探针允许文本降级而放宽。 */
export async function createControlledCodexSession(cwd:string,signal:AbortSignal,probeEnv?:NodeJS.ProcessEnv,imageGeneration=false,taskTools=false,omitAutomaticSkillInstructions=false,purpose?:'fresh-text'):Promise<{rpc:CodexRpcSession;authenticated:boolean;loginStatus:"authenticated"|"not-required"|"unauthenticated";defaultModelEndpoint:boolean;mcpNames:string[]}>{
  const runtime=await prepareCodexRuntime(cwd,signal,probeEnv);
  const checkSlowRoute=purpose==='fresh-text'&&!imageGeneration&&taskTools&&!omitAutomaticSkillInstructions&&
    supportsDirectCheck()&&!hasProxyEnvironment(probeEnv??process.env);
  const {rpc,defaultModelEndpoint,mcpNames,observe}=await openVerifiedConfig(runtime,imageGeneration,taskTools,omitAutomaticSkillInstructions,checkSlowRoute);
  try{
    const account=await readAccount(rpc,signal,observe);
    if(imageGeneration){
      await verifyImageProvider(rpc,account);
      verifyImageModel(await rpc.request('model/list',{includeHidden:false}));
    }
    return {rpc,defaultModelEndpoint,...loginState(account),mcpNames};
  }catch(error){await rpc.close();throw error;}
}
async function readStatusSnapshot(rpc:CodexRpcSession,signal:AbortSignal,imageErrorCode?:string){
  signal.throwIfAborted();
  const account=await readAccount(rpc,signal);
  signal.throwIfAborted();
  const {authenticated,loginStatus}=loginState(account);
  let defaultModelId:string|undefined,availableModels:Array<{id:string;inputModalities:string[]}>|undefined;
  const capabilities={imageEditing:authenticated?'unverified' as const:'unavailable' as const,text:authenticated,imageUnderstanding:false,imageGeneration:false,...(!authenticated?{imageErrorCode:'CODEX_LOGIN_REQUIRED'}:{})};
  if(authenticated){
    const models=await rpc.request('model/list',{includeHidden:false}) as {data?:Array<{id?:string;isDefault?:boolean;inputModalities?:string[]}>};
    signal.throwIfAborted();
    availableModels=models.data?.filter(model=>typeof model.id==='string'&&model.id.length>0).map(model=>({id:model.id!,inputModalities:(model.inputModalities??[]).filter((value):value is string=>typeof value==='string')}));
    const defaults=models.data?.filter(model=>model.isDefault===true&&typeof model.id==='string'&&model.id.length>0)??[];
    const defaultModel=defaults.length===1?defaults[0]:undefined;
    defaultModelId=defaultModel?.id;
    capabilities.imageUnderstanding=!!defaultModel?.inputModalities?.includes('image');
    if(imageErrorCode)capabilities.imageErrorCode=imageErrorCode;
    else try{
      await verifyImageProvider(rpc,account);
      verifyImageModel(models);
      capabilities.imageGeneration=true;
    }catch(error){
      capabilities.imageErrorCode=error instanceof CodexHostError?error.code:'CODEX_IMAGE_CAPABILITY_UNAVAILABLE';
    }
    signal.throwIfAborted();
  }
  return {available:authenticated,loginStatus,...(defaultModelId?{defaultModelId}:{}),...(availableModels?{availableModels}:{}),capabilities,...(!authenticated?{errorCode:'CODEX_LOGIN_REQUIRED'}:{})};
}
/** 仅提供一次只读快照和清理能力，不向状态宿主交出 RPC、账号或原始配置。 */
export async function createCodexStatusProbe(workspace:CodexWorkspace,signal:AbortSignal,probeEnv?:NodeJS.ProcessEnv){
  const runtime=await prepareCodexRuntime(workspace,signal,probeEnv);
  let config:Awaited<ReturnType<typeof openVerifiedConfig>>;
  try{config=await openVerifiedConfig(runtime,'status');}
  catch(error){
    // 仅配置阶段明确拒绝参数或图片开关已关闭但残留 image_gen，且原进程已关闭，才重验一次。
    // 认证、MCP 校验、超时或取消失败绝不借此重新发起账户读取。
    signal.throwIfAborted();
    if(!(error instanceof CodexHostError))throw error;
    if(!rejectedConfigParameters(error)&&!(error instanceof DisabledImageNamespace))throw error;
    config=await openVerifiedConfig(runtime,false);
    config.imageErrorCode=error.code;
  }
  const {rpc,imageErrorCode}=config;
  let snapshot:ReturnType<typeof readStatusSnapshot>|undefined;
  return {read:()=>snapshot??=readStatusSnapshot(rpc,signal,imageErrorCode),close:()=>rpc.close()};
}
export async function verifyCodexThreadMcp(rpc:CodexRpcSession,threadId:string,expectedNames:readonly string[]){
  const rows:unknown[]=[];let cursor:unknown=null;
  for(let page=0;page<20;page++){
    const result=record(await rpc.request('mcpServerStatus/list',{threadId,detail:'toolsAndAuthOnly',limit:100,cursor}));
    if(!Array.isArray(result.data))throw new CodexHostError('CODEX_CAPABILITY_UNVERIFIED');
    rows.push(...result.data);cursor=result.nextCursor;
    if(cursor==null){assertCodexMcpDisabled({data:rows},expectedNames);return;}
  }
  throw new CodexHostError('CODEX_CAPABILITY_UNVERIFIED');
}
