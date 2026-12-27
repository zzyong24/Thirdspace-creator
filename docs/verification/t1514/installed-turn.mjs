// 使用安装包的 Node 及原始 Worker。上层仍为隔离测试宿主，运行时目录只读。
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";

const [mode, n] = process.argv.slice(2);
const count=Number(n);
assert(["--fixed","--retained","--live-gpt-6.1-sol"].includes(mode));
const retained=mode==="--retained";
assert(Number.isInteger(count) && count>0 && (retained?count===45:count<=(mode==="--fixed"?12:6)));
if(retained)assert.equal(typeof globalThis.gc,"function");
assert(process.env.CREATOROS_RUNTIME_ROOT && basename(process.cwd())==="frontend");
assert(!process.env.DATABASE_URL && !process.env.CREATOROS_DB_DIR && !process.env.PGDATABASE && !process.env.PGHOST);
const bench=realpathSync("..");
assert(basename(bench)==="qa-run" && !existsSync(join(bench,".git")));
const lab=join(bench,"docs/verification/t1513");
const target=join(realpathSync(process.env.CREATOROS_RUNTIME_ROOT),"frontend/runtime/execution-worker.cjs");
assert.equal(realpathSync(target),target);
const hash=()=>createHash("sha256").update(readFileSync(target)).digest("hex");
const before=hash();
console.log("执行器 SHA-256",before);
const fixture=mode==="--fixed" || retained;
const script=readFileSync(join(lab,fixture?"through-chat-change.mts":"native-turn-change.mts"),"utf8");
const find='resolve(root, "ai-worker/dist/change/execution-worker.cjs")';
assert.equal(script.split(find).length,2);
const testFile=join(lab,"installed-"+randomUUID()+".mts");
writeFileSync(testFile,script.replace(find,()=>JSON.stringify(target)),{flag:"wx",mode:0o600});
try {
  process.argv=[process.execPath,testFile,"..",fixture?"codex":mode,String(count),...(retained?[mode]:[])];
  await import(pathToFileURL(testFile).href);
} finally {
  unlinkSync(testFile);
  assert.equal(hash(),before);
}
