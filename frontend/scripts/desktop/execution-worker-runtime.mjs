import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync,mkdirSync,copyFileSync,lstatSync,readFileSync,realpathSync,rmSync,writeFileSync } from "node:fs";
import { join,dirname,relative,isAbsolute } from "node:path";
import { createRequire } from "node:module";
export const workerExternalPackages = ["jsdom", "@mozilla/readability", "mammoth", "@openai/codex/package.json", "@openclaw/fs-safe",`@openai/codex-${process.platform}-${process.arch}/package.json`];
const workerEntries=["codex-acp.cjs","codex-status-worker.cjs","execution-worker.cjs","agentic-worker.cjs","intelligence-generation-worker.cjs","intelligence-transcript-worker.cjs","embedding-worker.cjs","flywheel-generation-worker.cjs","model-probe-worker.cjs","video-visual-review-worker.cjs"];
export function assertExecutionWorkerRuntime(runtimeRoot){
  const entry=join(runtimeRoot,"frontend/runtime/execution-worker.cjs");
  for(const filename of workerEntries){
    if(!existsSync(join(runtimeRoot,"frontend/runtime",filename)))throw new Error(`独立执行Worker ${filename} 未进入安装包，请重新构建运行时`);
  }
  return entry;
}
// 不将可选的检测程序列为 Worker 入口。旧目录、缺编译器或输出失配均不提供加速。
function stageWindowsProbe(source, target, digest) {
  if (!/^[0-9a-f]{64}$/.test(digest)) return false;
  try {
    const stat = lstatSync(source);
    if (!stat.isFile() || stat.size > 1024 * 1024) return false;
    const bytes = readFileSync(source);
    if (createHash("sha256").update(bytes).digest("hex") !== digest) return false;
    writeFileSync(target, bytes, { flag: "wx" });
    return true;
  } catch {
    rmSync(target, { force: true });
    return false;
  }
}

export function stageExecutionWorkerRuntime({repoRoot,runtimeRoot,targetPlatform=process.platform,targetArch=process.arch}){
  const withProbe=targetPlatform==="win32" && targetArch==="x64";
  const args=[join(repoRoot,"ai-worker/scripts/build.mjs")];
  if(withProbe) args.push("--windows-probe");
  const result=spawnSync(process.execPath,args,{cwd:repoRoot,stdio:"pipe"});
  if(result.status!==0)throw new Error("执行Worker构建失败");
  for(const filename of workerEntries){
    const target=join(runtimeRoot,"frontend/runtime",filename);
    mkdirSync(dirname(target),{recursive:true});copyFileSync(join(repoRoot,"ai-worker/dist",filename),target);
  }
  const name="codex-direct-check.exe",target=join(runtimeRoot,"frontend/runtime",name);
  rmSync(target,{force:true});
  if(withProbe){
    const digest=result.stdout.toString("utf8").trim();
    const staged=stageWindowsProbe(join(repoRoot,"ai-worker/dist",name),target,digest);
    console.log(staged ? "[Worker] 已装配 Windows 直连检测 SHA-256="+digest : "[Worker] 未装配 Windows 直连检测，保留默认连接策略");
  }
  return assertExecutionWorkerRuntime(runtimeRoot);
}

/** 只解析依赖，不执行解析器；拒绝借构建机祖先 node_modules 假装随包齐全。 */
export function assertWorkerExternalPackages(runtimeRoot, { buildOnly = process.env.CREATOROS_PACKAGE_BUILD_ONLY === "1", run = spawnSync } = {}) {
  // build-only只负责组装；额外真加载探针由验证流程运行，所有消费者统一遵守。
  if (buildOnly) return;
  const root = realpathSync(runtimeRoot);
  const resolver = join(root,"frontend/creatoros-module-resolver.cjs");
  if (existsSync(resolver)) {
    // 分层安装包沿用实际解析器，不能用构建机node_modules判断随包完整性。
    // prepare步骤把主Node移交Tauri，保留的CLI Node也是同一随包二进制。
    const node = process.platform === "win32"
      ? [join(root,"cli/node.exe"),join(root,"layers/core/bin/creatoros-server.exe")].find(existsSync)
      : process.execPath;
    if(!node) throw new Error("Worker分层依赖验证失败: 缺少随包Node");
    const check = `const fs=require('node:fs'),path=require('node:path'),{createRequire}=require('node:module');
      const root=fs.realpathSync(process.argv[1]),req=createRequire(path.join(root,'frontend/runtime/execution-worker.cjs'));
      for(const name of JSON.parse(process.argv[2])) {
        const local=path.relative(root,fs.realpathSync(req.resolve(name)));
        if(local==='..'||local.startsWith('../')||local.startsWith('..\\\\')||path.isAbsolute(local))throw new Error('Worker依赖解析到包外:'+name);
      }`;
    const result=run(node,["--require",resolver,"-e",check,root,JSON.stringify(workerExternalPackages)],{
      cwd:root,encoding:"utf8",timeout:120_000,
      env:{PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,CREATOROS_RUNTIME_ROOT:root},
    });
    if(result.error || result.status!==0) throw new Error(`Worker分层依赖验证失败: ${result.error?.message ?? result.stderr}`);
    return;
  }
  const requireFromWorker = createRequire(join(root, "frontend/runtime/execution-worker.cjs"));
  for (const name of workerExternalPackages) {
    const resolved = realpathSync(requireFromWorker.resolve(name));
    const local = relative(root, resolved);
    if (local === ".." || local.startsWith("../") || local.startsWith("..\\") || isAbsolute(local)) {
      throw new Error(`Worker 依赖 ${name} 解析到了随包目录之外`);
    }
  }
}
