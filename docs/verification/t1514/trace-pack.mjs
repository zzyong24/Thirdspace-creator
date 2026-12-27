// 只在单独的 qa-run 执行。复用 prepare.mjs --trace 的入口，从磁盘加载未修改的随包 worker。
import assert from "node:assert/strict";
import {createHash, randomUUID} from "node:crypto";
import {basename, join, resolve} from "node:path";
import {existsSync, readFileSync, realpathSync, rmSync, writeFileSync} from "node:fs";
import {pathToFileURL} from "node:url";
const [mode, count] = process.argv.slice(2);
assert.equal(mode,"--live-gpt-6.1-sol");
assert(Number(count)>0 && Number(count)<=6 && Number.isInteger(Number(count)));
const root=realpathSync(".."), lab=join(root,"docs/verification/t1514");
assert(!existsSync(join(root,".git")) && basename(root)==="qa-run" && basename(process.cwd())==="frontend");
for(const key of ["CREATOROS_DB_DIR","DATABASE_URL","PGHOST","PGDATABASE"])assert(!process.env[key]);
const entry=join(realpathSync(process.env.CREATOROS_RUNTIME_ROOT),"frontend/runtime/execution-worker.cjs");
assert.equal(realpathSync(entry),entry);
const hash=()=>createHash("sha256").update(readFileSync(entry)).digest("hex");
const before=hash();
console.log("执行器 SHA-256",before);
const replace=(s,from,to)=>{
  assert.equal(s.split(from).length,2);
  return s.replace(from,()=>to);
};
const file="trace-pack-"+randomUUID();
const read=name=>readFileSync(join(lab,name),"utf8");
const wrapper=replace(read("trace-candidate.cjs"),JSON.stringify(join(root,"ai-worker/dist/execution-worker.cjs")),JSON.stringify(entry));
// POSIX 上计数文件的绝对路径也包含入口相对路径。必须匹配完整字符串字面量。
const trial=replace(read("native-turn-trace-candidate.mts"),JSON.stringify("docs/verification/t1514/trace-candidate.cjs"),JSON.stringify("docs/verification/t1514/"+file+".cjs"));
const script=replace(trial,JSON.stringify(join(lab,"trace-candidate.cjs.counts")),JSON.stringify(join(lab,file+".cjs.counts")));
const prefix=join(lab,file);
writeFileSync(prefix+".cjs",wrapper,{flag:"wx",mode:0o600});
try {
  writeFileSync(prefix+".mts",script,{flag:"wx",mode:0o600});
  process.argv=[process.execPath,prefix+".mts","..",mode,count,"--second-set"];
  await import(pathToFileURL(prefix+".mts").href);
} finally {
  for(const ext of [".mts",".cjs.counts.rpc",".cjs.counts",".cjs"])rmSync(prefix+ext,{force:true});
  assert.equal(hash(),before);
}
