// 从 T-1514 的独立生产构建调用 T-1507 的页面验收。只替换执行器定位并核对来源，不更改页面、请求或断言。
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {basename,join,dirname} from "node:path";
import {writeFileSync,readFileSync,existsSync,realpathSync,unlinkSync} from "node:fs";
import {pathToFileURL} from "node:url";
const [base,id]=process.argv.slice(2);
const root=realpathSync(base);
assert(/^tt-[mw][a-z0-9-]+$/.test(id)&&basename(root)==="prod-a"&&!existsSync(join(root,".git")));
const rt=realpathSync(process.env.QA1515_RUNTIME);
assert.equal(basename(rt),"runtime");
const file=join(rt,"execution-worker.cjs");
assert.equal(realpathSync(file),file);
const digest=()=>createHash("sha256").update(readFileSync(file)).digest("hex");
const before=digest();
assert.equal(before,process.env.QA1515_SHA256);
const lab=join(root,"docs/verification/t1507");
const script=readFileSync(join(lab,"ui-base.mjs"),"utf8");
const term='join(root, "ai-worker/ui-base")';
assert.equal(script.split(term).length,2);
const test=join(lab,id+"-source.mjs");
console.log("已核对执行器",before);
delete process.env.QA1515_RUNTIME;
delete process.env.QA1515_SHA256;
writeFileSync(test,script.replace(term,()=>JSON.stringify(rt)),{flag:"wx",mode:0o600});
try{
 await import(pathToFileURL(test).href);
}finally{
 unlinkSync(test);
 assert.equal(before,digest());
}
