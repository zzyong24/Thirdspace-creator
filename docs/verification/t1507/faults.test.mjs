import assert from "node:assert/strict";
import test from "node:test";
import { checkFault, checkStop, sendFault } from "./faults.mjs";
const flag = { positioning:true, publicSearch:true, paidQuery:false };
const state = (rate, posts) => ({
  posts, prompts: 1, stopped: true, retry: false, task: true,
  inspection:{reads:1,commands:0,chats:0,samePage:true,verified:true},
  ...(rate ? { automatic:false,hasAnswer:false,text:"请求受限（429），已停止自动请求。" } :
    { text:"已停止自动调用", hasNotice:true }),
});
const page = rate => ({
  setupResponses:[200], trusted:true, stopped:state(rate,1), reloaded:state(rate,0)
});
function upstream(mode,n) {
  const rows = [], bodies = [];
  for(let i=1;i<=n;i++){
    const row = {start:Date.now(),bytes:100};
    const req = { input: Array.from({length:i-1},()=>({type:"function_call_output",output:'{"error":"invalid_input"}'})) };
    const res = {
      writeHead(status){ row.status=status; },
      write(data){ bodies.push(data); },
      end(data){ if(data) bodies.push(data); },
    };
    if(mode==="rate-limit") row.catalog = flag;
    sendFault(mode,res,row,i,req,[{type:"function",name:"skill_read"}]);
    rows.push(row);
  }
  return {round:{runs:rows,mode,build:"not-live",os:"darwin"},bodies};
}
test("定位限流不重发，刷新仍能查到原任务",()=>{
  const {round,bodies}=upstream("rate-limit",1);
  assert.equal(round.runs[0].status,429);
  assert.equal(JSON.parse(bodies[0]).error.code,"rate_limit_exceeded");
  checkFault(page(true),round,"darwin","not-live","rate-limit");
  for(const patch of [{automatic:true},{hasAnswer:true},{posts:1},{retry:true},{task:false},{text:"请求受限 429 local-rate-probe"}]){
    const p=page(true); Object.assign(p.reloaded,patch);
    assert.throws(()=>checkStop("rate-limit",p));
  }
  assert.throws(()=>checkFault(page(true),upstream("rate-limit",2).round,"darwin","not-live","rate-limit"));
});
test("连续错误工具参数只允许四次受控请求，核对拒绝回执，防止撞上实验兜底",()=>{
  const {round,bodies}=upstream("invalid-tool",4);
  assert.equal(bodies.length,16);
  assert.match(bodies[2],/skillId/);
  checkFault(page(false),round,"darwin","not-live","invalid-tool");
  for(const mode of ["rate-limit","invalid-tool"]) {
    const untrusted=page(mode==="rate-limit"); untrusted.trusted=false;
    assert.throws(()=>checkStop(mode,untrusted));
  }
  const fifth=upstream("invalid-tool",5);
  assert.equal(fifth.round.runs[4].status,400);
  assert.throws(()=>checkFault(page(false),fifth.round,"darwin","not-live","invalid-tool"));
  round.runs[2].invalid=0;
  assert.throws(()=>checkFault(page(false),round,"darwin","not-live","invalid-tool"));
});
test("故障证据必须匹配系统、构建、模式，刷新不得漏报",()=>{
  const {round}=upstream("rate-limit",1);
  const p=page(true);
  assert.throws(()=>checkFault(p,round,"win32","not-live","rate-limit"));
  assert.throws(()=>checkFault(p,round,"darwin","another","rate-limit"));
  assert.throws(()=>checkFault(p,round,"darwin","not-live","invalid-tool"));
  assert.throws(()=>checkStop("invalid-tool",p));
  assert.throws(()=>checkStop("rate-limit",{...p,reloaded:{}}));
});
test("核对必须回读任务，不能跳去定时作业、重发或修改执行",()=>{
  for(const entry of ["stopped","reloaded"]) {
    for(const field of [{reads:0},{commands:1},{chats:1},{samePage:false},{verified:false}]) {
      const p=page(true);
      Object.assign(p[entry].inspection,field);
      assert.throws(()=>checkStop("rate-limit",p));
    }
  }
});
