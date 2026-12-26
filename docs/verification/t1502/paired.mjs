// 两个独立进程、同一节点版本、相同输入、同一时刻只发一个操作。见 README 的复现命令。
import {fork} from "node:child_process";
import {once} from "node:events";
import {createRequire} from "node:module";
import {createHash} from "node:crypto";
import {resolve,join} from "node:path";
import {appendFileSync,existsSync,mkdirSync,writeFileSync} from "node:fs";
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

async function worker() {
  const args=JSON.parse(process.argv[3]),root=resolve("..");
  const require=createRequire(join(root,"backend","package.json"));
  assert.ok(require.resolve("@creatoros/backend").startsWith(root));
  assert.ok(require.resolve("@creatoros/contract").startsWith(root));
  const module=await import("./"+args.name+".mjs");
  const ctx=await module.prepare({...args,root,require});
  const cases=new Map(ctx.cases.map(c=>[c.id,c]));
  assert.equal(ctx.cases.length,cases.size);
  process.send({ids:[...cases.keys()]});
  for (;;) {
    const [message]=await once(process,"message");
    if (message==="close") {
      await ctx.close?.();
      process.send({closed:true},()=>process.exit(0));
      return;
    }
    const task=cases.get(message.id);
    if (message.reset) global.gc();
    await task.before?.();
    const initial=memory(),cpu=process.cpuUsage(),start=performance.now();
    const value=await task.run();
    const ms=round(performance.now()-start),used=process.cpuUsage(cpu),end=memory();
    const extra=task.stats?.();
    await task.check?.(value);
    const hash=fingerprint(value);
    process.send({ms,cpu:round((used.user+used.system)/1000),initial,end,hash,extra});
  }
}

function start(options,dir) {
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
  const closed=once(child,"exit");
  function receive() {
    return new Promise((done,reject)=>{
      const onExit=(code,signal)=>{child.off("message",onResult);reject(Error(name+" "+(base?"A":"B")+" 提前退出 "+code+" "+signal))};
      const onResult=msg=>{child.off("exit",onExit);done(msg)};
      child.once("exit",onExit);
      child.once("message",onResult);
    });
  }
  const ready=receive();
  return {ready,child,closed,async call(message) {
    const result=receive();
    child.send(message);
    return result;
  }};
}

async function parent() {
  const {values}=parseArgs({options:Object.fromEntries(["base","candidate","name","size","out","only","runs","launches","cold","warm","gc","baseline","revision"].map(k=>[k,{type:"string"}]))});
  const {base,candidate,name,out}=values;
  assert.match(name,/^[a-z0-9-]+$/);
  const runs=Number(values.runs ?? 100),launches=Number(values.launches ?? 3),cold=Number(values.cold ?? 0),warm=Number(values.warm ?? 2),size=Number(values.size ?? 0);
  for (const n of [runs,launches,cold,warm,size]) assert.ok(Number.isInteger(n)&&n>=0);
  assert(runs+cold>0 && (runs===0? launches===0 : launches>0 && launches<=runs),"样本与启动次数必须匹配");
  assert.notEqual(resolve(base),resolve(candidate),"需使用独立目录");
  assert.ok(!existsSync(out),"请使用新输出文件");
  const record = data=>appendFileSync(out,JSON.stringify(data)+"\n");
  writeFileSync(out,JSON.stringify({name,runs,launches,cold,warm,size,baseline:values.baseline,revision:values.revision,only:values.only,reset:values.gc,platform:process.platform,
    os:release(),version:process.version,arch:process.arch,processor:cpus()[0].model,threads:cpus().length,mem:totalmem()})+"\n",{flag:"wx"});
  const include=new RegExp(values.only ?? ".");
  const order=n=>n%2 ? ["B","A"] : ["A","B"];
  let count=0;
  for(let launch=0;launch<launches+cold;launch++) {
    const fresh=launch<cold;
    const batch=fresh ? 1 : Math.floor(runs/launches)+Number(launch-cold<runs%launches);
    const clients={};
    try {
      for (const key of order(launch)) {
        const client=start({name,size,base:key==="A",home:out+"-home-"+key},key==="A"?base:candidate);
        clients[key]=client;
        client.ids=(await client.ready).ids.filter(id=>include.test(id));
      }
      assert.deepEqual(clients.A.ids,clients.B.ids);
      assert.ok(clients.A.ids.length,"没有可比的实验");
      for(let j=fresh ? 0 : -warm; j<batch; j++) {
        const phase=fresh?"cold":j<0?"warm":"hot";
        const pair=phase==="hot"?count++:fresh?launch:j;
        for (const [i,id] of clients.A.ids.entries()) {
          const seq=order(pair+i);
          const data={id,phase,launch,pair,order:seq.join(""),at:new Date().toISOString()};
          for (const key of seq) data[key]=await clients[key].call({id,reset:values.gc==="each" || (i===0&&j===(fresh?0:-warm))});
          record(data);
          assert.equal(data.A.hash,data.B.hash,"结果不一致 "+id+" #"+pair);
          if (j===0 || j===batch-1 || data.A.ms>2000) console.log(phase,launch,pair,id,data.A.ms,data.B.ms);
        }
      }
      for(const w of Object.values(clients)) {await w.call("close");await w.closed;}
    } catch(e) {
      record({failed:true,launch,at:new Date().toISOString(),error:String(e.message).slice(0,200)});
      throw e;
    } finally {
      for (const w of Object.values(clients)) if(w.child.exitCode===null && !w.child.signalCode) w.child.kill();
    }
  }
  assert.equal(count,runs);
  console.log("PAIRS_DONE",name,count,cold);
}

if(process.argv[2]==="worker") await worker(); else await parent();
