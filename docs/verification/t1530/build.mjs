// 本地验收只调用仓库的本机打包入口，不下载发布密钥、不替换已安装客户端。
import { join, resolve } from 'node:path';
import { readFileSync, realpathSync, existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import assert from 'node:assert/strict';
const stage = process.argv[2];
const parent = realpathSync('..'), frontend = resolve('frontend');
assert.equal(readFileSync(join(parent,'owner'),'utf8').trim(),'creatoros-1530-4ffe1971');
assert(!existsSync('.git') && !existsSync('../.git'));
assert(['bhome','home'].some(n => realpathSync(homedir())===join(parent,n)));
assert(!process.env.GITHUB_ACTIONS && !process.env.TAURI_SIGNING_PRIVATE_KEY && !process.env.CREATOROS_RELEASE);
assert(!Object.keys(process.env).some(k=>/^(CREATOROS_.*(?:SECRET|TOKEN|SIGNING_KEY|PRIVATE_KEY|CODE$)|BWS_ACCESS_TOKEN)/.test(k)));
const {buildLocalPackageEnv}=await import(pathToFileURL(join(frontend,'scripts/desktop/package-local.mjs')));
const env = buildLocalPackageEnv({homeDir:homedir(), baseEnv:{
  ...process.env, CREATOROS_PACKAGE_IDENTITY_PATH:join(parent,'identity.json'),
  CREATOROS_TAURI_PACKAGE_CONFIG:join(parent,'tauri.qa.json'),CREATOROS_LOCAL_SKIP_INSTALL:'1',
}});
assert.equal(env.CREATOROS_LOCAL_PACKAGE,'1');
assert.equal(env.CREATOROS_PACKAGE_BUILD_ONLY,'1');
function run(args, settings=env, cwd=frontend) {
  let r=spawnSync(process.execPath,args,{stdio:'inherit',env:settings,cwd});
  if (r.status!==0) process.exit(r.status??1);
}
const publicEnv={...env};
delete publicEnv.CREATOROS_VERDICT_SIGNING_KEY_B64;
delete publicEnv.CREATOROS_UPDATE_ROOT_PRIVATE_KEY_PATH;
if(stage==='package'||stage==='reuse'){
  if(stage==='reuse') {
    assert(existsSync(join(frontend,'src-tauri/sidecar/frontend/server.js')));
    env.CREATOROS_SKIP_SIDECAR_REBUILD='1';
  } else {
    run(['ai-worker/scripts/build.mjs'],publicEnv,process.cwd());
    if(process.platform==='win32'){
      run(['tools/windows-closure-rat/build-production-closure.mjs','--prepare-package','--build-only'],{
        ...publicEnv,CREATOROS_SIDECAR_SIGNING_REQUIRED:'1',
      },process.cwd());
    }
  }
  if(process.platform==='win32'){
    assert(existsSync(join(frontend,'src-tauri/sidecar/frontend/creatoros-module-resolver.cjs')));
    Object.assign(env,{CREATOROS_PRODUCTION_CLOSURE:'1',CREATOROS_SKIP_SIDECAR_REBUILD:'1'});
  }
  run(['scripts/desktop/package.mjs']);
} else if(stage==='debug'||stage==='shell') {
  assert(existsSync(join(frontend,'src-tauri/sidecar.tar.gz.sig')));
  delete env.CREATOROS_UPDATE_ROOT_PRIVATE_KEY_PATH;
  Object.assign(env,{CREATOROS_SKIP_SIDECAR_REBUILD:'1',CREATOROS_SKIP_TARBALL:'1',CREATOROS_SIDECAR_SIGNING_REQUIRED:'1'});
  if(process.platform==='win32')env.CREATOROS_PRODUCTION_CLOSURE='1';
  const args=['node_modules/@tauri-apps/cli/tauri.js','build','--config',env.CREATOROS_TAURI_PACKAGE_CONFIG,'--config','{"bundle":{"createUpdaterArtifacts":false}}'];
  if (stage==='debug') {
    Object.assign(env,{CREATOROS_CLIENT_CONFIG_PULL_ENABLED:'0', CREATOROS_MODEL_CONFIGURATION_AUTHORITY:'local'});
    args.push('--debug','--no-bundle');
  } else {
    if(process.platform==='darwin') args.push('--config','{"bundle":{"macOS":{"signingIdentity":"-"}}}');
    args.push('--','--profile','release-fast');
  }
  run(args,env);
} else throw Error('未知验收构建入口');
