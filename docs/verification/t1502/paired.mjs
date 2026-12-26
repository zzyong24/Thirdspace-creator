// 两个独立进程、同一节点版本、相同输入、同一时刻只发一个操作。见 README 的复现命令。
import {fork} from "node:child_process";
import {once} from "node:events";
import {createRequire} from "node:module";
import {createHash} from "node:crypto";
import {resolve,join,sep} from "node:path";
import {appendFileSync,existsSync,mkdirSync,realpathSync,writeFileSync} from "node:fs";
import {cpus,totalmem,release} from "node:os";
import {strict as assert} from "node:assert";
import {parseArgs} from "node:util";

const file = import.meta.filename;
const digest = data=>createHash("sha256").update(data).digest("hex");
function ordered(_key,value) {
  if (!value || typeof value!=="object" || Array.isArray(value)) return value;
  if (value.type==="Buffer" && Array.isArray(value.data)) return {buffer:digest(Buffer.from(value.data))};
  return Object.fromEntries(Object.entries(value).sort(([a],[b])=>a<b?-1:a>b?1:0));
}
function fingerprint(value) {
  if (value instanceof Uint8Array) return digest(value);
  const json=JSON.stringify(value,ordered);
  assert.ok(json,"需返回可比对结果");
  return digest(json);
}
const round = n=>Math.round(n*1000)/1000;
function memory(){
  const {rss,heapUsed}=process.memoryUsage();
  const {maxRSS,fsRead,fsWrite}=process.resourceUsage();
  // rss/heap 为当前值，maxRSS 是进程启动以来的最高值。内核 IO 为计数，不当作字节。
  return [Math.round(rss/1024),Math.round(heapUsed/1024),maxRSS,fsRead,fsWrite];
}

const describe = e=>String(e?.message ?? e).slice(0,500);

async function worker() {
  process.once("disconnect",()=>process.exit(1));
  let stage="prepare",sample,extra;
  try {
    const args=JSON.parse(process.argv[3]),root=resolve("..");
    const require=createRequire(join(root,"backend","package.json"));
    for(const name of ["@creatoros/backend","@creatoros/contract"]) {
      assert.ok(require.resolve(name).startsWith(root+sep),name+" 未从指定工作树加载");
    }
    const module=await import("./"+args.name+".mjs");
    const ctx=await module.prepare({...args,root,require});
    const cases=new Map(ctx.cases.map(c=>[c.id,c]));
    assert.equal(ctx.cases.length,cases.size);
    process.send({ids:[...cases.keys()]});
    for (;;) {
      const [message]=await once(process,"message");
      sample=extra=undefined;
      if (message==="close") {
        stage="close";
        await ctx.close?.();
        // 项目对照在 close 中输出额外的语义核验，等输出刷完再退出。
        await new Promise(done=>process.stdout.write("",done));
        process.send({closed:true},err=>process.exit(err?1:0));
        return;
      }
      stage="before";
      const task=cases.get(message.id);
      if (message.reset) global.gc();
      await task.before?.();
      stage="run";
      const initial=memory(),cpu=process.cpuUsage(),start=performance.now();
      let value;
      try { value=await task.run(); }
      finally {
        // 失败也保留已消耗的资源。统计、断言和摘要都在业务计时窗口以外。
        const ms=round(performance.now()-start),used=process.cpuUsage(cpu),end=memory();
        sample={ms,cpu:round((used.user+used.system)/1000),initial,end};
      }
      stage="stats";
      extra=task.stats?.();
      stage="check";
      await task.check?.(value);
      stage="hash";
      const hash=fingerprint(value);
      stage="send";
      process.send({...sample,hash,extra});
    }
  } catch (error) {
    if (!process.connected) throw error;
    if(stage==="check" || stage==="hash") sample.extra=extra;
    process.send({failure:{stage,error:describe(error),sample}},()=>process.exit(1));
  }
}

function start(options,dir,timeoutMs) {
  const {base,name}=options,root=resolve(dir),home=resolve(options.home);
  const env={};
  for(const k of ["PATH","Path","PATHEXT","WINDIR","SystemRoot","ComSpec","NUMBER_OF_PROCESSORS","SYSTEMDRIVE","PROCESSOR_ARCHITECTURE"]) {
    if (process.env[k]) env[k]=process.env[k];
  }
  for (const segment of ["tmp","roaming","local","files"]) mkdirSync(join(home,segment),{recursive:true});
  Object.assign(env,{HOME:home,USERPROFILE:home,APPDATA:join(home,"roaming"),LOCALAPPDATA:join(home,"local"),
    TEMP:join(home,"tmp"),TMP:join(home,"tmp"),TMPDIR:join(home,"tmp"),
    NODE_ENV:"production",TSX_DISABLE_CACHE:"1",NEXT_TELEMETRY_DISABLED:"1",CREATOROS_DISABLE_SCHEDULER:"1",
    CREATOROS_DISABLE_BACKGROUND_DRIVERS:"1",CREATOROS_OFFLINE:"1",CREATOROS_APP_DATA_DIR:home,CREATOROS_STORAGE_ROOT:join(home,"files")});
  const child=fork(file,["worker",JSON.stringify(options)],{
    cwd:join(root,"backend"),execArgv:["--import","tsx","--expose-gc"],env,
    windowsHide:true,stdio:["ignore","inherit","inherit","ipc"],
  });
  const label=name+" "+(base?"A":"B");
  // close 也覆盖 spawn 失败。每次只留一个待应答请求，空闲期间退出也不能漏掉。
  let terminal,pending;
  const closed=new Promise(done=>child.once("close",(code,signal)=>done({code,signal})));
  const stop=error=>{
    terminal??=error;
    pending?.reject(terminal);
  };
  child.on("error",stop);
  child.once("exit",(code,signal)=>stop(Error(label+" 提前退出 "+code+" "+signal)));
  child.once("disconnect",()=>stop(Error(label+" IPC 断开")));
  child.on("message",message=>{
    if(!pending) return stop(Error(label+" 收到意外消息"));
    const f=message?.failure;
    if(f) pending.reject(Object.assign(Error(f.error),{stage:f.stage,sample:f.sample}));
    else pending.resolve(message);
  });
  function call(message) {
    return new Promise((resolve,reject)=>{
      if(terminal || !child.connected) return reject(terminal ?? Error(label+" IPC 不可用"));
      assert.ok(!pending,"禁止重叠发送测量请求");
      const timer=setTimeout(()=>stop(Error(label+" IPC 超时 "+timeoutMs+"ms")),timeoutMs);
      const settle=fn=>value=>{
        clearTimeout(timer);
        pending=undefined;
        fn(value);
      };
      pending={resolve:settle(resolve),reject:settle(reject)};
      if(message===undefined) return; // 启动握手
      try { child.send(message,error=>{if(error) stop(error);}); }
      catch(error) { stop(error); }
    });
  }
  async function waitForClose(ms) {
    let timer;
    try {
      return await Promise.race([closed,new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(Error(label+" 退出超时 "+ms+"ms")),ms);
      })]);
    } finally { clearTimeout(timer); }
  }
  return {
    ready:call(),call,
    async close() {
      assert.equal((await call("close")).closed,true,label+" 未确认关闭");
      const result=await waitForClose(timeoutMs);
      assert.deepEqual(result,{code:0,signal:null},label+" 关闭异常 "+JSON.stringify(result));
    },
    async abort() {
      if(child.exitCode===null && !child.signalCode && child.pid) child.kill("SIGKILL");
      try { await waitForClose(3000); }
      catch {
        if(child.connected) child.disconnect();
        child.unref();
      }
    },
  };
}

async function parent() {
  const {values}=parseArgs({options:Object.fromEntries(["base","candidate","name","size","out","only","runs","launches","cold","warm","gc","baseline","revision","timeout-ms"].map(k=>[k,{type:"string"}]))});
  const {base,candidate,name,out}=values;
  assert.match(name,/^[a-z0-9-]+$/);
  const runs=Number(values.runs ?? 100),launches=Number(values.launches ?? Math.min(3,runs));
  const cold=Number(values.cold ?? 0),warm=Number(values.warm ?? (runs?2:0));
  const defaultSize=name==="assetbench"?20000:name==="projectbench"?100:0;
  const size=Number(values.size ?? defaultSize),timeoutMs=Number(values["timeout-ms"] ?? 600000);
  for (const n of [runs,launches,cold,warm,size]) assert.ok(Number.isSafeInteger(n)&&n>=0);
  assert.ok(Number.isSafeInteger(timeoutMs)&&timeoutMs>0&&timeoutMs<=2147483647,"单步超时须为正整数毫秒");
  assert(runs+cold>0 && (runs===0? launches===0 && warm===0 : launches>0 && launches<=runs),"样本与启动、预热次数必须匹配");
  if(name==="projectbench") assert.ok(size>=3,"项目对照至少需要 3 个项目，用于更新时间与同名链接复核");
  assert.notEqual(realpathSync(base),realpathSync(candidate),"需使用独立目录");
  const include=new RegExp(values.only ?? ".");
  assert.ok(!existsSync(out),"请使用新输出文件");
  const record = data=>appendFileSync(out,JSON.stringify(data)+"\n");
  // cold 为新进程内的第一轮，每轮中仅第一个用例未受其他用例预热。独立冷样本用 --only。
  writeFileSync(out,JSON.stringify({name,runs,launches,cold,warm,size,timeoutMs,coldScope:"launch",baseline:values.baseline,revision:values.revision,only:values.only,reset:values.gc,platform:process.platform,
    os:release(),version:process.version,arch:process.arch,processor:cpus()[0].model,threads:cpus().length,mem:totalmem()})+"\n",{flag:"wx"});
  const order=n=>n%2 ? ["B","A"] : ["A","B"];
  let count=0;
  for(let launch=0;launch<launches+cold;launch++) {
    const fresh=launch<cold;
    const batch=fresh ? 1 : Math.floor(runs/launches)+Number(launch-cold<runs%launches);
    const clients={};
    let variant,stage="prepare",data={phase:"prepare",launch};
    try {
      for (const key of order(launch)) {
        variant=key;
        const client=start({name,size,base:key==="A",home:out+"-home-"+key},key==="A"?base:candidate,timeoutMs);
        clients[key]=client;
        client.ids=(await client.ready).ids.filter(id=>include.test(id));
      }
      variant=undefined;
      stage="cases";
      assert.deepEqual(clients.A.ids,clients.B.ids);
      assert.ok(clients.A.ids.length,"没有可比的实验");
      for(let j=fresh ? 0 : -warm; j<batch; j++) {
        const phase=fresh?"cold":j<0?"warm":"hot";
        const pair=phase==="hot"?count++:fresh?launch:j;
        for (const [i,id] of clients.A.ids.entries()) {
          const seq=order(pair+i);
          data={id,phase,launch,pair,order:seq.join(""),at:new Date().toISOString()};
          stage="call";
          for (const key of seq) {
            variant=key;
            data[key]=await clients[key].call({id,reset:values.gc==="each" || (i===0&&j===(fresh?0:-warm))});
            assert.match(data[key].hash,/^[0-9a-f]{64}$/);
          }
          variant=undefined;
          stage="compare";
          assert.equal(data.A.hash,data.B.hash,"结果不一致 "+id+" #"+pair);
          record(data);
          if (j===0 || j===batch-1 || data.A.ms>2000) console.log(phase,launch,pair,id,data.A.ms,data.B.ms);
        }
      }
      data={phase:"close",launch};
      stage="close";
      for(const [key,w] of Object.entries(clients)) {
        variant=key;
        await w.close();
      }
    } catch(e) {
      if(variant && e.sample) data[variant]=e.sample;
      const at=new Date().toISOString();
      record({...data,failed:true,phase:"failed",samplePhase:data.phase,variant,stage:e.stage??stage,
        at:data.at??at,failedAt:at,error:describe(e)});
      throw e;
    } finally {
      await Promise.allSettled(Object.values(clients).map(w=>w.abort()));
    }
  }
  assert.equal(count,runs);
  console.log("PAIRS_DONE",name,count,cold);
}

if(process.argv[2]==="worker") await worker(); else await parent();
