// 在 qa-run 复用 session.mjs。只读目录文件时间，绝不创建、复制、触碰或删除用户的模型目录文件。
import assert from "node:assert/strict";
import {basename,join,isAbsolute} from "node:path";
import {lstatSync,existsSync,readFileSync,writeFileSync,unlinkSync} from "node:fs";
import {pathToFileURL} from "node:url";
import {randomUUID} from "node:crypto";
const lab=import.meta.dirname,root=process.cwd();
assert(basename(root)==="qa-run"&&!existsSync(join(root,".git")));
function age(env) {
  const home=env.USERPROFILE||env.HOME;
  const folder=env.CODEX_HOME||(home?join(home,".codex"):null);
  if(!folder||!isAbsolute(folder))return null;
  try {
    const st=lstatSync(join(folder,"models_cache.json"));
    return st.isFile()&&!st.isSymbolicLink()?Math.round(Date.now()-st.mtimeMs):null;
  } catch {return null;}
}
if(process.argv[2]==="--age"){
  console.log(JSON.stringify({age:age(process.env)}));
}else{
  assert.equal(process.argv[2],"--local");
  assert.equal(process.argv[3],"2");
  let template=readFileSync(join(lab,"session.mjs"),"utf8").replaceAll("\r\n","\n");
  const add=(needle,value)=>{
    assert.equal(template.split(needle).length,2,"原始入口已变化");
    template=template.replace(needle,()=>value);
  };
  add("let current;","let current,environment;");
  add("row.starts++;","row.starts++;environment=opts.env;");
  add("let out;","if(method==='thread/start')row.cacheAgeBefore=age(environment);\n    let out;");
  add("row.thread=elapsed(start);","{row.thread=elapsed(start);row.cacheAgeAfter=age(environment);}");
  const dep='import {lstatSync} from "node:fs";import {isAbsolute} from "node:path";\n';
  const file=join(lab,"window-"+randomUUID()+".mjs");
  writeFileSync(file,dep+age.toString()+"\n"+template,{flag:"wx",mode:0o600});
  try{await import(pathToFileURL(file).href)}finally{unlinkSync(file)}
}
