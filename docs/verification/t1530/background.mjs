// 仅在隔离的源码副本设置后台测试窗口。Tao 0.35.3 在 macOS 启动末尾另有一次强制前置。
import {join} from 'node:path';
import {existsSync,realpathSync,readFileSync,writeFileSync,readdirSync,mkdirSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const parent=realpathSync('..'), read=file=>readFileSync(file,'utf8');
assert.equal(read(join(parent,'owner')).trim(),'creatoros-1530-4ffe1971');
assert(!existsSync('.git') && !existsSync('../.git'));
assert.match(JSON.parse(read('../identity.json')).appIdentifier,/^dev\.creatoros\.t1530\.q[a-f0-9]{10}$/);
const shell='frontend/src-tauri';
const lib=join(shell,'src/lib.rs');
assert(read(lib).includes('t1530::check_directory();'));
const noFocus='.focused(false).focusable(false)';
if (!read(lib).includes(noFocus)) {
  assert.equal(read(lib).split('.focused(false)').length,2);
  writeFileSync(lib,read(lib).replace('.focused(false)',noFocus));
}
if(process.platform==='darwin'){
  const version='tao-0.35.3';
  const root=join(process.env.CARGO_HOME,'registry/cache');
  const tarball=readdirSync(root).map(d=>join(root,d,version+'.crate')).find(existsSync);
  const checksum=read(join(shell,'Cargo.lock')).match(/name = "tao"\nversion = "0\.35\.3"\nsource = [^\n]+\nchecksum = "([a-f0-9]+)"/)?.[1];
  assert.equal(createHash('sha256').update(readFileSync(tarball)).digest('hex'),checksum);
  const out=join(parent,'background');
  mkdirSync(out);
  execFileSync('/usr/bin/tar',['-xzf',tarball,'-C',out]);
  const state=join(out,version,'src/platform_impl/macos/app_state.rs');
  const initial=read(state);
  const updated=initial.replace(/      window_activation_hack\(&ns_app\);\n[^{}]+?ns_app\.activateIgnoringOtherApps\(ignore\);/,
      '      let _ = ns_app; // Keep the test client in the background.');
  assert(!updated.includes('ns_app.activateIgnoringOtherApps(ignore);') && initial!==updated);
  writeFileSync(state,updated);
  writeFileSync(join(shell,'Cargo.toml'),'\n[patch.crates-io]\ntao={path="../../../background/'+version+'"}\n',{flag:'a'});
}
console.log('background-only');
