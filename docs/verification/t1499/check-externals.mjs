// 在安装目录下只加载 Next 产物引用的外置模块，不运行第三方应用。加载入口由构建前的对应名字决定。
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { existsSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { strict as assert } from "node:assert";
const runtime = realpathSync(
  process.argv[2] ?? resolve(import.meta.dirname, "../../../frontend/src-tauri/sidecar"),
);
const aliases = resolve(
  process.argv[3] ??
    resolve(import.meta.dirname, "../../../frontend/.next/standalone/frontend/.next/node_modules"),
);
const list = readdirSync(aliases)
  .flatMap((entry) =>
    entry.startsWith("@") ? readdirSync(join(aliases, entry)).map((x) => entry + "/" + x) : [entry],
  )
  .filter((x) => /^[\w@./-]+-[\da-f]{16}$/.test(x));
assert.ok(list.length);
const resolver = join(runtime, "frontend", "creatoros-module-resolver.cjs");
const layered = existsSync(resolver);
const candidates = list.map((alias) => {
  const { name, version } = JSON.parse(readFileSync(join(aliases, alias, "package.json"), "utf8"));
  const vendor = join(runtime, "frontend", ".next", "vendor");
  const specifier = layered && !existsSync(join(vendor, alias)) ? name : alias;
  if (layered && name === "ai") {
    const actual = JSON.parse(readFileSync(join(vendor, specifier, "package.json"), "utf8"));
    assert.equal(actual.name, name);
    assert.equal(actual.version, version);
  }
  return { specifier, alias, name, version };
});
if (layered) candidates.push({ specifier: "sharp", name: "sharp" });
const child = spawnSync(
  process.execPath,
  [
    ...(layered ? ["--require", resolver] : []),
    "--input-type=module",
    "-e",
    `
import {realpathSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {relative, isAbsolute} from "node:path";
for(const {specifier, name, version} of JSON.parse(process.argv[1])){
  try{
    const resolved=realpathSync(fileURLToPath(import.meta.resolve(specifier)));
    const rel=relative(process.argv[2],resolved);
    if(isAbsolute(rel)||rel.startsWith(".."))throw Error("outside");
    const mod = await import(specifier);
    if(name==="sharp"){
      const png=await mod.default({create:{width:2,height:2,channels:4,background:"#ffffff"}}).png().toBuffer();
      if(png.readUInt32BE(0)!==0x89504e47)throw Error("PNG");
    }
    if(name==="ai" && typeof mod.streamText!=="function")throw Error("streamText");
    if(name==="@xenova/transformers" && typeof mod.pipeline!=="function")throw Error("pipeline");
    if(name==="pdf-parse" && typeof mod.PDFParse!=="function")throw Error("PDFParse");
    console.log("OK",specifier,version??"");
  }catch(error){
    console.error("FAIL",specifier,error.code, error.message.slice(0,165));
    process.exitCode=1;
  }
}
`,
    JSON.stringify(candidates),
    runtime,
  ],
  {
    cwd: join(runtime, "frontend", ".next", "server"),
    env: { ...process.env, NODE_PATH: "", CREATOROS_RUNTIME_ROOT: runtime },
    encoding: "utf8",
    timeout: 180000,
    windowsHide: true,
  },
);
console.log(child.stdout);
if (child.status !== 0) throw Error(child.stderr || String(child.error || child.signal));
