// 在只读随包执行器外按方法采样。只取官方模型目录文件的修改时间，不打开目录内容或登录材料。
import assert from "node:assert/strict";
import {readFileSync,writeFileSync,unlinkSync,existsSync} from "node:fs";
import {join,basename} from "node:path";
import {pathToFileURL} from "node:url";
import {randomUUID} from "node:crypto";

function observe(source) {
  const replace=(s,a,b)=>{
    if(s.split(a).length!==2)throw Error("诊断入口已变化");
    return s.replace(a,()=>b);
  };
  source=replace(source,"const waiting=new Map();",String.raw`const waiting=new Map();
        const env=arguments[2]?.env??{};
        const path=require("node:path");
        const root=env.CODEX_HOME||(env.USERPROFILE||env.HOME?path.join(env.USERPROFILE||env.HOME,".codex"):null);
        waiting.age=()=>{
          try{
            if(!root||!path.isAbsolute(root))return null;
            const s=fs.lstatSync(path.join(root,"models_cache.json"));
            return s.isFile()&&!s.isSymbolicLink()?Math.round(Date.now()-s.mtimeMs):null;
          }catch{return null}
        };`);
  source=replace(source,"{method:info[2],at:performance.now()}","{method:info[2],at:performance.now(),before:info[2]==='thread/start'?waiting.age():undefined}");
  return replace(source,"{method:request.method,ms,code}","{method:request.method,ms,code,...(request.method==='thread/start'?{before:request.before,after:waiting.age()}:{})}");
}

const lab=import.meta.dirname,root=join(lab,"../../..");
assert.equal(basename(root),"qa-run");
assert(!existsSync(join(root,".git")));
const source=readFileSync(join(lab,"trace-pack.mjs"),"utf8");
const from='read("trace-candidate.cjs")';
assert.equal(source.split(from).length,2);
const scratch=join(lab,"time-"+randomUUID()+".mjs");
writeFileSync(scratch,source.replace(from,()=>"("+observe.toString()+")("+from+")"),{flag:"wx",mode:0o600});
try {
  await import(pathToFileURL(scratch).href);
}finally{unlinkSync(scratch)}
