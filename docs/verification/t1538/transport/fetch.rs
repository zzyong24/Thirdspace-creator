// 此入口只编入独立验收进程。网络、清单、验证与落盘调用桌面版原模块。
use manifest::{Offer, Trust, INVALID};
use sha2::{Digest, Sha256};
use std::io::{ErrorKind, Read};
use std::path::PathBuf;
use std::time::Instant;

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Expected {
    address: std::net::SocketAddr,
    cert: String,
    target: String,
    from: String,
    to: String,
    manifest: String,
    sha256: String,
    size: u64,
    base: Option<PathBuf>,
    previous: Option<Previous>,
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Previous {
    manifest: String,
    path: PathBuf,
}

// 在计时前验证原始基线包。临时降低比较版本只为让旧清单走一遍真实签名和目标归属检查。
fn verify_previous(trust: &Trust, old: Previous) -> manifest::Result<String> {
    let mut reader = trust.clone();
    reader.current = "0.0.0".into();
    let release = reader.signed(old.manifest.as_bytes())?;
    if release.version != trust.current || !old.path.is_absolute() {
        return Err(INVALID);
    }
    let package = std::fs::File::open(old.path).map_err(|_| "旧包无法读取")?;
    reader.verify_stream(&release, package, std::io::sink(), |_| Ok(()))?;
    Ok(release.sha256)
}

fn fetch() -> manifest::Result<serde_json::Value> {
    let mut args = std::env::args_os().skip(1);
    let data = PathBuf::from(args.next().ok_or(INVALID)?);
    if args.next().is_some()
        || !data.is_absolute()
        || !std::fs::symlink_metadata(&data).is_ok_and(|m| m.is_dir())
        || !matches!(std::fs::symlink_metadata(data.join("desktop-update-v1")), Err(e) if e.kind() == ErrorKind::NotFound)
    {
        return Err("需要不含更新缓存的独立测试目录");
    }
    let input: Expected = serde_json::from_reader(std::io::stdin().lock().take(256 * 1024))
        .map_err(|_| "验收参数无效")?;
    let trust = Trust::compiled()?;
    if trust.package != "creatoros-official"
        || trust.target != input.target
        || trust.current != input.from
        || input.address.ip() != std::net::Ipv4Addr::LOCALHOST
        || input.address.port() == 0
    {
        return Err("编译身份、平台、起始版本或回环地址不符");
    }
    let old = input
        .previous
        .map(|v| verify_previous(&trust, v))
        .transpose()?;
    let cert = reqwest::Certificate::from_pem(input.cert.as_bytes()).map_err(|_| "临时证书无效")?;
    let client = storage::client_builder()
        .no_proxy()
        .tls_built_in_root_certs(false)
        .resolve("creatoros.aitongban.cloud", input.address)
        .add_root_certificate(cert)
        .build()
        .map_err(|_| "无法建立回环下载客户端")?;
    let store = storage::Store::open(&data)?;
    let start = Instant::now();
    let (offer, bytes) = store.read_offer(&trust, &client)?;
    let Offer::Signed(release) = offer else {
        return Err("未识别签名更新");
    };
    let digest = format!("{:x}", Sha256::digest(&bytes));
    if digest != input.manifest
        || release.version != input.to
        || release.sha256 != input.sha256
        || release.size != input.size
    {
        return Err("清单与测试目标不符");
    }
    let mut progress = 0;
    let transfer = Instant::now();
    let result = store.download_from(&trust, &client, &bytes, input.base.as_deref(), |n| {
        if n > release.size {
            return Err(INVALID);
        }
        progress = n;
        Ok(())
    })?;
    let download_ms = transfer.elapsed().as_millis();
    let total_ms = start.elapsed().as_millis();
    drop(store);

    // 再次从磁盘打开并验证产物，绝不使用首次返回的成功状态替代。
    let reopening = Instant::now();
    let reopened = storage::Store::open(&data)?;
    let verified = reopened.verified(&trust)?;
    if progress != release.size
        || result.sha256 != release.sha256
        || verified.sha256 != release.sha256
        || verified.size != release.size
        || verified.version != release.version
        || storage::limited(&reopened.0.join("ready.json"), manifest::MAX_MANIFEST)? != bytes
    {
        return Err("下载进度、落盘或重开验签不一致");
    }
    let reopen_ms = reopening.elapsed().as_millis();
    let mut same = trust.clone();
    same.current = verified.version.clone();
    let (again, doc) = reopened.read_offer(&same, &client)?;
    if doc != bytes || !matches!(again, Offer::Current) || reopened.ready(&same)?.is_some() {
        return Err("同版本仍然提示可升级");
    }
    Ok(serde_json::json!({
        "target": trust.target, "from": trust.current, "to": release.version,
        "manifestSha256": digest, "sha256": verified.sha256, "size": verified.size,
        "verifiedPreviousSha256": old, "usedBaseArgument": input.base.is_some(),
        "reconstructedBytes": progress, "downloadAndVerifyMs": download_ms,
        "checkDownloadAndVerifyMs": total_ms, "reopenAndVerifyMs": reopen_ms,
        "reopened": true, "sameVersion": true
    }))
}

pub fn run() {
    match fetch() {
        Ok(proof) => println!("{proof}"),
        Err(reason) => {
            eprintln!("原生下载验收失败，{reason}");
            std::process::exit(1);
        }
    }
}
