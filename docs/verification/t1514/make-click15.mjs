// 仅生成点击夹具，不触发浏览器和模型。目标必须是不存在的临时子目录。
import assert from "node:assert/strict";
import {mkdirSync, readFileSync, writeFileSync} from "node:fs";
import {join, resolve} from "node:path";
import {fileURLToPath} from "node:url";
const root=new URL("../",import.meta.url);
const source=f=>readFileSync(new URL(f,root),"utf8").replaceAll("\r\n","\n");
const replace=(s,a,b)=>{
  assert.equal(s.split(a).length,2,"上游夹具已变化");
  return s.replace(a,()=>b);
};
const folder=resolve(process.argv[2]);
let experiment=source("t1497/verify-model-flow.mjs");
experiment=replace(experiment,"p.waitForFunction(fn, v, { timeout: 45_000 })","p.waitForFunction(fn, v, { timeout: 120_000 })");
const first=': "第" + (i + 1) + "轮。把 48 条素材平均分给 6 组，每组分到几条？';
experiment=replace(experiment,first+'";',first+'请严格按格式「48 除以 6 等于 N，每组分到 N 条素材。」直接作答。请把两处 N 换成正确的阿拉伯数字，不要加引号、Markdown、其他文字或调用工具。";');
experiment=replace(experiment,'JSON.stringify(diag) + " " + String(e).slice(0, 160)','JSON.stringify({path:diag.path}) + " " + String(e).slice(0, 160)');
let entry=source("t1507/click-round.mjs");
entry=replace(entry,'"./faults.mjs"',JSON.stringify(fileURLToPath(new URL("t1507/faults.mjs",root))));
entry=replace(entry,"../t1497/verify-model-flow.mjs","./ego-live15.mjs");
mkdirSync(folder,{mode:0o700});
for (const [name,code] of [["ego-live15.mjs",experiment],["live-click15.mjs",entry]]){
  writeFileSync(join(folder,name),code,{flag:"wx",mode:0o600});
}
