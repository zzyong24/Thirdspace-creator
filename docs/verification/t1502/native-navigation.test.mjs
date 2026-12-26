import test from "node:test";
import { strict as assert } from "node:assert";
import { alignRoute, nativeMetrics } from "./native-navigation.mjs";

test("两端首个 HTML 的同机时间必须与每轮实际点击顺序一致，端口接反不能出数", async () => {
  const { verifyHostOrder } = await import("./native-navigation.mjs");
  const starts = [
    { key:"A", order:"AB", pair:0, now:10 },
    { key:"A", order:"BA", pair:1, now:40 },
    { key:"B", order:"AB", pair:0, now:20 },
    { key:"B", order:"BA", pair:1, now:30 },
  ];
  assert.equal(verifyHostOrder(starts),2);
  assert.throws(() => verifyHostOrder(starts.map(s => ({...s, key:s.key === "A" ? "B" : "A"}))), /顺序/);
  assert.throws(() => verifyHostOrder(starts.slice(1)));
  assert.throws(() => verifyHostOrder(starts.map(s => ({...s, now:5}))));
});

const step = (pair, extra = {}) => ({
  launch: 20, phase: "hot", pair, order: pair % 2 ? "BA" : "AB",
  key: "A", data: { valid: true, routeCount: 1, routeErrors: 0 }, ...extra,
});
const served = (requestId, extra = {}) => ({
  event: "finish", variant:false, page: "/", prefetch: false, search: false, status: 200, requestId,
  responseMs: requestId * 10, ...extra,
});

const matched = (...responses) => [
  ...responses.map(r => ({ ...r, event:"request", status:undefined, responseMs:undefined }))
    .sort((a,b)=>a.requestId-b.requestId),
  ...responses,
];

test("服务按请求编号与页面批次核对，包含热身，排除预取和 HTML 起始页", () => {
  const events = [...matched(served(4), served(2, { prefetch: true }), served(3)), { event: "finish", route: "projects" }];
  const result = alignRoute([step(-1, { phase: "warm" }), step(0)], events, "/");
  assert.equal(result.direct, 2);
  assert.equal(result.prefetch, 1);
  assert.deepEqual(result.times, [30, 40]);
});

test("缓存命中、重复请求、错误响应、页面缺数和重复编号不能按先后勉强配对", () => {
  const steps = [step(0), step(1)], events = matched(served(1), served(2));
  for (const broken of [events.slice(1), [...events, served(3)], matched(served(1), served(2,{status:500})),
    matched(served(1), served(1)), matched(served(1), served(2, { responseMs: undefined }))])
    assert.equal(alignRoute(steps, broken, "/").times, null);
  assert.equal(alignRoute([step(0, { data: { valid: true, routeCount: 0 } }), step(1)], events, "/").times, null);
});

test("非目标查询、缺少起止、身份重复或颠倒不得拿来填补缓存产生的空缺", () => {
  const regular=matched(served(1)), [start,end]=regular;
  const variant=matched(served(2,{variant:true}));
  for (const events of [variant, [end], [start], [end,start], [start,...regular],
    [{...start,requestId:4},end], [{...start,variant:true},end], [start,{...end,variant:true}],
    [start,{...end,prefetch:true}], [start,{...start,page:"/projects"},end]]) {
    assert.equal(alignRoute([step(0)],events,"/").times,null);
  }
  assert.deepEqual(alignRoute([step(0)],[...variant,...regular],"/").times,[10]);
});

test("对于同一路由，区分素材搜索和打开，不丢弃偏慢的一侧", () => {
  const events = matched(served(4, { page: "/assets" }), served(5, { page: "/assets", search: true }),
    served(6, { page: "/assets" }));
  assert.deepEqual(alignRoute([step(0),step(0)], events, "/assets").times, [40,60]);
  assert.deepEqual(alignRoute([step(0)], events, "/assets", true).times, [50]);
  const metrics = nativeMetrics([step(0),step(1)], [20,50], [10,25]);
  assert.equal(metrics.paired, 2);
  assert.deepEqual(metrics.ms.ci95.p95, [2,2]);
  assert.equal(nativeMetrics([step(0),step(1)], [20,null], [10,25]).ms, null);
});

test("项目索引起始刷新只出现在首次或部分轮次，按开页和菜单顺序区分，保留真实慢点击", () => {
  const row = (n,page) => served(n,{page,route:page === "/projects" ? "projects" : "other"});
  const html = n => served(n,{page:undefined,route:"projects"});
  const sequence = [
    html(1),row(2,"/projects"),row(3,"/assets"),row(5,"/topics"),row(6,"/projects"),row(7,"/knowledge"),
    row(8,"/assets"),html(9),row(10,"/assets"),row(11,"/topics"),row(12,"/projects"),row(13,"/knowledge"),row(14,"/assets"),
  ];
  const check = rows => alignRoute([step(0),step(1)],matched(...rows),"/projects");
  assert.deepEqual(check(sequence).times,[60,120]);
  assert.equal(check(sequence).setup,1);
  assert.equal(check(sequence.filter(e=>e.requestId!==6)).times,null);
  assert.equal(check(sequence.map(e=>e.requestId===2?{...e,status:503}:e)).times,null);
  assert.equal(check(sequence.filter(e=>e.requestId!==5)).times,null);
  assert.equal(check([...sequence,row(15,"/projects")]).times,null);
});

test("两个页面不能互补缺失的请求，启动正文非 HTML 或响应失败均拒绝", async () => {
  const {splitNavigation} = await import("./native-navigation.mjs");
  const entry = n => served(n,{route:"projects",page:undefined,html:true});
  const dest = n => served(n,{page:"/overview"});
  const events = matched(entry(1),entry(4),dest(5),dest(6));
  // 两轮共 2 次直达，实际分布为 0 次与 2 次。
  assert.deepEqual(alignRoute([step(0),step(1)],events,"/overview").times,[50,60]);
  const segments = splitNavigation(events,2);
  assert.equal(segments.length,2);
  for (const [i,part] of segments.entries()) {
    assert.equal(alignRoute([step(i)],part,"/overview").times,null);
  }
  for (const extra of [{status:500},{html:false},{status:undefined}])
    assert.throws(()=>splitNavigation(matched({...entry(1),...extra}),1),/起始页/);
  assert.throws(()=>splitNavigation(events,3),/起始页/);
  assert.throws(()=>splitNavigation([...events,entry(1)],2),/起始页/);
});
