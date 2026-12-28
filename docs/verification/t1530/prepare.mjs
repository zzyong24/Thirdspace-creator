// 仅适用于一次性 git archive。对在用仓库、旧包或未标记目录一律拒绝。
import { readFileSync, writeFileSync, existsSync, realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import {nativeScript} from './script.mjs';
const base = realpathSync('.');
const fixtures = dirname(fileURLToPath(import.meta.url));
const parent = dirname(base);
const read = file => readFileSync(file,'utf8');
const save = (file, content) => writeFileSync(file, content,{flag:'wx'});
assert.equal(basename(base), 'src');
assert.equal(read(join(parent,'owner')).trim(),'creatoros-1530-4ffe1971');
assert(!existsSync('.git') && !existsSync('../.git'));
const shell = join(base,'frontend/src-tauri');
const id = 'dev.creatoros.t1530.'+'q'+createHash('sha256').update(parent).digest('hex').slice(0,10);
const label = 'CreatorOS-QA1530';
function patch(file, changes) {
  let text = read(file);
  for (const [from,to] of changes) {
    assert.equal(text.split(from).length, 2, file+' 中缺少或重复 '+from.slice(0,48));
    text = text.replace(from, () => to);
  }
  writeFileSync(file,text);
}
if (process.argv[2]==='prepare') {
  const layout='frontend/src/app/layout.tsx';
  patch(layout,[
    ['import Script from "next/script";','import Script from "next/script";\nimport { NativeTrial } from "./t1530";'],
    ['<ThemeSync />','<ThemeSync />\n        {desktop ? <NativeTrial /> : null}'],
  ]);
  save('frontend/src/app/t1530.tsx', [
    '"use client";',
    'import {useEffect} from "react";',
    'import {client} from "@/lib/contract-client";',
    'import {fetchCreatorApi} from "@/lib/http-transport";',
    'import {invoke} from "@tauri-apps/api/core";',
    'export function NativeTrial(){',
    '  useEffect(()=>{window.dispatchEvent(new CustomEvent("t1530-ready",{detail:{client,fetchCreatorApi,invoke}}))},[]);',
    '  return null;',
    '}',
  ].join('\n'));
  // 原生 bundle/凭据标识也必须独立。保留产品身份、许可、签名、用户工作台和运行时实现。
  save('../identity.json',JSON.stringify({
    appIdentifier:id, displayName:label, binaryName:label, keychainService:id,
    packageRef:'creatoros-official', expectedChannelRef:'official',
  }));
  save('../tauri.qa.json',JSON.stringify({
    identifier:id, productName:label, mainBinaryName:label,
    bundle:process.platform==='darwin'?{targets:['app']}:{active:false},
  }));
  const lib=join(shell,'src/lib.rs');
  patch(lib,[
    ['pub fn run() {','pub fn run() {\n    t1530::check_directory();'],
    ['.invoke_handler(tauri::generate_handler![','.invoke_handler(tauri::generate_handler![\n            t1530::native_trial,'],
    ['.devtools(cfg!(debug_assertions))','.focused(false)\n            .devtools(cfg!(debug_assertions))'],
    ['.initialization_script(&init_script);','.initialization_script(&init_script)\n            .initialization_script(include_str!("t1530.js"));'],
    ['let port = find_free_port();','let port = find_free_port();\n            t1530::set_port(port);'],
    ['.setup(|app| {','.setup(|app| {\n            #[cfg(target_os="macos")]\n            app.set_activation_policy(tauri::ActivationPolicy::Accessory);'],
  ]);
  writeFileSync(lib,'\nmod t1530;\n',{flag:'a'});
  patch(join(shell,'build.rs'),[['tauri_build::AppManifest::new().commands(&[','tauri_build::AppManifest::new().commands(&[\n            "native_trial",']]);
  patch(join(shell,'capabilities/remote-sidecar.json'),[['"core:default",','"core:default",\n    "allow-native-trial",']]);
  patch(join(shell,'src/license.rs'),[['domain: "cloud.aitongban.creatoros.license".to_string(),','domain: "'+id+'.license".to_string(),']]);
  // 保留启动器写入和清理行为。Windows 的 PATH 在验收子进程内设置，避免污染 HKCU。
  patch(join(shell,'src/cli_access.rs'),[
    ['set_windows_user_path_directory(\n        path.parent().ok_or_else(|| "CLI 命令路径没有父目录".to_string())?,\n        true,\n    )?;',[
      '{',
      '        let mut paths=vec![path.parent().unwrap().to_path_buf()];',
      '        paths.extend(std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default()));',
      '        std::env::set_var("PATH",std::env::join_paths(paths).map_err(|_|"无效的试验路径")?);',
      '    }',
    ].join('\n')],
  ]);
  console.log('isolated',id);
} else assert.equal(process.argv[2],'compile');
const combined = nativeScript();
new Function(combined);
writeFileSync(join(shell,'src/t1530.js'),combined);
writeFileSync(join(shell,'src/t1530.rs'),read(join(fixtures,'native.rs')));
console.log('compiled',createHash('sha256').update(combined).digest('hex'));
