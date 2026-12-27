// 用独立 qa-run 中的原检测器复验随包文件。只在新建临时目录制造缺件和损坏，不写安装目录。
import assert from "node:assert/strict";
import { basename, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import cp from "node:child_process";

const [folder, expected] = process.argv.slice(2);
assert(folder && ["darwin","win32"].includes(process.platform));
const root = process.cwd();
assert(basename(root)==="qa-run" && !existsSync(join(root, ".git")));
const req = createRequire(join(root, "ai-worker/package.json"));
const sha = b => createHash("sha256").update(b).digest("hex");
const runtime = resolve(folder), file = "codex-direct-check.exe";
const exe = join(runtime, file);
const entry = readFileSync(join(runtime, "execution-worker.cjs"));
const meta = { os:process.platform, arch:process.arch, node:process.version, bundle:sha(entry) };
if (process.platform==="darwin") {
  assert(!existsSync(exe));
  console.log(JSON.stringify({...meta,probe:null}));
} else {
  assert.equal(process.arch,"x64");
  assert.match(expected,/^[a-f0-9]{64}$/);
  const stat = lstatSync(exe);
  assert(stat.isFile() && stat.nlink===1 && stat.size>0 && stat.size<=128*1024);
  const content = readFileSync(exe);
  assert.equal(sha(content),expected);
  assert(entry.includes(expected));
  const lab = mkdtempSync(join(tmpdir(),"qa1514-optional-"));
  const spawn = cp.spawn;
  try {
    const out = join(lab,"check.cjs");
    const target = join(lab,file);
    await req("esbuild").build({
      entryPoints:[join(root,"ai-worker/src/execution/codex-direct-check.ts")],outfile:out,
      format:"cjs",target:"node24",bundle:true,platform:"node",logLevel:"error",
      define:{__CREATOROS_DIRECT_PROBE_SHA256__:JSON.stringify(expected)}
    });
    let called=0,closed=0;
    cp.spawn=function(path,...args) {
      assert.equal(path,target);
      assert.equal(sha(readFileSync(path)),expected);
      called++;
      const child=spawn.call(this,path,...args);
      child.once("close",()=>closed++);
      return child;
    };
    syncBuiltinESMExports();
    const {startDirectCheck} = req(out);
    const run=async mode=>{
      const controller=new AbortController();
      const result=startDirectCheck(controller.signal);
      if (mode==="cancel") controller.abort();
      if (mode==="late") return result.finish();
      await delay(750);
      return result.finish();
    };
    assert.equal(await run("missing"),false);
    writeFileSync(target,Buffer.concat([content,Buffer.of(0)]),{flag:"wx"});
    assert.equal(await run("corrupt"),false);
    rmSync(target);
    writeFileSync(target,content,{flag:"wx"});
    assert.equal(await run("cancel"),false);
    assert.equal(await run("late"),false);
    await delay(100);
    assert.equal(called,0);
    const direct=await run("valid");
    assert.equal(called,1);
    assert.equal(closed,1);
    assert.equal(sha(readFileSync(exe)),expected);
    console.log(JSON.stringify({...meta,probe:expected,size:stat.size,defaultCases:4,called,closed,direct}));
  } finally {
    cp.spawn=spawn;
    syncBuiltinESMExports();
    rmSync(lab,{recursive:true,force:true});
  }
}
