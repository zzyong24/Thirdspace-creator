// 只核对已归档的试验，不连接服务，也不读取原请求或用户资料。
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
const read = path => JSON.parse(readFileSync(new URL(path,import.meta.url),"utf8"));
const trials = read("./flow.json");
const mac = read("./visible-copy.json");
const win = read("./windows-service.json");
assert.equal(win.commit_sha,mac.commit_sha);
assert.deepEqual(win.captures,mac.captures);
assert.equal(trials.length,4);
const builds = new Set(trials.map(row => row.commit));
assert.equal(builds.size,2);
assert(builds.has(mac.commit_sha));
for (const commit of builds) {
  assert.deepEqual(trials.filter(row=>row.commit===commit).map(row=>row.platform).sort(),["Windows","macOS"]);
}
const median = values => {
  const data = [...values].sort((a,b) => a-b);
  return +((data[(data.length-1)>>1] + data[data.length>>1]) / 2).toFixed(2);
};
for (const trial of trials) {
  const {platform,commit,verified,distinct,requests,timings,catalogs} = trial;
  assert.deepEqual(trial.setupResponses,[200]);
  assert.equal(verified,11);
  assert.equal(distinct,verified);
  assert.equal(requests,verified);
  assert.equal(timings.length,verified);
  assert.equal(catalogs.length,1);
  assert.deepEqual(catalogs[0],{positioning:true,publicSearch:true,paidQuery:false,count:requests});
  for (const row of timings) {
    assert(row.trusted && row.posts===1 && row.first>0 && row.frame>=row.first && row.clickFrameMs>0);
    assert(row.intervals>0 && row.gapsOver50>=0 && row.longCount>=0);
    assert(row.headers>0 && row.streamEnd>=row.headers && row.streamEnd<=row.first);
  }
  const sum = field => timings.reduce((a,b)=>a+b[field],0);
  const warm = timings.slice(1);
  console.log(JSON.stringify({
    platform,commit:commit.slice(0,9),verified,requests,paidOffered:0,
    coldMs:timings[0].first,medianMs:median(warm.map(x=>x.first)),
    warmMaxMs:Math.max(...warm.map(x=>x.first)),clickFrameMedianMs:median(warm.map(x=>x.clickFrameMs)),
    within2s:warm.filter(x=>x.first<=2000).length,headersMs:median(warm.map(x=>x.headers)),
    afterStreamMs:median(warm.map(x=>x.first-x.streamEnd)),longestFrameMs:Math.max(...timings.map(x=>x.maxIntervalMs)),
    intervals:sum("intervals"),gapsOver50:sum("gapsOver50"),longTasks:sum("longCount"),
  }));
}
for (const [file,data] of [["macOS",mac],["Windows",win]]) {
  assert.equal(data.captures.length,6);
  assert(data.captures.every(row => row.errors.length===0 && row.disabled && row.text.includes("可选")));
  assert.deepEqual(new Set(data.captures.map(row=>row.viewport.width)), new Set([800,1440,3440]));
  console.log(file, data.captures.length, "个定位页面检查点通过");
}
