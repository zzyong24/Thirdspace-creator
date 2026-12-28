// 真机自测宿主。只启动隔离目录的本机候选，接收自身窗口和受控上游的脱敏回执。
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {appendFileSync,createReadStream,existsSync,mkdirSync,readFileSync,realpathSync,renameSync,statSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {connect} from 'node:net';
import {setTimeout as wait} from 'node:timers/promises';
import {cpus,release} from 'node:os';
import assert from 'node:assert/strict';
import {createUpstream} from './upstream.mjs';
import {alive} from './alive.mjs';
import {replaceRecord} from './record.mjs';
const [run,mode,option,previous]=process.argv.slice(2), win=process.platform==='win32';
const parent=realpathSync('.'), guard='creatoros-1530-4ffe1971';
const read=path=>readFileSync(path,'utf8');
const identity=JSON.parse(read('identity.json'));
assert(['darwin','win32'].includes(process.platform) && /^[a-z][a-z0-9]{1,14}$/.test(run));
assert.equal(read('owner').trim(),guard);
assert.match(identity.appIdentifier,/^dev\.creatoros\.t1530\.q[a-f0-9]{10}$/);
assert(['release','business'].includes(mode));
assert(!option || (option==='--reuse-installed' && mode==='business' &&
  /^[a-z][a-z0-9]{1,14}$/.test(previous??'') && previous!==run));
const app=join(parent,'deploy',mode);
const file=win ? join(app,'CreatorOS-QA1530.exe'):join(app,'CreatorOS-QA1530.app','Contents/MacOS/CreatorOS-QA1530');
const exe=realpathSync(file);
assert.equal(file,exe);
const out=join(parent,run);
mkdirSync(out,{mode:0o700});
const home=join(out,'user'), codex=join(home,'.codex'), local=join(home,'AppData/Local');
for(const p of [home,codex,local,join(home,'AppData/Roaming'),join(home,'tmp'),join(home,'media')])mkdirSync(p,{recursive:true,mode:0o700});
writeFileSync(join(out,'owner'),guard,{flag:'wx'});
const store=(name,value)=>{
  const path=join(out,name);
  writeFileSync(path+'.tmp',JSON.stringify(value));
  replaceRecord(()=>renameSync(path+'.tmp',path));
};
const events=()=>{
  const path=join(out,'native.jsonl');
  if(!existsSync(path))return [];
  const rows=read(path).split('\n');rows.pop();return rows.map(line=>JSON.parse(line));
};
const hash=async path=>{const h=createHash('sha256');for await(const b of createReadStream(path))h.update(b);return h.digest('hex')};
const stamp=path=>({bytes:statSync(path).size});
const authority=join(parent,'src/frontend/src-tauri');
if(mode==='business')assert(!existsSync(join(authority,'sidecar/frontend/server.js')));
const input=win?join(app,'sidecar.tar.gz'):join(app,'CreatorOS-QA1530.app/Contents/Resources/sidecar.tar.gz');
const runtime={
  os:process.platform,build:release(),arch:process.arch,cpu:cpus()[0].model,node:process.version,
  id:identity.appIdentifier,mode,exe:{...stamp(exe),sha:await hash(exe)},
  sidecar:{...stamp(input),sha:await hash(input),signature:await hash(input+'.sig')},
  lock:await hash(join(parent,'src/pnpm-lock.yaml')),source:await hash(join(parent,'src.tgz')),
  script:read(join(app,'test.sha')).trim(),launches:[],
};
// 复测只移入已验收的运行环境。新目录的数据库、账号、缓存和用户配置保持为空。
if(option==='--reuse-installed'){
  const old=join(parent,previous);
  assert.equal(realpathSync(old),old);
  assert.equal(read(join(old,'owner')),guard);
  const before=JSON.parse(read(join(old,'result.json')));
  for(const key of ['os','arch','id','mode','exe','sidecar','lock','source','script'])
    assert.deepEqual(before.host[key],runtime[key]);
  assert.deepEqual(before.host.launches.map(x=>x.reason),['initialized','paused','complete']);
  assert(before.host.launches.every(x=>x.code===0 && x.exited && !x.timedOut && x.portClosed && !x.remaining.length));
  assert.equal(before.late.remaining.length,0);
  const version=before.events.find(e=>e.kind==='window').data.version;
  assert.match(version,/^\d+\.\d+\.\d+$/);
  assert.equal(before.runtime.kind,'runtime');
  const appData=win?'AppData/Roaming':'Library/Application Support';
  const from=join(old,'user',appData,runtime.id,'runtime');
  const dest=join(home,appData,runtime.id);
  const installed=join(from,version,'sidecar');
  assert.equal(realpathSync(installed),installed);
  assert.equal(read(join(installed,'.tarball-stamp')).trim(),'sha256:'+runtime.sidecar.sha);
  assert.equal(await hash(join(installed,'frontend/server.js')),before.runtime.entrySha);
  mkdirSync(dest,{recursive:true,mode:0o700});
  renameSync(from,join(dest,'runtime'));
  runtime.reusedRuntime=true;
}
store('host.json',runtime);
const update=(kind,data)=>{
  appendFileSync(join(out,'model.jsonl'),JSON.stringify({kind,at:Date.now(),data})+'\n');
  store('probe.json',upstream.probe());
};
const upstream=createUpstream(update);
store('probe.json',upstream.probe());
store('state.json',{});
let allowed=false;
const server=createServer(async (req,res)=>{
  if(req.socket.remoteAddress!=='127.0.0.1'||!req.url.startsWith('/v1/')){
    req.resume();return res.writeHead(404).end();
  }
  if(!allowed && existsSync(join(out,'resume'))){
    allowed=true;upstream.resume();
  }
  try{await upstream.handle(req,res);}catch{update('transport-failed',{});res.destroy()}
});
server.listen(0,'127.0.0.1');
await once(server,'listening');
const port=server.address().port;
store('trial.json',{port});
writeFileSync(join(codex,'config.toml'),[
  'model_provider="loopback"','model="gpt-5.4"','[model_providers.loopback]',
  'name="Local Test"','base_url="http://127.0.0.1:'+port+'/v1"','wire_api="responses"',
  'requires_openai_auth=false','request_max_retries=0','stream_max_retries=0','',
].join('\n'),{flag:'wx'});
const base=Object.fromEntries(Object.entries(process.env).filter(([key])=>/^(?:systemroot|systemdrive|programfiles(?:\(x86\))?|programw6432|commonprogramfiles(?:\(x86\))?|programdata|comspec|windir|os|lang|lc_\w+|path|pathext|shell|user|username|logname|__cf_user_text_encoding|xpc_\w+|number_of_processors|processor_architecture)$/i.test(key)));
const env={...base,HOME:home,USERPROFILE:home,TEMP:join(home,'tmp'),TMP:join(home,'tmp'),TMPDIR:join(home,'tmp'),
  T1530_OUT:out,CODEX_HOME:codex,CREATOROS_MEDIA_ROOT:join(home,'media'),NO_PROXY:'127.0.0.1,localhost,::1',
  NEXT_TELEMETRY_DISABLED:'1',CREATOROS_LICENSE_STRICT_VERIFY:'1',
  ...(win?{LOCALAPPDATA:local,APPDATA:join(home,'AppData/Roaming'),WEBVIEW2_USER_DATA_FOLDER:join(home,'WebView2')}:{CFFIXED_USER_HOME:home}),
  ...(mode==='business'?{CREATOROS_LICENSE_PROJECT_KEY:'t1530_dev',CREATOROS_LICENSE_BASE_URL:'https://license.test'}:{})
};
async function children(root) {
  const call=promisify(execFile);
  const result=win ? await call('powershell.exe',['-NoProfile','-NonInteractive','-Command',
    'Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name | ForEach-Object {Write-Output (\"{0} {1} {2}\" -f $_.ProcessId,$_.ParentProcessId,$_.Name)}'],{windowsHide:true})
    :await call('/bin/ps',['-Ao','pid=,ppid=,comm=']);
  const map=new Map(), rows=[];
  for(const line of result.stdout.split(/\r?\n/)){
    const m=/^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line);
    if(!m)continue;
    const p=Number(m[1]),par=Number(m[2]),name=m[3].split(/[\\/]/).pop();
    if(p===root || /^(?:creatoros-server|creatoros-qa1530|next-server \(v[.\d]+\)|codex(?:-[\w.-]+)?|msedgewebview2|node)(?:\.exe)?$/i.test(name))
      map.set(p,{pid:p,ppid:par,name});
  }
  const queue=[root];
  while(queue.length){
    const id=queue.shift();
    if(map.has(id))rows.push(map.get(id));
    for(const ent of map.values())if(ent.ppid===id && ent.pid!==id)queue.push(ent.pid);
  }
  return rows;
}
const closed=port=>new Promise(resolve=>{
  const s=connect({host:'127.0.0.1',port});
  s.once('connect',()=>{s.destroy();resolve(false)});s.once('error',e=>resolve(e.code==='ECONNREFUSED'));
  s.setTimeout(1000,()=>{s.destroy();resolve(false)});
});
async function launch(phase){
  const t=Date.now();
  const installer=phase===-1;
  const child=spawn(exe,installer?['--creatoros-install-runtime']:[],{
    cwd:app,env:{...env,T1530_PHASE:String(phase)},stdio:['ignore','pipe','pipe'],windowsHide:true,
  });
  const entry={phase,pid:child.pid,started:t,signals:[],children:[],dispatch:[]};
  runtime.launches.push(entry);store('host.json',runtime);
  console.log('launch',phase,child.pid);
  const childExit=once(child,'exit');
  let exit=false,snapshot,port,attempted=false;
  childExit.then(()=>{exit=true},()=>{exit=true});
  const signals=/MAIN_PAGE_LOAD_FINISHED|WEB_CONTENT_PROCESS_TERMINATED|MAIN_NAVIGATION_REQUEST|SIDECAR_EXIT|T1530_NATIVE_TEST_FAILURE|[A-Z][A-Z_]{3,}_FAILED|panicked at|MAIN_WINDOW_CREATED|SIGABRT|STATUS_ACCESS_VIOLATION/g;
  for(const stream of [child.stdout,child.stderr]){
    stream.setEncoding('utf8');
    let partial='';
    stream.on('data',s=>{
      const lines=(partial+s).split(/\r?\n/);
      partial=lines.pop().slice(-500);
      for(const line of lines) {
        const match=line.match(/DISPATCH_FAILED\s+(\{[^{}]{1,420}\})/);
        if(!match)continue;
        try {
          const {operation,errorName,errorCode}=JSON.parse(match[1]);
          if(entry.dispatch.length<20 && [operation,errorName,errorCode].every(x=>x==null || /^[a-z][a-z0-9._-]{0,95}$/i.test(x))) {
            entry.dispatch.push({operation,errorName,errorCode,ms:Date.now()-t});
          }
        }catch{/* 不回传原始日志 */}
      }
      for(const match of s.matchAll(signals)){
        if(entry.signals.length<120)entry.signals.push({name:match[0],ms:Date.now()-t});
      }
      const diagnostic=s.split(/\r?\n/).find(v=>/panicked at|MAIN_PAGE_LOAD_FINISHED|T1530_NATIVE_TEST_FAILURE/.test(v));
      if(diagnostic)console.log('marker',diagnostic.match(/panicked at|MAIN_PAGE_LOAD_FINISHED|T1530_NATIVE_TEST_FAILURE/)[0],Date.now()-t);
    });
  }
  while(!exit) {
    await wait(140);
    const timeout=win && (installer||phase===0||phase===9) ? 3600000 : 360000;
    if(Date.now()-t>timeout && !entry.timedOut){
      entry.timedOut=true;store('host.json',runtime);
      if(child.exitCode===null)child.kill('SIGTERM');
    }
    if(installer) continue;
    const latest = events().filter(e=>e.pid===child.pid);
    const launchEvent=latest.find(e=>e.kind==='window');
    if(launchEvent&&!attempted){
      attempted=true;port=launchEvent.data.port;entry.port=port;
      snapshot=children(child.pid).then(rows=>{entry.children=rows;store('host.json',runtime)});
    }
  }
  const [code,signal]=await childExit;
  const end=Date.now();
  if(snapshot)await snapshot;
  const rows=events().filter(e=>e.pid===child.pid);
  let remaining=[],portClosed=false;
  for(let i=0;i<50;i++){
    remaining=alive([child.pid,...entry.children.map(e=>e.pid)]);
    portClosed=installer||Boolean(port && await closed(port));
    if(!remaining.length&&portClosed)break;
    await wait(150);
  }
  Object.assign(entry,{code,signal,exited:end,durationMs:end-t,remaining,portClosed,
    reason:installer?'install':rows.find(e=>e.kind==='exit')?.data.reason??'missing',
    readyMs:(rows.find(e=>e.kind==='ready')?.at??t)-t});
  store('host.json',runtime);
  console.log('exit',phase,code,entry.reason,'remaining',remaining.length,'portClosed',portClosed);
  assert.equal(code,0); assert.equal(remaining.length,0);assert(portClosed);
  assert.equal(entry.reason,({'-1':'install',0:'activation',9:'initialized',1:'paused',2:'complete'})[phase]);
}
try{
  for (const phase of mode==='release'?(win?[-1,0,0]:[0,0]):[9,1,2])await launch(phase);
  console.log('done',mode);
} finally {
  store('probe.json',upstream.probe());
  server.closeAllConnections();
  server.close();
}
