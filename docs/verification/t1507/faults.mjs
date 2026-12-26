// 只用于隔离的正式构建。测试模型从不转发请求，不保存提示词、工具参数或模型原文。
import assert from "node:assert/strict";
export const faultModes = ["rate-limit", "invalid-tool"];

export function sendFault(mode, res, row, index, data, tools) {
  assert(faultModes.includes(mode));
  const invalid = mode === "invalid-tool";
  if (invalid) {
    row.offered = tools.some(t => t.type==="function" && t.name==="skill_read");
    const outputs = data.input.filter(t => t.type==="function_call_output");
    row.invalid = outputs.filter(t => JSON.stringify(t.output).includes("invalid_input")).length;
    row.outputs = outputs.length;
  }
  row.end = Date.now();
  // 第五次到来表明没有在目标预算内停止，用明确拒绝结束实验，不发起实际工具操作。
  if (!invalid || index>4 || !row.offered) {
    row.status = invalid ? 400 : 429;
    res.writeHead(row.status, {"content-type":"application/json"});
    return res.end(JSON.stringify({ error: invalid
      ? {type:"invalid_request_error",code:"invalid_request",message:"local-tool-probe"}
      : {type:"rate_limit_error",code:"rate_limit_exceeded",message:"local-rate-probe"} }));
  }
  row.status = 200;
  res.writeHead(200,{"content-type":"text/event-stream"});
  const emit = (type, rest) => res.write("event: "+type+"\ndata: "+JSON.stringify({type,...rest})+"\n\n");
  const id = "resp_"+index;
  const item = {
    type:"function_call",id:"fc_"+id,call_id:"call_"+id,name:"skill_read",
    arguments:JSON.stringify({skillId:index}),
  };
  emit("response.created",{response:{id,status:"in_progress",output:[]}});
  emit("response.output_item.added",{output_index:0,item:{...item,arguments:""}});
  emit("response.output_item.done",{output_index:0,item:{...item,status:"completed"}});
  emit("response.completed",{response:{id,status:"completed",output:[item],usage:{input_tokens:2,output_tokens:3,total_tokens:5}}});
  return res.end();
}
export function checkStop(mode, page) {
  assert(faultModes.includes(mode));
  assert.equal(page.trusted,true);
  assert.equal(page.setupResponses.at(-1),200);
  for(const [i,state] of [page.stopped,page.reloaded].entries()) {
    assert.equal(state.posts,i===0?1:0);
    assert.equal(state.prompts,1);
    assert.equal(state.stopped,true);
    assert.equal(state.retry,false);
    assert.equal(state.task,true);
    assert.deepEqual(state.inspection,{reads:1,commands:0,chats:0,samePage:true,verified:true});
    assert.doesNotMatch(state.text??"",/local-(?:rate|tool)-probe/);
    if (mode==="rate-limit") {
      assert.equal(state.automatic,false);
      assert.equal(state.hasAnswer,false);
      assert.match(state.text,/请求受限.*429/);
    } else {
      assert.equal(state.hasNotice,true);
      assert.match(state.text,/已停止自动调用/);
    }
  }
}
export function checkFault(page, round, platform, build, mode) {
  checkStop(mode,page);
  assert(build && round.build===build);
  assert.equal(round.os,platform);
  assert.equal(round.mode,mode);
  const rate = mode==="rate-limit";
  assert.equal(round.runs.length,rate?1:4);
  for (const [i,r] of round.runs.entries()) {
    assert(r.bytes>0 && r.end>=r.start);
    assert.equal(r.status,rate?429:200);
    if (rate) assert.deepEqual(r.catalog,{positioning:true,publicSearch:true,paidQuery:false});
    else {
      assert.equal(r.offered,true);
      assert.equal(r.invalid,i);
      assert.equal(r.outputs,i);
    }
  }
}
