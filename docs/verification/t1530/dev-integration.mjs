// 在非分发的 Rust 联调目标中复用仓库自身的 LicenseHttp 单测端口。
// 只在隔离标识 + 独立开发项目 + 测试目录下可运行，且编译器必须打开 debug_assertions。
// 全程保留产品校验、签名、时钟、重放保护、初始未激活态、重启和工作进程认证。
import { readFileSync, writeFileSync, existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
const parent=realpathSync('..');
const read=path=>readFileSync(path,'utf8');
assert.equal(read(join(parent,'owner')).trim(),'creatoros-1530-4ffe1971');
assert(!existsSync('.git') && !existsSync('../.git'));
const identity=JSON.parse(read('../identity.json'));
assert.match(identity.appIdentifier,/^dev\.creatoros\.t1530\.q[a-f0-9]{10}$/);
assert.equal(identity.keychainService,identity.appIdentifier);
assert.equal(JSON.parse(read('../tauri.qa.json')).identifier,identity.appIdentifier);
assert(existsSync('frontend/src-tauri/sidecar.tar.gz.sig'));
const file='frontend/src-tauri/src/license.rs';
const source=read(file);
const start=source.indexOf('    struct FakeServer {');
const end=source.indexOf('    fn config(pk_b64:',start);
assert(start>source.indexOf('#[cfg(test)]\nmod tests {') && end>start);
const original='    let config = LicenseConfig::from_env(ctx.machine_id.clone());\n    let http = ReqwestHttp {\n        timeout: std::time::Duration::from_secs(120),\n    };';
assert.equal(source.split(original).length,2);
const stub=source.slice(start,end);
assert(stub.includes('impl LicenseHttp for FakeServer') && stub.includes('fn valid_body()'));
const fixture=[
'#[cfg(not(debug_assertions))]',
'compile_error!("T1530 dev integration must never be distributed");',
'#[cfg(debug_assertions)]',
'mod t1530_service {',
'    use super::*;',
'    use ed25519_dalek::{Signer, SigningKey};',
'    use std::cell::{Cell, RefCell};',
'    const TEST_HOST: &str = "license.test";',
stub,
'    pub(super) fn ports(ctx: &ShellLicenseCtx) -> (LicenseConfig, impl LicenseHttp) {',
'        let id = env!("CREATOROS_BUILTIN_APP_IDENTIFIER");',
'        assert!(id.starts_with("dev.creatoros.t1530.q"));',
'        assert_eq!(ctx.app_data_dir.file_name().unwrap().to_str(), Some(id));',
'        let mut config=LicenseConfig::from_env(ctx.machine_id.clone());',
'        assert!(config.strict_verify);',
'        assert_eq!(config.project_key,"t1530_dev");',
'        assert_eq!(config.base_url,"https://license.test");',
'        let key=SigningKey::from_bytes(&rand::random());',
'        config.public_key_b64=base64::engine::general_purpose::STANDARD.encode(key.verifying_key().to_bytes());',
'        let mut body=valid_body();',
'        let now=SystemClock.wall_ms();',
'        body["expiresAt"]=serde_json::Value::String(format_iso_ms(now+3600000));',
'        body["serverTime"]=serde_json::Value::String(format_iso_ms(now));',
'        let mut port=FakeServer::ok(key,body);',
'        port.date=httpdate::fmt_http_date(std::time::SystemTime::now());',
'        (config,port)',
'    }',
'}',
].join('\n');
writeFileSync(file,source.replace(original,'    let (config,http)=t1530_service::ports(ctx);')+'\n'+fixture+'\n');
console.log('development-only isolated integration test');
