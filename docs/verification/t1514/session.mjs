// 在独立副本 qa-run 下运行。只开临时线程，不请求模型，不输出账号信息或命令行参数。
import assert from "node:assert/strict";
import { basename, resolve, join } from "node:path";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { createHash } from "node:crypto";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import cp from "node:child_process";
const root = process.cwd(), worker = join(root,"ai-worker");
assert.equal(basename(root), "qa-run");
assert(!existsSync(join(root,".git")));
const [mode,n] = process.argv.slice(2);
const count=Number(n);
assert(["--local","--reverse"].includes(mode));
assert(Number.isInteger(count)&&count>0&&count<=12);
const req=createRequire(join(worker,"package.json"));
const {build}=req("esbuild");
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const staged = async name => {
  const bytes = await readFile(join(root,"desktop/frontend/runtime",name));
  assert(bytes.equals(await readFile(join(worker,"dist",name))));
  return bytes;
};
const bundle = await staged("execution-worker.cjs");
const probe = process.platform==="win32"?await staged("codex-direct-check.exe"):null;
const digest = probe?sha(probe):"";
if (probe) assert(bundle.includes(digest));
const make=async (src,name) => {
  const outfile=join(worker,"dist","observe-"+name+".cjs");
  const entry=join(worker,src,"codex-app-server.ts");
  await build({entryPoints:[entry],outfile,bundle:true,platform:"node",target:"node24",format:"cjs",logLevel:"error",define:{__CREATOROS_DIRECT_PROBE_SHA256__:JSON.stringify(digest)}});
  return req(outfile);
};
const now=()=>performance.now(), elapsed=t=>+(now()-t).toFixed(2);
let current;
const spawn=cp.spawn;
cp.spawn = function(file,args,opts) {
  const row=current, begin=now();
  const app = args?.[0]==="app-server";
  const check=basename(file)==="codex-direct-check.exe";
  const child=spawn.apply(this,arguments);
  if (row&&app) {
    row.starts++;
    if(args.includes("features.system_proxy_fallback=false"))row.direct++;
    child.once("close",()=>row.closed++);
  }
  if (row&&check) {
    row.checks++;
    child.once("close",(code)=>{row.checkMs=elapsed(begin);row.checkExit=code;row.checkClosed++});
  }
  return child;
};
syncBuiltinESMExports();
const versions={setup:await make("comparison","setup"),candidate:await make("src/execution","candidate")};
const rows=[];
for(const code of Object.values(versions)){
  assert.equal(code.CODEX_RUNTIME_VERSION,"0.159.3");
  const request=code.CodexRpcSession.prototype.request;
  code.CodexRpcSession.prototype.request=async function(method,params,...rest){
    const row=current, start=now();
    assert(["initialize","config/read","account/read","thread/start","mcpServerStatus/list"].includes(method));
    if(method==="account/read") {
      assert.deepEqual(params,{refreshToken:false});
      row.preAccount??=elapsed(row.begin);
    }
    let out;
    try {
      out=await request.call(this,method,params,...rest);
    } catch (error) {
      (row.failures??=[]).push({method,ms:elapsed(start),
        code:Number.isSafeInteger(error?.rpcCode)?error.rpcCode:null});
      throw error;
    }
    if(method==="config/read"){
      row.configs++;
      if(out.config?.features?.system_proxy_fallback===false && out.origins?.["features.system_proxy_fallback"]?.name?.type==="sessionFlags")row.applied++;
    }
    if(method==="account/read"){
      row.account.push(elapsed(start));
      row.routed=Boolean(out.workspaceRouting);
    }
    if(method==="thread/start")row.thread=elapsed(start);
    return out;
  };
}
for(let round=1;round<=count;round++){
  const order=["setup","candidate"];
  if((round%2===0)!==(mode==="--reverse"))order.reverse();
  for(const version of order){
    const code=versions[version];
    const dir=await mkdtemp(join(tmpdir(),"c14-pairs-"));
    const row=current={version,round,starts:0,closed:0,configs:0,checks:0,checkClosed:0,direct:0,applied:0,account:[],ok:false,begin:now()};
    let session;
    try{
      const signal=AbortSignal.timeout(120000);
      session=await code.createControlledCodexSession(dir,signal,undefined,false,true,false,"fresh-text");
      row.ready=elapsed(row.begin);
      assert(row.routed&&session.authenticated&&session.defaultModelEndpoint);
      const state=await session.rpc.request("thread/start",code.codexThreadParameters(dir,[]));
      await code.verifyCodexThreadMcp(session.rpc,state.thread.id,session.mcpNames);
      row.verified=elapsed(row.begin);
      row.ok=true;
    } catch(error) {
      row.error=/^CODEX_[A-Z_]+$/.test(error?.code)?error.code:"OTHER";
    } finally {
      await session?.rpc.close();
      row.total=elapsed(row.begin);
      delete row.begin;
      await rm(dir,{recursive:true,force:true});
      rows.push(row);
      current=null;
    }
    if (!row.ok) break;
  }
  if(!rows.at(-1).ok)break;
}
console.log(JSON.stringify({os:process.platform,arch:process.arch,node:process.version,bundle:sha(bundle),probe:digest,codex:versions.candidate.CODEX_RUNTIME_VERSION,mode,rows}));
if(rows.some(r=>!r.ok||r.starts!==r.closed||r.direct!==r.applied||r.checks!==r.checkClosed))process.exitCode=1;
