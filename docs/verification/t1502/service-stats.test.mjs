import { strict as assert } from "node:assert";
import { test } from "node:test";
import { trafficFrom } from "./service-stats.mjs";

test("空闲采样中间有缺口时保留跨度，不将两个端点当作持续观测", async () => {
  const { idle } = await import("./service-stats.mjs");
  const app = { started:new Date(0).toISOString(), startupMs:1000 };
  const events = [
    ...Array.from({length:61}, (_,i) => ({
      event:"sample", now:(i+1)*10000, elapsed:(i+1)*10000, userCPUTime:i, systemCPUTime:0,
      rss:2048, heapUsed:1024, maxRSS:2, fsRead:0, fsWrite:0,
    })),
    { event:"request", now:620000 },
  ];
  const check = B => idle({A:app, B:app}, {A:events, B});
  assert.equal(check(events).status,"observed600s");
  const partial = check([events[0],...events.slice(-2)]);
  assert.equal(partial.overlapMs,600000);
  assert.equal(partial.status,"gapped");
});

const stream = () => [
  { event:"finish", route:"other", requestId:1 },
  { event:"finish", route:"other", requestId:2 },
  { event:"finish", route:"dispatch", requestId:4 },
  { event:"finish", route:"assets", requestId:3, prefetch:true },
  { event:"exit", count:4, traffic: {
    connections:2, started:5, expected403:1, favicon404:0, other4xx:0, errors5xx:1,
    receivedBytes:1024, sentBytes:4097,
  } },
];
test("整轮资源包含探针、调度、预取、未完成请求和服务报错", () => {
  const events = stream();
  assert.deepEqual(trafficFrom(events), {
    ...events.at(-1).traffic, unfinished:1, finishes:4, assets:1, dispatch:1, prefetch:1,
  });
});
test("无采样的旧版不补零，响应丢失或重复、字节数异常不能进入统计", () => {
  const data=stream();
  delete data.at(-1).traffic;
  assert.equal(trafficFrom(data), null);
  const mixed=stream();
  delete mixed.at(-1).traffic.favicon404;
  assert.throws(()=>trafficFrom(mixed), /连接或探针/);
  const bad=stream();
  bad[2].requestId=3;
  assert.throws(()=>trafficFrom(bad));
  assert.throws(()=>trafficFrom(stream().slice(1)));
  for(const [field,value] of [["started",3],["receivedBytes",-1],["sentBytes",null],["expected403",0]]) {
    const invalid=stream();
    invalid.at(-1).traffic[field]=value;
    assert.throws(()=>trafficFrom(invalid));
  }
});
