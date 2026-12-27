// 独立诊断。记录协议方法、时间和错误码，不保存参数、内容、账号、登录材料或服务地址。
import assert from "node:assert/strict";
import {basename,join,dirname} from "node:path";
import {mkdtempSync,writeFileSync,readFileSync,realpathSync,readdirSync,existsSync,statSync,rmSync} from "node:fs";
import {pathToFileURL} from "node:url";

function observe(real,log,type){
  const cp=require("node:child_process");
  const fs=require("node:fs");
  const rl=require("node:readline");
  const sessions=new WeakMap();
  const record=(name,data={})=>fs.appendFileSync(log,JSON.stringify({type,name,at:Date.now(),...data})+"\n",{mode:0o600});
  const spawn=cp.spawn,open=rl.createInterface;
  record("worker");
  rl.createInterface=function(options){
    const stream=open.apply(this,arguments);
    const state=sessions.get(options?.input);
    if(state)stream.on("line",line=>{
      if(!state.pending.size&&!state.start)return;
      let f;
      try{f=JSON.parse(line)}catch{return}
      if(state.start && f?.method==="item/agentMessage/delta" && typeof f.params?.delta==="string" && f.params.delta.trim()){
        record("firstDelta",{proc:state.proc,ms:Math.round(performance.now()-state.start)});
        state.start=0;
      }
      if(f?.method)return;
      const pending=state.pending.get(f?.id);
      if(!pending)return;
      state.pending.delete(f.id);
      record(pending.method,{proc:state.proc,ms:+(performance.now()-pending.at).toFixed(2),
        code:f.error?(Number.isSafeInteger(f.error.code)?f.error.code:"other"):0});
    });
    return stream;
  };
  cp.spawn=function(file,args){
    const child=spawn.apply(this,arguments);
    if(args?.[0]==="app-server"){
      const proc=Date.now();
      record(args.includes("features.system_proxy_fallback=false")?"direct":"standard",{proc});
      const state={pending:new Map(),start:0,proc};
      sessions.set(child.stdout,state);
      const write=child.stdin.write;
      child.stdin.write=function(data){
        const head=typeof data==="string"&&data.slice(0,95).match(/^\{"id":(\d+),"method":"(initialize|config\/read|account\/read|model\/list|thread\/start|mcpServerStatus\/list|turn\/start)"/);
        if(head){
          const at=performance.now();
          if(head[2]==="turn/start")state.start=at;
          state.pending.set(Number(head[1]),{method:head[2],at});
        }
        return write.apply(this,arguments);
      };
      child.once("close",()=>record("closed",{proc}));
    }
    if(require("node:path").basename(file)==="codex-direct-check.exe"){
      const start=performance.now();
      child.once("close",code=>record("probe",{code,ms:Math.round(performance.now()-start)}));
    }
    return child;
  };
  require("node:module").syncBuiltinESMExports();
  require(real);
}
const [base,id,mode,auth]=process.argv.slice(2);
const here=import.meta.dirname,root=realpathSync(base);
assert.equal(basename(root),"prod-a");
assert.equal(basename(join(here,"../../..")),"qa-run");
assert.equal(mode,"chat");
assert(!existsSync(join(root,".git")));
assert(/^tt-[mw]livetrace[a-z0-9-]+$/.test(id));
assert.equal(auth,"--authorized-codex");
const rt=realpathSync(process.env.QA1515_RUNTIME);
assert.equal(basename(rt),"runtime");
const out=join(dirname(root),id+"-runs.json");
assert(!existsSync(out));
const scratch=mkdtempSync(join(here,id+"-"));
const info=statSync(scratch,{bigint:true});
const log=join(scratch,"events.ndjson");
const entry=join(scratch,"diagnostic.mjs");
try{
  for(const f of readdirSync(rt).filter(f=>/^[a-z-]+\.cjs$/.test(f))){
    const type=f==="execution-worker.cjs"?"execution":f==="codex-status-worker.cjs"?"status":"other";
    const file=join(rt,f);
    assert.equal(realpathSync(file),file);
    const wrapper="("+observe.toString()+")(..."+JSON.stringify([file,log,type])+");\n";
    writeFileSync(join(scratch,f),wrapper,{flag:"wx",mode:0o600});
  }
  const code=readFileSync(join(here,"live-ui15.mjs"),"utf8");
  const needle="JSON.stringify(rt)";
  assert.equal(code.split(needle).length,2);
  writeFileSync(entry,code.replace(needle,()=>JSON.stringify(JSON.stringify(scratch))),{flag:"wx",mode:0o600});
  await import(pathToFileURL(entry).href);
  const data=JSON.parse(readFileSync(out,"utf8"));
  const trace=readFileSync(log,"utf8").trim().split(/\r?\n/).map(s=>JSON.parse(s));
  assert(!data.trace && trace.length>0);
  assert.equal(realpathSync(out),out);
  assert.equal(statSync(out).nlink,1);
  writeFileSync(out,JSON.stringify({...data,trace})+"\n");
}finally{
  const current=statSync(scratch,{bigint:true});
  if(realpathSync(scratch)===scratch && current.ino===info.ino && current.dev===info.dev)rmSync(scratch,{recursive:true});
}
