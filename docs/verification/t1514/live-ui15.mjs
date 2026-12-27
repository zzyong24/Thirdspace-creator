// 与 package-ui15 同一隔离生产界面。仅使用原有的本机 Codex 登录和系统网络配置。
// 不读取或复制凭据，不修改模型或网络配置。保留测试库、回环握手、权限与关闭过程。
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {basename,join,dirname,isAbsolute} from "node:path";
import {homedir} from "node:os";
import {writeFileSync,readFileSync,existsSync,realpathSync,unlinkSync} from "node:fs";
import {pathToFileURL} from "node:url";
const [base,id,mode,live]=process.argv.slice(2);
const root=realpathSync(base);
assert(/^tt-[mw]live[a-z0-9-]+$/.test(id)&&basename(root)==="prod-a"&&!existsSync(join(root,".git")));
assert.equal(live,"--authorized-codex");
assert.equal(mode,"chat");
const rt=realpathSync(process.env.QA1515_RUNTIME);
assert.equal(basename(rt),"runtime");
const file=join(rt,"execution-worker.cjs");
assert.equal(realpathSync(file),file);
const digest=()=>createHash("sha256").update(readFileSync(file)).digest("hex");
const before=digest();
assert.equal(before,process.env.QA1515_SHA256);
const codeHome=process.env.CODEX_HOME || join(homedir(),".codex");
assert(isAbsolute(codeHome)&&existsSync(codeHome));
process.env.CODEX_HOME=codeHome;
const lab=join(root,"docs/verification/t1507"),svc=join(root,"docs/verification/t1502");
const replace=(s,a,b)=>{assert.equal(s.split(a).length,2,"夹具已变化");return s.replace(a,()=>b)};
let test=replace(readFileSync(join(lab,"ui-base.mjs"),"utf8").replaceAll("\r\n","\n"),'join(root, "ai-worker/ui-base")',JSON.stringify(rt));
test=replace(test,"../t1502/app-service.mjs","../t1502/"+id+".mjs");
assert(test.includes('const root = realpathSync(base)'));
const readCalls=async(root,rt,marker)=>{
 const {createRequire}=await import('node:module');
 const {join,resolve}=await import("node:path");
 const fs=await import("node:fs");
 const base=resolve(rt,"db");
 if (fs.readFileSync(join(rt,'isolated-creatoros-1502'),'utf8')!==marker ||
     fs.realpathSync(base)!==base || !fs.existsSync(join(base,"PG_VERSION")))throw Error("隔离库未就绪");
 const {PGlite}=createRequire(join(root,"backend/package.json"))("@electric-sql/pglite");
 const db=new PGlite(base);
 try{
   const {rows}=await db.query("SELECT t.status AS task,c.status AS call, t.attempt, c.sequence, t.payload->'codexCalls'->c.id->'modelFacts'->>'model' AS model,t.payload->'codexCalls'->c.id->'modelFacts'->>'modelProvider' AS provider, t.last_error_code AS code FROM execution_calls c JOIN execution_tasks t ON c.execution_task_id=t.id ORDER BY t.created_at,c.sequence");
   return rows.map(r=>({task:/^[a-z_]{2,32}$/.test(r.task)?r.task:null,call:/^[a-z_]{2,32}$/.test(r.call)?r.call:null,
   attempt:r.attempt,sequence:r.sequence,model:/^gpt-[.a-z0-9-]{1,40}$/.test(r.model)?r.model:null,
   provider:r.provider==="openai"?"openai":null,code:/^[A-Z_]{3,65}$/.test(r.code)?r.code:null}));
 }finally{await db.close()}
};
test=replace(test,"          runs,\n          codes,","          runs,\n          calls:await ("+readCalls.toString()+")(root,rt,marker),\n          codes,");
let server=readFileSync(join(svc,"app-service.mjs"),"utf8").replaceAll("\r\n","\n");
server=replace(server,'CODEX_HOME: join(rt, "codex"),','CODEX_HOME: process.env.CODEX_HOME,');
const proxy=['  HTTP_PROXY: "http://127.0.0.1:9",','  HTTPS_PROXY: "http://127.0.0.1:9",','  NO_PROXY: "localhost,127.0.0.1",'].join("\n");
server=replace(server,proxy,'  ...Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(?:https?_proxy|no_proxy|all_proxy|ssl_cert_file|ssl_cert_dir)$/i.test(k))),');
server=replace(server,'line.slice(0, 1500)','(line.match(/(?:CHAT|MODEL|EXECUTION|CODEX|CREATOROS)_[A-Z_]{4,}/g)??[]).join(" ")');
console.log("核对执行器",before);
delete process.env.QA1515_RUNTIME;
delete process.env.QA1515_SHA256;
const launcher=join(lab,id+"-source.mjs");
const local=join(svc,id+".mjs");
writeFileSync(local,server,{flag:"wx",mode:0o600});
try{
  writeFileSync(launcher,test,{flag:"wx",mode:0o600});
  try{await import(pathToFileURL(launcher).href)}finally{unlinkSync(launcher)}
}finally{
 unlinkSync(local);
 assert.equal(before,digest());
}
