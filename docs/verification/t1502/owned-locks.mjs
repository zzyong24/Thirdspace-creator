// 用已有的测试数据库归属校验启动临时实例，进程结束后关闭。只限本机测试。
import {resolve,join} from "node:path";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {createRequire} from "node:module";
const root=resolve(import.meta.dirname,"../../..");
const preload=join(root,"docs/verification/t1246/round-2/unit/owned-pg-runtime.cjs");
const runtime=createRequire(import.meta.url)(preload);
const signal=new AbortController();
if (!process.argv[2]) throw Error("请传入独立验收记录目录");
const state=await runtime.start({workspace:root,evidenceRoot:resolve(process.argv[2]),signal:signal.signal});
try {
  const files=process.argv.slice(3);
  if(!files.length) files.push("src/modules/creative-canvas/creative-canvas.service.test.ts");
  const child=spawn(process.execPath,["node_modules/vitest/vitest.mjs","run","--maxWorkers=1",...files],{
    cwd:join(root,"backend"),stdio:"inherit",
    env:{...state.env,NODE_ENV:"test",CI:"1",T1246_OWNED_PG_PRELOAD:"1",NODE_OPTIONS:"--require "+preload},
  });
  process.exitCode=(await once(child,"exit"))[0]??1;
} finally {
  await runtime.stop(state);
}
