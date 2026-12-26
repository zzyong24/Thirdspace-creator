import {access, readFile, realpath} from 'node:fs/promises';
import {constants} from 'node:fs';
import {createRequire} from 'node:module';
import {dirname,join} from 'node:path';
import {execFile} from 'node:child_process';
import {CodexHostError,CodexRpcSession} from './codex-app-server-protocol';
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
function assertConfiguration(raw:unknown,imageGeneration=false,taskTools=false,omitAutomaticSkillInstructions=false){
  const summary=readCodexConfigSummary(raw);
  if((omitAutomaticSkillInstructions===true&&summary.automaticSkillInstructions!==false)||JSON.stringify(summary.directNamespaces)!==JSON.stringify(directNamespaces(imageGeneration,taskTools))||!summary.notificationMedia||summary.webSearch!=='disabled'||summary.mcpServers.some(server=>server.enabled)||DISABLED_FEATURES.some(name=>summary.features[name]!==(name==='image_generation'&&imageGeneration?true:false)))throw new CodexHostError('CODEX_CAPABILITY_UNVERIFIED');
  return summary;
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
async function initialized(binary:string,cwd:string,names:readonly string[],signal:AbortSignal,env:NodeJS.ProcessEnv,imageGeneration=false,taskTools=false,omitAutomaticSkillInstructions=false){
  const rpc=new CodexRpcSession(binary,codexProcessArguments(names,imageGeneration,taskTools,omitAutomaticSkillInstructions),{cwd,env,signal});
  try {await rpc.request('initialize',{clientInfo:{name:'creatoros',title:'CreatorOS',version:'1'},capabilities:{experimentalApi:true}});rpc.initialized();return rpc;}
  catch(error){await rpc.close();throw error;}
}
/** 只允许随包锁定的进程。状态探针也走相同的配置发现、禁用 MCP 和权限读回。 */
async function openVerifiedConfig(cwd:string,signal:AbortSignal,probeEnv:NodeJS.ProcessEnv|undefined,imageMode:boolean|'status',taskTools=false,omitAutomaticSkillInstructions=false){
  const imageGeneration=imageMode!==false;
  signal.throwIfAborted();
  const binary=await resolveBundledCodex(),env=codexRuntimeEnvironment(probeEnv);
  signal.throwIfAborted();
  const first=await initialized(binary,cwd,[],signal,env,imageGeneration,taskTools,omitAutomaticSkillInstructions);
  const readConfig=(session:CodexRpcSession)=>session.request('config/read',{includeLayers:false,cwd});
  let config:unknown;
  try {config=await readConfig(first);signal.throwIfAborted();}
  catch(error){await first.close();throw error;}
  const {mcpServers}=readCodexConfigSummary(config);
  const names=mcpServers.map(server=>server.name);
  // 无 MCP 或已全部显式关闭时复用当前进程。保留全名单，配置、账号和线程权限仍逐一验证。
  let rpc=first;
  if(mcpServers.some(server=>server.enabled)){
    await first.close();
    signal.throwIfAborted();
    rpc=await initialized(binary,cwd,names,signal,env,imageGeneration,taskTools,omitAutomaticSkillInstructions);
  }
  try {
    const effective=rpc===first?config:await readConfig(rpc);
    let summary:ReturnType<typeof assertConfiguration>,imageErrorCode:string|undefined;
    try{summary=assertConfiguration(effective,imageGeneration,taskTools,omitAutomaticSkillInstructions);}
    catch(error){
      // 只有只读探针允许原进程实际采用了完整、严格的纯文本配置。
      if(imageMode!=='status')throw error;
      summary=assertConfiguration(effective);
      imageErrorCode='CODEX_CAPABILITY_UNVERIFIED';
    }
    const route=record(record(effective).config);
    // 仅投影是否覆盖官方地址，不让自定义路径或查询参数跨出受控进程。
    const defaultModelEndpoint=route.openai_base_url==null && route.openaiBaseUrl==null &&
      !Object.hasOwn(record(route.model_providers),"openai") && !Object.hasOwn(record(route.modelProviders),"openai");
    if(summary.mcpServers.some(server=>!names.includes(server.name)))throw new CodexHostError('CODEX_CONFIG_CHANGED');
    return {rpc,defaultModelEndpoint,mcpNames:summary.mcpServers.map(server=>server.name),imageErrorCode};
  }catch(error){await rpc.close();throw error;}
}
async function readAccount(rpc:CodexRpcSession,signal:AbortSignal){
  const params={refreshToken:false};
  try{return record(await rpc.request('account/read',params));}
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
export async function createControlledCodexSession(cwd:string,signal:AbortSignal,probeEnv?:NodeJS.ProcessEnv,imageGeneration=false,taskTools=false,omitAutomaticSkillInstructions=false):Promise<{rpc:CodexRpcSession;authenticated:boolean;loginStatus:"authenticated"|"not-required"|"unauthenticated";defaultModelEndpoint:boolean;mcpNames:string[]}>{
  const {rpc,defaultModelEndpoint,mcpNames}=await openVerifiedConfig(cwd,signal,probeEnv,imageGeneration,taskTools,omitAutomaticSkillInstructions);
  try{
    const account=await readAccount(rpc,signal);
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
export async function createCodexStatusProbe(cwd:string,signal:AbortSignal,probeEnv?:NodeJS.ProcessEnv){
  signal.throwIfAborted();
  let config:Awaited<ReturnType<typeof openVerifiedConfig>>;
  try{config=await openVerifiedConfig(cwd,signal,probeEnv,'status');}
  catch(error){
    // 仅配置阶段明确拒绝参数，且原进程已经关闭，才按原文本配置完整重验一次。
    // 认证、MCP 校验、超时或取消失败绝不借此重新发起账户读取。
    signal.throwIfAborted();
    if(!(error instanceof CodexHostError)||error.code!=='CODEX_RPC_REJECTED'||error.rpcCode!==-32602||
       (error.rpcMethod!=='initialize'&&error.rpcMethod!=='config/read'))throw error;
    config=await openVerifiedConfig(cwd,signal,probeEnv,false);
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
