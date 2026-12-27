import { mkdtempSync,rmSync,mkdirSync,writeFileSync,readFileSync,copyFileSync,existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { join,resolve } from "node:path";
import { tmpdir } from "node:os";
import { fork } from "node:child_process";
import { describe,it,expect } from "vitest";
import { stageMissingDependencies,stageScopedWorkerDependencies } from "../../../tools/windows-closure-rat/stage-layered-workers.mjs";
import { stageExecutionWorkerRuntime,assertExecutionWorkerRuntime,assertWorkerExternalPackages,workerExternalPackages } from "./execution-worker-runtime.mjs";
describe("随包Worker入口资源",()=>{
  it.each(["valid","missing","stale","mismatch","darwin","arm64"])("可选的 Windows 直连检测只装配本轮摘要对应的文件 %s",mode=>{
    const root=mkdtempSync(join(tmpdir(),"worker-probe-"));
    try {
      const dist=join(root,"ai-worker/dist"),runtime=join(root,"frontend/runtime");
      mkdirSync(dist,{recursive:true});
      mkdirSync(join(root,"ai-worker/scripts"),{recursive:true});
      mkdirSync(runtime,{recursive:true});
      for(const entry of ["codex-acp","codex-status-worker","execution-worker","agentic-worker","intelligence-generation-worker","intelligence-transcript-worker","embedding-worker","flywheel-generation-worker","model-probe-worker","video-visual-review-worker"]){
        writeFileSync(join(dist,entry+".cjs"),"fixture");
      }
      const name="codex-direct-check.exe",target=join(runtime,name);
      const bytes=Buffer.from("MZ-test-only");
      const digest=createHash("sha256").update(bytes).digest("hex");
      writeFileSync(target,"old runtime");
      if(mode!=="missing") writeFileSync(join(dist,name),mode==="mismatch"?"modified":bytes);
      const win=mode!=="darwin"&&mode!=="arm64";
      writeFileSync(join(root,"ai-worker/scripts/build.mjs"),`
        import { writeFileSync } from "node:fs";
        writeFileSync("requested", String(process.argv.includes("--windows-probe")));
        process.stdout.write(${JSON.stringify(mode==="stale"?"":digest)});
      `);
      const entry=stageExecutionWorkerRuntime({
        repoRoot:root,runtimeRoot:root,
        targetPlatform:mode==="darwin"?"darwin":"win32",targetArch:mode==="arm64"?"arm64":"x64",
      });
      expect(readFileSync(join(root,"requested"),"utf8")).toBe(String(win));
      expect(entry).toBe(join(runtime,"execution-worker.cjs"));
      if(mode==="valid") expect(readFileSync(target)).toEqual(bytes);
      else expect(existsSync(target)).toBe(false);
      expect(assertExecutionWorkerRuntime(root)).toBe(entry);
    } finally {rmSync(root,{recursive:true,force:true});}
  });
  it("复制固定 Worker 与 ACP 入口并保留旧返回路径，普通Worker仍可独立启动",async()=>{
    const root=mkdtempSync(join(tmpdir(),"worker-runtime-"));let child;let errors="";
    try{
      expect(()=>assertExecutionWorkerRuntime(root)).toThrow();
      const entry=stageExecutionWorkerRuntime({repoRoot:resolve(".."),runtimeRoot:root});
      expect(entry).toBe(join(root,"frontend/runtime/execution-worker.cjs"));
      for(const filename of ["execution-worker.cjs","agentic-worker.cjs","codex-acp.cjs","codex-status-worker.cjs","video-visual-review-worker.cjs"])expect(readFileSync(join(root,"frontend/runtime",filename))).toEqual(readFileSync(resolve("../ai-worker/dist",filename)));
      // Worker研究工具有顶层Playwright导入，隔离启动fixture需装配真实声明依赖。
      stageMissingDependencies({from:resolve("../ai-worker"),vendorRoot:join(root,"frontend/node_modules"),packages:["@playwright/test","@openclaw/fs-safe"]});
      child=fork(entry,[],{cwd:root,execArgv:[],stdio:["ignore","ignore","pipe","ipc"],env:{PATH:process.env.PATH}});
      child.stderr.on("data",chunk=>{errors+=String(chunk);});
      const message=await new Promise((ok,bad)=>{const timer=setTimeout(()=>bad(new Error("WORKER_START_TIMEOUT")),120000);child.once("message",value=>{clearTimeout(timer);ok(value);});child.once("error",bad);child.once("exit",()=>{clearTimeout(timer);bad(new Error("WORKER_EARLY_EXIT: "+errors.slice(-4096)));});});
      expect(message).toMatchObject({type:"ready",capabilities:expect.arrayContaining(["model.generate","model.structured"])});
    }finally{if(child && child.exitCode===null){const exit=new Promise(r=>child.once("exit",r));child.kill("SIGTERM");await exit;}rmSync(root,{recursive:true,force:true});}
  },180000);
  it("分层包使用真实解析器验证依赖，删除依赖后必须失败",()=>{
    const root=mkdtempSync(join(tmpdir(),"layered-worker-"));
    try {
      mkdirSync(join(root,"frontend/runtime"),{recursive:true});
      if(process.platform==="win32"){mkdirSync(join(root,"cli"),{recursive:true});copyFileSync(process.execPath,join(root,"cli/node.exe"));}
      copyFileSync(resolve("../tools/windows-closure-rat/creatoros-module-resolver.cjs"),join(root,"frontend/creatoros-module-resolver.cjs"));
      const source=join(root,"fixture-source"),codexAlias=`@openai/codex-${process.platform}-${process.arch}`;
      mkdirSync(source,{recursive:true});writeFileSync(join(source,"package.json"),"{}");
      for(const request of workerExternalPackages){
        const name=request.replace(/\/package\.json$/,""),dir=join(source,"node_modules",name);
        mkdirSync(dir,{recursive:true});
        const manifest={name,version:"1.0.0",main:"index.js",
          ...(name==="@openai/codex"?{optionalDependencies:{[codexAlias]:`npm:@openai/codex@1.0.0-${process.platform}-${process.arch}`}}:{}),
          ...(name===codexAlias?{name:"@openai/codex",version:`1.0.0-${process.platform}-${process.arch}`,os:[process.platform],cpu:[process.arch]}:{})};
        writeFileSync(join(dir,"package.json"),JSON.stringify(manifest));writeFileSync(join(dir,"index.js"),"module.exports={}");
      }
      writeFileSync(join(root,"frontend/runtime/execution-worker.cjs"),"// fixture entry");
      const graph=stageScopedWorkerDependencies({from:source,runtimeRoot:root,
        packages:workerExternalPackages.map(request=>request.replace(/\/package\.json$/,"")).filter(name=>name!==codexAlias),entries:["execution-worker.cjs"]});
      expect(()=>assertWorkerExternalPackages(root,{buildOnly:false})).not.toThrow();
      const mammoth=graph.nodes[graph.entries["frontend/runtime/execution-worker.cjs"].dependencies.mammoth];
      expect(mammoth.name).toBe("mammoth");
      rmSync(join(root,mammoth.root),{recursive:true});
      expect(()=>assertWorkerExternalPackages(root,{buildOnly:false})).toThrow("分层依赖验证失败");
    } finally {rmSync(root,{recursive:true,force:true});}
  });
  it.each(["execution-worker.cjs","agentic-worker.cjs","codex-acp.cjs","codex-status-worker.cjs","video-visual-review-worker.cjs"])("缺少 %s 时不能通过资源完整性检查",filename=>{
    const root=mkdtempSync(join(tmpdir(),"worker-incomplete-"));
    try{mkdirSync(join(root,"frontend/runtime"),{recursive:true});for(const other of ["codex-acp.cjs","codex-status-worker.cjs","execution-worker.cjs","agentic-worker.cjs","intelligence-generation-worker.cjs","intelligence-transcript-worker.cjs","embedding-worker.cjs","flywheel-generation-worker.cjs","model-probe-worker.cjs","video-visual-review-worker.cjs"])if(other!==filename)writeFileSync(join(root,"frontend/runtime",other),"fixture");expect(()=>assertExecutionWorkerRuntime(root)).toThrow(filename);}finally{rmSync(root,{recursive:true,force:true});}
  });
});
