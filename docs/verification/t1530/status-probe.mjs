// 只在已退出的独立验收目录中，复测内置状态进程。仅发送 status，不生成、登录或读取日用配置。
// 只统计版本和固定 RPC 的耗时，不记录任何请求参数与响应内容。
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { createRequire } from "node:module";
import { once } from "node:events";
import { basename, join, resolve } from "node:path";
import { readFileSync, realpathSync, existsSync, writeFileSync, mkdirSync, cpSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
const [run,label,variant="installed"] = process.argv.slice(2);
assert(variant==="installed" || (variant==="fresh" && process.platform==="darwin" && process.arch==="arm64"));
assert(/^([mw]biz|wlayer)\d+$/.test(run) && /^[a-z][a-z0-9]{1,18}$/.test(label));
const read = path=>readFileSync(path,"utf8");
assert.equal(read("owner"),"creatoros-1530-4ffe1971");
assert.equal(read(run+"/owner"),read("owner"));
const host=JSON.parse(read(run+"/host.json"));
assert.equal(host.mode,"business");
assert.match(host.id,/^dev\.creatoros\.t1530\.q[a-f0-9]{10}$/);
assert(host.launches.every(x=>x.exited && !x.remaining.length));
const base=read(run+"/data-dir"),win=process.platform==="win32";
assert.equal(base,resolve(run,"user",win?"AppData/Roaming":"Library/Application Support",host.id));
const root=existsSync(join(base,"runtime-images/runtime-current.txt"))?
  join(base,"runtime-images","1.2.0-"+host.sidecar.sha.slice(0,12),"sidecar"):join(base,"runtime","1.2.0","sidecar");
assert.equal(read(join(root,".tarball-stamp")),"sha256:"+host.sidecar.sha);
const executable=win?join(root,"cli/node.exe"):join(root,"server.app/Contents/MacOS/creatoros-server");
const home=resolve(run,label),codex=join(home,".codex");
// 对照只复制工作进程和它的随包依赖，使用相同的宿主，安装目录不变。
const copy=join(home,"copy"), fresh=variant==="fresh";
const worker=join(fresh?copy:root,"frontend/runtime/codex-status-worker.cjs");
if(process.send){
  assert.equal(realpathSync(home),process.env.HOME);
  assert.equal(process.env.CODEX_HOME,codex);
  assert(!existsSync(join(codex,"auth.json")));
  const require=createRequire(import.meta.url),cp=require("node:child_process"),rl=require("node:readline");
  const spawn=cp.spawn,execute=cp.execFile,open=rl.createInterface;
  const sessions=new WeakMap();
  const report=(method,t)=>process.send({type:"duration",method,ms:Math.round(performance.now()-t)});
  cp.execFile=function(file,args){
    const t=performance.now(), child=execute.apply(this,arguments);
    if(args[0]==="--version")child.once("exit",()=>report("version",t));
    return child;
  };
  cp.spawn=function(file,args){
    const child=spawn.apply(this,arguments);
    if(args?.[0]!=="app-server")return child;
    assert.equal(basename(file),win?"codex.exe":"codex");
    assert(file.startsWith((fresh?copy:root)+(win?"\\":"/")));
    const pending=new Map(),write=child.stdin.write;
    sessions.set(child.stdout,pending);
    child.stdin.write=function(buf){
      const h=typeof buf==="string" && buf.slice(0,95).match(/^\{"id":(\d+),"method":"(initialize|config\/read|account\/read|model\/list|modelProvider\/capabilities\/read)"/);
      if(h)pending.set(+h[1],{method:h[2],start:performance.now()});
      return write.apply(this,arguments);
    };
    return child;
  };
  rl.createInterface=function(options){
    const stream=open.apply(this,arguments),pending=sessions.get(options?.input);
    if(pending)stream.on("line",line=>{
      const msg=JSON.parse(line),t=pending.get(msg.id);
      if(t&&!msg.method){report(t.method,t.start);pending.delete(msg.id)}
    });
    return stream;
  };
  require(worker);
}else{
  mkdirSync(home,{mode:0o700});
  mkdirSync(codex,{mode:0o700});
  if(fresh){
    for(const path of ["frontend/runtime/codex-status-worker.cjs","frontend/node_modules/@openai",
      "node_modules/.pnpm/@openai+codex@0.159.3","node_modules/.pnpm/@openai+codex@0.159.3-darwin-arm64"]){
      cpSync(join(root,path),join(copy,path),{recursive:true,verbatimSymlinks:true,force:false,errorOnExist:true});
    }
  }
  let requests=0;
  const server=createServer((req,res)=>{requests++;req.resume();res.writeHead(404).end()});
  server.listen(0,"127.0.0.1");await once(server,"listening");
  const config=read(join(run,"user/.codex/config.toml"));
  assert.match(config,/^model_provider="loopback"/);
  assert.match(config,/base_url="http:\/\/127\.0\.0\.1:\d+\/v1"/);
  writeFileSync(join(codex,"config.toml"),config.replace(/127\.0\.0\.1:\d+/,"127.0.0.1:"+server.address().port),{flag:"wx"});
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(?:PATH|SystemRoot|WINDIR|PATHEXT|COMSPEC|LANG|LC_ALL)$/i.test(k)));
  Object.assign(env,{HOME:home,USERPROFILE:home,CODEX_HOME:codex,TMP:home,TEMP:home,TMPDIR:home,
    LOCALAPPDATA:home,APPDATA:home,CFFIXED_USER_HOME:home,CREATOROS_RUNTIME_ROOT:root,NO_PROXY:"127.0.0.1,localhost"});
  const resolver=join(root,"frontend/creatoros-module-resolver.cjs");
  const test=async index=>{
    const t=performance.now(),timings=[];
    const proc=fork(fileURLToPath(import.meta.url),[run,label,variant],{env,execPath:executable,execArgv:existsSync(resolver)?["--require",resolver]:[],
      windowsHide:true,stdio:["ignore","ignore","ignore","ipc"]});
    const timer=setTimeout(()=>proc.kill(),125000);
    const record={index,timings};
    proc.on("message",msg=>{
      if(msg.type==="ready"){
        record.readyMs=Math.round(performance.now()-t);
        proc.send({type:"status",requestId:"local-test",deadlineAt:Date.now()+120000});
      }else if(msg.type==="duration")timings.push({method:msg.method,ms:msg.ms});
      else if(msg.type==="result"){
        record.resultMs=Math.round(performance.now()-t);
        record.ok=msg.value?.loginStatus==="not-required" && msg.value?.available===true && msg.value?.defaultModelId==="gpt-6.1-sol";
        proc.disconnect();
      }
    });
    try{
      const [code]=await once(proc,"exit");assert.equal(code,0);
      console.log("status",JSON.stringify(record));
      assert(record.ok);
      return record;
    }finally{clearTimeout(timer);if(proc.connected)proc.disconnect()}
  };
  try{
    const rows=[];
    for(let i=1;i<=3;i++)rows.push(await test(i));
    assert.equal(requests,0);
    writeFileSync(join(home,"status.json"),JSON.stringify({variant,os:host.os,stamp:host.sidecar.sha,rows,requests})+"\n",{flag:"wx"});
  }finally{
    server.closeAllConnections();server.close();
    if(fresh && realpathSync(copy)===copy)rmSync(copy,{recursive:true});
  }
}
