// 在隔离副本 frontend 下使用安装包中的 creatoros-server 运行。输出计数、版本及拒绝状态。
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {spawnSync} from "node:child_process";
import {existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync} from "node:fs";
import {join,basename,dirname} from "node:path";
import {tmpdir} from "node:os";
const rt=realpathSync(process.env.CREATOROS_RUNTIME_ROOT);
const bench=realpathSync("..");
assert(!existsSync(join(bench,".git")) && basename(bench)==="qa-run" && basename(process.cwd())==="frontend");
assert.equal(process.argv[2],"--isolated");
for(const key of ["CREATOROS_DB_DIR","DATABASE_URL","PGHOST","PGDATABASE"])assert(!process.env[key]);
const aliases=join(dirname(bench),"ui/prod-a/frontend/.next/standalone/frontend/.next/node_modules");
const dir=mkdtempSync(join(tmpdir(),"qa-release-1514-"));
const entry=join(rt,"frontend/runtime/execution-worker.cjs");
const hash=()=>createHash("sha256").update(readFileSync(entry)).digest("hex");
const before=hash();
const env={...process.env};
const verify=join(bench,"docs/verification");
const run=(step,...argv)=>{
  console.error("检查",step);
  const result=spawnSync(process.execPath,argv,{cwd:process.cwd(),env,windowsHide:true,encoding:"utf8",timeout:660000});
  if(result.error || result.status!==0) {
    console.error(step, result.error?.code,result.signal,result.status);
    console.error(result.stderr?.slice(-1400));
    process.exitCode=1;
    throw Error(step);
  }
  return result.stdout.trim().split(/\r?\n/);
};
try {
  for(const [key,suffix] of Object.entries({HOME:"",USERPROFILE:"",APPDATA:"AppData/Roaming",LOCALAPPDATA:"AppData/Local",CREATOROS_APP_DATA_DIR:"app",TEMP:"temp",TMP:"temp",TMPDIR:"temp",CODEX_HOME:"codex"})){
    env[key]=join(dir,suffix);
    mkdirSync(env[key],{recursive:true});
  }
  Object.assign(env,{TSX_DISABLE_CACHE:"1",NEXT_TELEMETRY_DISABLED:"1",NODE_PATH:"",CREATOROS_RUNTIME_ROOT:rt,
    HTTP_PROXY:"http://127.0.0.1:9",HTTPS_PROXY:"http://127.0.0.1:9",NO_PROXY:"127.0.0.1,localhost"});
  const moduleCount=run("依赖",join(verify,"t1499/check-externals.mjs"),rt,aliases).filter(x=>x.startsWith("OK ")).length;
  assert(moduleCount>0);
  const tools=JSON.parse(run("媒体工具",join(verify,"t1499/check-packaged-tools.mjs"),rt,dir).at(-1));
  const sample=run("工作进程",join(verify,"t1499/check-workers.mjs"),rt,dir,"--probe");
  const workers=sample.filter(x=>x.startsWith("worker ")).map(x=>x.split(" ")[1]).sort();
  assert(workers.includes("execution-worker.cjs"));
  const chat=sample.filter(x=>x.startsWith("{")).map(x=>JSON.parse(x));
  assert.deepEqual(chat.map(x=>x.engine),["codex","pi"]);
  const preflight=JSON.parse(run("账号预检","--import","tsx",join(verify,"t1509/precheck.mts"),"--isolated")
    .find(x=>x.startsWith("PREFLIGHT1511 ")).slice("PREFLIGHT1511 ".length));
  assert.equal(before,preflight.workerHash);
  assert.equal(hash(),before);
  console.log(JSON.stringify({os:process.platform,node:process.version,moduleCount,workers,chat,tools,preflight}));
}finally{
  rmSync(dir,{recursive:true,force:true,maxRetries:8,retryDelay:200});
}
