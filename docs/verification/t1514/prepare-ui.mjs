// 在与 qa-run 同版、未经签发的独立 prod-a 上比较两个 Worker，共用同一份页面构建。
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

const [product, qa] = process.argv.slice(2);
const root = realpathSync(product), bench = realpathSync(qa);
assert.equal(basename(root), "prod-a");
assert.equal(basename(bench), "qa-run");
for (const dir of [root, bench]) assert(!existsSync(join(dir, ".git")));
const web = join(root, "frontend/.next/standalone/frontend");
assert(existsSync(join(web,"server.js")));
assert(!existsSync(join(web,".next/server/verdict-verify-key.json")));
assert(!existsSync(join(web,"runtime")));
const lab = join(root, "docs/verification/t1507");
const read = path => readFileSync(path, "utf8").replaceAll("\r\n", "\n");
const src = read(join(lab, "desktop-round.mjs"));
const replace = (s, a, b) => {
  assert.equal(s.split(a).length, 2);
  return s.replace(a,b);
};
const fixture = replace(src, "stream_max_retries=0", `stream_max_retries=0
[mcp_servers.first]
url="http://127.0.0.1:9/mcp"
[mcp_servers."my.test"]
url="http://127.0.0.1:9/mcp"`);
const workers = join(bench, "ai-worker/dist");
const hash = file => createHash("sha256").update(readFileSync(file)).digest("hex");
for (const name of ["base","candidate"]) {
  const out = join(root,"ai-worker","ui-"+name);
  assert.equal(realpathSync(dirname(out)), dirname(out));
  mkdirSync(out);
  const entry = "execution-worker.cjs";
  for (const file of [entry,"codex-acp.cjs","codex-status-worker.cjs","model-probe-worker.cjs"]) {
    const from = join(workers, name==="base" && file===entry ? "base" : "", file);
    copyFileSync(from, join(out,file));
    assert.equal(hash(from), hash(join(out,file)));
  }
  if (process.platform==="win32" && name==="candidate") {
    const file="codex-direct-check.exe";
    copyFileSync(join(workers,file),join(out,file));
    assert(readFileSync(join(out,entry)).includes(hash(join(out,file))));
  }
  const script = replace(fixture, '"ai-worker/dist"', JSON.stringify("ai-worker/ui-"+name));
  writeFileSync(join(lab,"ui-"+name+".mjs"),script,{flag:"wx"});
  console.log(name,hash(join(out,entry)));
}
