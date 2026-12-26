import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("复用 HTTP 连接时按套接字累计一次，保留已关闭连接和最后活动连接", () => {
  const home = mkdtempSync(join(tmpdir(), "t1502-meter-"));
  try {
    const probe = String.raw`
      import {createServer,request,Agent} from "node:http";
      import {once} from "node:events";
      const srv=createServer((req,res)=>{
        req.resume();
        if (req.url === "/projects") res.setHeader("Content-Type","text/html; charset=utf-8");
        req.on("end",()=>{res.statusCode=req.url==="/probe"?403:req.url==="/error"?503:req.url==="/favicon.ico"?404:200;res.end("响应");});
      });
      srv.on("connection",s=>s.unref());
      srv.listen(0,"127.0.0.1");
      await once(srv,"listening");
      const sockets=new Set();
      async function send(url,agent) {
        const req=request({headers:{accept:"text/html"},agent,host:"127.0.0.1",port:srv.address().port,path:url,method:url==="/projects"?"GET":"POST"});
        req.end(url==="/projects"?undefined:"写入");
        const [res]=await once(req,"response");
        sockets.add(req.socket);
        res.resume();await once(res,"end");
      }
      const agent=new Agent({keepAlive:true,maxSockets:1});
      await send("/probe",false);
      await send("/projects",agent);
      await send("/api/v1/dispatch",agent);
      await send("/favicon.ico",agent);
      await send("/error",agent);
      await new Promise(r=>setImmediate(r));
      const total=key=>[...sockets].reduce((sum,s)=>sum+s[key],0);
      process.stdout.write(JSON.stringify({n:sockets.size,input:total("bytesWritten"),output:total("bytesRead")}));
      srv.unref();
    `;
    const child = spawnSync(process.execPath, ["--import", new URL("app-usage.mjs", import.meta.url).href,
      "--input-type=module", "-e", probe], {
      env: { ...process.env, CREATOROS_APP_DATA_DIR:home,
        T1502_WITNESS_PID:String(process.pid), T1502_TRIAL:"meter" },
      encoding:"utf8", timeout:120000,
    });
    assert.equal(child.status, 0, child.stderr);
    const { n, input, output } = JSON.parse(child.stdout);
    assert(n === 2 && input > 0 && output > 0);
    const lines = readFileSync(join(home, "usage-meter.jsonl"),"utf8").trim().split("\n").map(s=>JSON.parse(s));
    assert.equal(lines.at(-1).event, "exit");
    assert.equal(lines.at(-1).count, 5);
    assert.deepEqual(lines.at(-1).traffic, {
      connections:n, receivedBytes:input, sentBytes:output, started:5, expected403:1, favicon404:1, other4xx:0, errors5xx:1,
    });
    const project=lines.find(row=>row.route==="projects"&&row.event==="finish");
    assert.equal(project?.html,true);
    assert.equal(project?.status,200);
    assert(!JSON.stringify(lines).includes("写入"));
  } finally {
    rmSync(home, {recursive:true, force:true});
  }
});
