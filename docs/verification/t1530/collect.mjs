// 仅导出本次 T-1530 沙箱的白名单事件和固定界面文案，不含用户消息、凭证或运行目录。
import {readFileSync,writeFileSync,existsSync,realpathSync,statSync,readdirSync,createReadStream} from 'node:fs';
import {basename,join,resolve} from 'node:path';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const [run]=process.argv.slice(2);
assert(/^[a-z][a-z0-9]{1,14}$/.test(run));
const read=name=>readFileSync(run+'/'+name,'utf8');
assert.equal(read('owner').trim(),'creatoros-1530-4ffe1971');
const events=read('native.jsonl').trim().split('\n').map(row=>JSON.parse(row));
const result={host:JSON.parse(read('host.json')),events,model:JSON.parse(read('probe.json'))};
const {host} = result;
if(host.mode==='business') {
  result.late=JSON.parse(read('late.json'));
  // 拒绝将中途断流、请求错误或后台请求遗漏在最终计数之外。
  const log=read('model.jsonl').trim().split('\n').map(JSON.parse);
  const expected=[];
  for (const row of result.model.rows) {
    const {engine,round,attempt,doneAt,...rest}=row;
    if (row.status===200) {
      expected.push({kind:'upstream',data:{engine,round,attempt,...rest}});
      expected.push({kind:'upstream-done',data:{engine,round,attempt,doneAt}});
    } else {
      expected.push({kind:'upstream',data:row});
    }
  }
  assert.equal(log.length,17);
  assert.deepEqual(log.map(({kind,data})=>({kind,data})),expected);
  result.transport={requests:result.model.rows.length,finishedStreams:log.length-result.model.rows.length};
}
assert.equal(host.os,process.platform);
assert.match(host.id,/^dev\.creatoros\.t1530\.q[a-f0-9]{10}$/);
assert(['release','business'].includes(host.mode));
assert(host.launches.every(item=>item.exited && !item.timedOut && item.code===0));
const windows=process.platform==='win32';
const data=read('data-dir');
assert.equal(basename(data),host.id);
assert.equal(realpathSync(data),data);
const home=resolve(run,'user');
assert.equal(data,join(home,windows?'AppData/Roaming':'Library/Application Support',host.id));
const local=join(home,windows?'AppData/Local':'Library/Application Support','CreatorOS');
const launcher=windows?join(local,'bin/creatoros.cmd'):join(home,'.local/bin/creatoros');
const deployed=resolve('deploy',host.mode);
const version=events.find(e=>e.kind==='window').data.version;
assert.match(version,/^\d+\.\d+\.\d+$/);
const pointer=join(data,'runtime-images/runtime-current.txt');
const installed=windows&&existsSync(pointer);
const id=version+'-'+host.sidecar.sha.slice(0,12);
if(installed)assert.equal(readFileSync(pointer,'utf8').trim(),id);
const root=installed?join(data,'runtime-images',id,'sidecar'):join(data,'runtime',version,'sidecar');
assert.equal(realpathSync(root),root);
assert.equal(readFileSync(join(root,'.tarball-stamp'),'utf8').trim(),'sha256:'+host.sidecar.sha);
const deployedServer=windows?join(deployed,'creatoros-server.exe'):join(root,'server.app/Contents/MacOS/creatoros-server');
const from=path=>readFileSync(path,'utf8');
const cmd=from(launcher);
for (const path of [windows?join(root,'cli/node.exe'):deployedServer,join(root,'frontend/cli/creatoros.cjs')]){
  const expected=windows?'"'+path.replaceAll('%','%%')+'"':"'"+path+"'";
  assert(existsSync(path) && cmd.includes(expected),'启动器未使用本次安装的运行环境');
}
assert(statSync(launcher).mtimeMs>=host.launches.at(-1).started-1500);
assert(['connection','credential','activity'].every(n=>!existsSync(join(local,'creatoros/cli',n+'.json'))));
const hash=async path=>{
  const h=createHash('sha256');
  for await(const buf of createReadStream(path))h.update(buf);
  return h.digest('hex');
};
const entry=join(root,'frontend/server.js');
const shell=resolve('src/frontend/src-tauri');
const staged=join(shell,existsSync(join(shell,'sidecar.build-only'))?'sidecar.build-only':'sidecar');
const entrySha=await hash(entry);
assert.equal(entrySha,await hash(join(staged,'frontend/server.js')));
const serverSha=await hash(deployedServer);
if(windows)assert.equal(serverSha,await hash(join(shell,'binaries/creatoros-server-x86_64-pc-windows-msvc.exe')));
const layout=existsSync(join(root,'frontend/creatoros-module-resolver.cjs'))?'layered':'full';
if(layout==='full')assert(existsSync(join(root,'frontend/node_modules')));
assert(!readdirSync(data).some(n=>n.startsWith('.runtime-images-migration-')));
result.runtime={
  kind:installed?'runtime-images':'runtime',layout,stamp:host.sidecar.sha,launcher:true,
  cliRevoked:true,entrySha,serverSha,entryTime:Math.round(statSync(entry).mtimeMs),
  deploymentRuntime:existsSync(join(deployed,'runtime-images')),
};
for (const r of events)assert([
  'window','hydrated','ready','native-size','resize-check','activation','dev-fixture','exit','layout','layout-action','layout-menu','layout-rail',
  'journey-home','journey-stage','journey-group','journey-routing','journey-source','journey-paused','journey-restored','journey-turn','journey-done',
].includes(r.kind),'未确认的事件 '+r.kind);
const body=JSON.stringify(result);
assert(!/(?:bearer |password|[\\/]Users[\\/]|(?:https?|file):\/\/|[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}|T1530_OUT|creatoros:current-group)/i.test(body));
const serialized=body+'\n';
writeFileSync(run+'/result.json',serialized,{flag:'wx'});
console.log('collected',run,events.length,createHash('sha256').update(serialized).digest('hex'));
