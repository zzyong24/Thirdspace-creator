// 短时旁观本次进程的晚启动子进程。不读取命令行和环境，不记录其他进程身份。
import {readFileSync,existsSync,writeFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {setTimeout as wait} from 'node:timers/promises';
import assert from 'node:assert/strict';
import {alive} from './alive.mjs';
const run=process.argv[2],win=process.platform==='win32';
assert(/^[a-z0-9]{2,15}$/.test(run));
assert.equal(readFileSync('owner','utf8').trim(),'creatoros-1530-4ffe1971');
const read=file=>readFileSync(run+'/'+file,'utf8');
function snapshot(root,seen) {
  const since=Date.now();
  const lines=win?execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
    'Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name | ForEach-Object {Write-Output ("{0} {1} {2}" -f $_.ProcessId,$_.ParentProcessId,$_.Name)}'],
    {windowsHide:true,encoding:'utf8',timeout:10000}):execFileSync('/bin/ps',['-Ao','pid=,ppid=,comm='],{encoding:'utf8',timeout:5000});
  const pending=[];
  for (const line of lines.split(/\r?\n/)) {
    const m=/^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line); if(!m)continue;
    const name=m[3].split(/[\\/]/).pop();
    pending.push({pid:+m[1],ppid:+m[2],name:/^(?:creatoros-server|creatoros-qa1530|next-server \(v[.\d]+\)|codex(?:-[\w.-]+)?|msedgewebview2|node)(?:\.exe)?$/i.test(name)?name:'other'});
  }
  const until=Date.now();
  let changed;
  do{
    changed=false;
    for(const p of pending)if(!seen.has(p.pid)&&(p.pid===root||seen.has(p.ppid))){
      seen.set(p.pid,{...p,firstScan:since});changed=true;
    }
  }while(changed);
  for (const p of pending) {
    const prior=seen.get(p.pid);
    if(prior && prior.ppid===p.ppid && prior.name===p.name)prior.lastScan=until;
  }
}
const seen=new Map(),start=Date.now();
let pid,samples=0,entry;
while(Date.now()-start<3600000) {
  if(existsSync(run+'/host.json')){
    entry=JSON.parse(read('host.json')).launches.at(-1);
    if(entry?.phase===2){
      pid??=entry.pid;assert.equal(pid,entry.pid);
      if(entry.exited)break;
      if(existsSync(run+'/native.jsonl')&&read('native.jsonl').split('\n').slice(0,-1).some(s=>{
        const event=JSON.parse(s);return event.pid===pid&&event.kind==='ready';
      })){
        snapshot(pid,seen);samples++;
      }
    }else if(entry?.exited&&(entry.code!==0||entry.reason==='failure'||entry.reason==='missing'))break;
  }
  await wait(!pid||!samples?650:win?1000:300);
}
assert(pid&&entry.exited&&samples);
await wait(1500);
snapshot(pid,seen);
const remaining=alive(seen.keys());
const data={pid,samples,children:[...seen.values()],remaining};
writeFileSync(run+'/late.json',JSON.stringify(data),{flag:'wx'});
console.log('observed',pid,seen.size,samples,remaining.length);
assert.equal(remaining.length,0);
