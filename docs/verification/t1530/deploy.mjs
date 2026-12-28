// 只部署到本轮临时目录，禁止覆盖系统安装或历史包。
import {join} from 'node:path';
import {existsSync,mkdirSync,readFileSync,realpathSync,copyFileSync,statSync,constants,writeFileSync,renameSync,linkSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
const parent=realpathSync('.'), win=process.platform==='win32', mode=process.argv[2];
assert.equal(readFileSync('owner','utf8').trim(),'creatoros-1530-4ffe1971');
const identity=JSON.parse(readFileSync('identity.json','utf8'));
assert.match(identity.appIdentifier,/^dev\.creatoros\.t1530\.q[a-f0-9]{10}$/);
const name=identity.binaryName;
assert.equal(name,'CreatorOS-QA1530');
assert(['release','business'].includes(mode));
const shell=join(parent,'src/frontend/src-tauri');
const dist=join(shell,'target',mode==='release'?'release-fast':'debug');
const dest=join(parent,'deploy',mode);
if(!existsSync('deploy'))mkdirSync('deploy');
assert.equal(realpathSync('deploy'),join(parent,'deploy'));
const artifact=ext=>[name,'creatoros-desktop'].map(n=>join(dist,n+ext)).find(existsSync);
const exe=artifact(win?'.exe':'');
const copy=(source,path)=>{assert(source && statSync(source).size);copyFileSync(source,path,constants.COPYFILE_EXCL)};
// 联调也必须从安装资源运行。只在一次性编译树里移开 debug 优先读取的产物，
// 不改变产品选择运行环境的逻辑，不设置 CREATOROS_SIDECAR_DIR。
if (mode==='business') {
  assert.equal(realpathSync(shell),shell);
  assert(!existsSync('.git') && !existsSync('src/.git') && !existsSync(dest));
  const dev=join(shell,'sidecar'), saved=join(shell,'sidecar.build-only');
  if (existsSync(dev)) {
    assert(!existsSync(saved) && realpathSync(dev)===dev && existsSync(join(dev,'frontend/server.js')));
    renameSync(dev,saved);
  }
  assert(!existsSync(dev) && existsSync(join(saved,'frontend/server.js')));
}
const assets=dir=>{
  copy(join(shell,'THIRD_PARTY_NOTICES.md'),join(dir,'THIRD_PARTY_NOTICES.md'));
  for (const name of ['sidecar.tar.gz','sidecar.tar.gz.sig']) {
    const from=join(shell,name), to=join(dir,name);
    // 两个部署包共用本次只读的压缩包，节约临时空间。
    if (mode==='business') linkSync(from,to);
    else copy(from,to);
  }
};
if(win) {
  mkdirSync(dest);
  copy(exe,join(dest,name+'.exe'));
  const server=join(shell,'binaries/creatoros-server-x86_64-pc-windows-msvc.exe');
  copy(server,join(dest,'creatoros-server.exe'));
  assets(dest);
}else{
  assert.equal(process.platform,'darwin');
  const app=join(dest,name+'.app');
  const bundle=join(shell,'target/release-fast/bundle/macos',name+'.app');
  const run=(file,...args)=>execFileSync(file,args,{stdio:'pipe',encoding:'utf8'}).trim();
  assert.match(readFileSync(join(parent,'background/tao-0.35.3/src/platform_impl/macos/app_state.rs'),'utf8'),/Keep the test client in the background/);
  const id=run('/usr/libexec/PlistBuddy','-c','Print :CFBundleIdentifier',join(bundle,'Contents/Info.plist'));
  mkdirSync(dest);
  if(mode==='release'){
    assert.equal(id,identity.appIdentifier);
    run('/usr/bin/codesign','--verify','--deep','--strict',bundle);
    run('/usr/bin/ditto',bundle,app);
  }else{
    const src=join(bundle,'Contents');
    const contents=join(app,'Contents');
    mkdirSync(join(contents,'MacOS'),{recursive:true});
    mkdirSync(join(contents,'Resources'));
    copy(join(src,'Info.plist'),join(contents,'Info.plist'));
    copy(exe,join(contents,'MacOS',name));
    assets(join(contents,'Resources'));
    if(existsSync(join(src,'Resources/icon.icns')))copy(join(src,'Resources/icon.icns'),join(contents,'Resources/icon.icns'));
    run('/usr/libexec/PlistBuddy','-c','Set :CFBundleIdentifier '+identity.appIdentifier,join(contents,'Info.plist'));
    run('/usr/bin/codesign','--force','--sign','-','--timestamp=none',app);
  }
  run('/usr/bin/codesign','--verify','--deep','--strict',app);
}
writeFileSync(join(dest,'test.sha'),createHash('sha256').update(readFileSync(join(shell,'src/t1530.js'))).digest('hex'),{flag:'wx'});
console.log('deployed',mode,identity.appIdentifier);
