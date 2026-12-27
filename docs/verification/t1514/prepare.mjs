// 在 T-1513 的独立副本准备比较入口。常规组只计进程；--trace 单列 RPC 耗时和协议错误码。
import assert from "node:assert/strict";
import {basename,join} from "node:path";
import {existsSync,readFileSync,writeFileSync,mkdirSync} from "node:fs";
import {createHash} from "node:crypto";
const root=process.cwd();
const trace=process.argv.includes("--trace");
assert(basename(root)==="qa-run"&&!existsSync(join(root,".git")));
const lab=join(root,"docs/verification/t1514");
const prev=join(root,"docs/verification/t1513");
const dist=join(root,"ai-worker/dist");
const name="execution-worker.cjs";
const sha=v=>createHash("sha256").update(v).digest("hex");
const read=p=>readFileSync(p,"utf8");
const entry=join(dist,name);
const runtime=join(root,"desktop/frontend/runtime");
assert.equal(sha(readFileSync(entry)),sha(readFileSync(join(runtime,name))));
const probe="codex-direct-check.exe";
if(process.platform==="win32"){
  const digest=sha(readFileSync(join(runtime,probe)));
  assert.equal(digest,sha(readFileSync(join(dist,probe))));
  assert(read(entry).includes(digest));
}else assert(!existsSync(join(runtime,probe)));
mkdirSync(lab,{recursive:true});
const observe = function(real,trace) {
  const cp=require("node:child_process");
  const fs=require("node:fs");
  const log=__filename+".counts";
  const record=what=>fs.appendFileSync(log,what,{encoding:"ascii",mode:0o600});
  record("W");
  const spawn=cp.spawn;
  const sessions=new WeakMap();
  if(trace) {
    const rl=require("node:readline");
    const original=rl.createInterface;
    rl.createInterface=function(options){
      const stream=original.apply(this,arguments);
      const waiting=sessions.get(options?.input);
      if(waiting)stream.on("line",line=>{
        if(!waiting.size)return;
        // 只暂取响应编号及整数错误码，不转储消息、请求参数、账户、路径或错误正文。
        let f;
        try {f=JSON.parse(line);} catch {return;}
        const request=waiting.get(f?.id);
        if(!request||f.method)return;
        waiting.delete(f.id);
        const ms=+(performance.now()-request.at).toFixed(2);
        const code=f.error ? (Number.isSafeInteger(f.error.code)?f.error.code:"other") : 0;
        fs.appendFileSync(log+".rpc",JSON.stringify({method:request.method,ms,code})+"\n",{mode:0o600});
      });
      return stream;
    };
  }
  cp.spawn=function(file,args){
    const child=spawn.apply(this,arguments);
    if(args?.[0]==="app-server"){
      record(args.includes("features.system_proxy_fallback=false")?"D":"A");
      if(trace){
        const waiting=new Map();
        sessions.set(child.stdout,waiting);
        const write=child.stdin.write;
        child.stdin.write=function(data){
          const info=typeof data==="string"&&data.slice(0,95).match(/^\{"id":(\d+),"method":"(initialize|config\/read|account\/read|thread\/start|mcpServerStatus\/list|turn\/start)"/);
          if(info)waiting.set(Number(info[1]),{method:info[2],at:performance.now()});
          return write.apply(this,arguments);
        };
      }
      child.once("close",()=>record("X"));
    }
    if(require("node:path").basename(file)==="codex-direct-check.exe"){
      record("P");
      child.once("close",code=>record(code===0?"Y":"N"));
    }
    return child;
  };
  require("node:module").syncBuiltinESMExports();
  require(real);
};
for(const [label,rel] of [["base","base/"],["setup","change/"],["candidate",""]]){
  const actual=join(dist,rel,name);
  assert(existsSync(actual));
  const tag=trace?"trace-"+label:label;
  const wrapper=join(lab,tag+".cjs");
  writeFileSync(wrapper,"("+observe.toString()+")("+JSON.stringify(actual)+","+trace+");\n");
  for(const kind of ["through-chat","native-turn"]){
    let script=read(join(prev,kind+"-change.mts")).replace('"./loopback.mts"','"../t1513/loopback.mts"');
    const src="ai-worker/dist/change/"+name;
    assert.equal(script.split(src).length,2);
    script=script.replace(src,"docs/verification/t1514/"+tag+".cjs");
    if(kind==="native-turn"){
      const where="    const submitted = await host.submit";
      assert(script.includes(where));
      script='import {statSync as counterSize,readFileSync as counters} from "node:fs";\nconst counter='+JSON.stringify(wrapper+".counts")+';\n'+script;
      script=script.replace(where,'    const traceStart=counterSize(counter,{throwIfNoEntry:false})?.size??0;\n'+where);
      assert(script.includes("submit: round("));
      const rpcStart='    const rpcStart=counterSize(counter+".rpc",{throwIfNoEntry:false})?.size??0;\n';
      const fields='processes:counterSize(counter,{throwIfNoEntry:false})?counters(counter,"ascii").slice(traceStart):"",'+(trace?
        'rpc:counterSize(counter+".rpc",{throwIfNoEntry:false})?counters(counter+".rpc","ascii").slice(rpcStart).split("\\n").filter(Boolean).map(s=>JSON.parse(s)):[],':'');
      if(trace)script=script.replace(where,rpcStart+where);
      script=script.replace("submit: round(",fields+'submit: round(');
      const failed="rows.push({ elapsed: round(end - start), ok: false, code });";
      assert(script.includes(failed));
      script=script.replace(failed,`
        const rejected = await db.select().from(executionCalls).where(eq(executionCalls.executionTaskId, rec.id));
        const why=rejected[0]?.rejectionCode;
        rows.push({ ${fields}elapsed:round(end-start),ok:false,code,ledger:rejected.length,
          rejected:rejected[0]?.status==="rejected",rejectionCode:/^[A-Z_]{3,70}$/.test(why)?why:null });
        process.exitCode=1;`);
    }
    writeFileSync(join(lab,kind+"-"+tag+".mts"),script);
  }
  console.log(label,sha(readFileSync(actual)));
}
