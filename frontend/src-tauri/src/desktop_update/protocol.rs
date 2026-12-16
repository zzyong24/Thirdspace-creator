//! 两个独立信任根。清单签名覆盖原始字节，安装签名覆盖原始 Tauri 制品。
//! SEMANTIC_BOUNDARY_ALLOW: 固定身份、版本、分块和数字签名的确定性验证。
use base64::{engine::general_purpose::STANDARD, Engine};
use creatoros_update_transfer::{validate, Blob, Delta};
use ed25519_dalek::{Signature, VerifyingKey};
use reqwest::blocking::Client;
use semver::Version;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io::{Read, Seek},
    path::Path,
    time::Duration,
};
use url::{Host, Url};

pub(super) const MAX_MANIFEST_BYTES: usize = 2 * 1024 * 1024;
const DOMAIN: &[u8] = b"CreatorOS/desktop-update/v1\0";
const BAD_SOURCE: &str = "此安装包的更新来源不可用，请使用原下载页。";
const BAD_MANIFEST: &str = "更新信息校验失败，请稍后重试或从原下载页获取完整安装包。";
pub(super) const BAD_FILE: &str = "更新包签名或内容不匹配，未安装。请重新检查更新。";
pub(super) const NETWORK: &str = "暂时无法连接更新服务，请检查网络后重试。";

#[derive(Clone)]
pub(super) struct Source {
    pub base: Url,
    channel: String,
    package_ref: String,
    app_identifier: String,
    expected_channel_ref: String,
    target: String,
    current: Version,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Envelope {
    version: String,
    notes: String,
    signature: String,
    url: String,
    creatoros: Signed,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Signed {
    payload: String,
    signature: String,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Release {
    schema: u8,
    package_ref: String,
    app_identifier: String,
    expected_channel_ref: String,
    target: String,
    channel: String,
    pub version: String,
    pub notes: String,
    signature: String,
    pub full: Blob,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub delta: Option<Delta>,
}

fn slug(text: &str) -> bool {
    (2..=63).contains(&text.len())
        && !text.starts_with('-')
        && text
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

// 只有网络暂时不可用时才保留此前已验证的下载。拒绝的来源与清单不可继续安装。
#[derive(Debug)]
pub(super) enum CheckFailure {
    Offline,
    Rejected(String),
}

impl Source {
    pub fn new(
        package_ref: &str,
        app_identifier: &str,
        expected_channel_ref: &str,
        target: &str,
        current: &str,
        compiled_endpoint: Option<&str>,
    ) -> Result<Self, String> {
        if !matches!(
            target,
            "darwin-aarch64" | "darwin-x86_64" | "windows-x86_64"
        ) || !slug(package_ref)
        {
            return Err(BAD_SOURCE.into());
        }
        // 只读取随应用编译的包级配置。官方的历史公开入口仍供老版本手动检查。
        let (origin, channel) = match compiled_endpoint {
            None if package_ref == "creatoros-official"
                && app_identifier == "cloud.aitongban.creatoros"
                && expected_channel_ref == "official" =>
            {
                ("https://creatoros.aitongban.cloud".to_owned(), "stable")
            }
            Some(endpoint) => {
                let url = Url::parse(endpoint).map_err(|_| BAD_SOURCE)?;
                let base = url.origin().ascii_serialization();
                let prefix = format!("{base}/updates/v2/packages/{package_ref}/");
                let channel = endpoint
                    .strip_prefix(&prefix)
                    .and_then(|s| s.strip_suffix("/latest.json"))
                    .filter(|s| slug(s))
                    .ok_or(BAD_SOURCE)?;
                if url.scheme() != "https"
                    || url.port().is_some()
                    || url.as_str() != endpoint
                    || !matches!(url.host(),Some(Host::Domain(domain)) if domain.contains('.') && !domain.ends_with('.'))
                {
                    return Err(BAD_SOURCE.into());
                }
                (base, channel)
            }
            None => return Err(BAD_SOURCE.into()),
        };
        Ok(Self {
            base: Url::parse(&format!(
                "{origin}/updates/v2/packages/{package_ref}/{channel}/{target}/"
            ))
            .map_err(|_| BAD_SOURCE)?,
            channel: channel.to_owned(),
            package_ref: package_ref.to_owned(),
            app_identifier: app_identifier.to_owned(),
            expected_channel_ref: expected_channel_ref.to_owned(),
            target: target.to_owned(),
            current: Version::parse(current).map_err(|_| BAD_SOURCE)?,
        })
    }

    pub fn from_app(app: &tauri::AppHandle) -> Result<Self, String> {
        let endpoints = app
            .config()
            .plugins
            .0
            .get("updater")
            .and_then(|v| v["endpoints"].as_array())
            .ok_or(BAD_SOURCE)?;
        let endpoint = match endpoints.as_slice() {
            [] => None,
            [single] => Some(single.as_str().ok_or(BAD_SOURCE)?),
            _ => return Err(BAD_SOURCE.into()),
        };
        if app.config().identifier != env!("CREATOROS_BUILTIN_APP_IDENTIFIER") {
            return Err(BAD_SOURCE.into());
        }
        Self::new(
            env!("CREATOROS_BUILTIN_PACKAGE_REF"),
            env!("CREATOROS_BUILTIN_APP_IDENTIFIER"),
            env!("CREATOROS_BUILTIN_EXPECTED_CHANNEL_REF"),
            &tauri_plugin_updater::target().ok_or(BAD_SOURCE)?,
            &app.package_info().version.to_string(),
            endpoint,
        )
    }

    /// None 表示旧站尚无按系统区分的新清单，保留公开版本检查。
    pub fn fetch(&self) -> Result<Option<Vec<u8>>, CheckFailure> {
        let client = Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(120))
            .build()
            .map_err(|_| CheckFailure::Offline)?;
        let response = client
            .get(
                self.base
                    .join("latest.json")
                    .map_err(|_| CheckFailure::Rejected(BAD_SOURCE.into()))?,
            )
            .header("Accept", "application/json")
            .header("Cache-Control", "no-cache")
            .send()
            .map_err(|_| CheckFailure::Offline)?;
        match response.status().as_u16() {
            204 | 404 | 410 => return Ok(None),
            200 => {}
            // 重定向（不跟随）、公司代理或网关鉴权多由当前网络环境造成；已验签的更新不能因此作废。
            300..=399 | 401 | 403 | 407 | 408 | 429 | 500..=599 => {
                return Err(CheckFailure::Offline)
            }
            _ => return Err(CheckFailure::Rejected(BAD_SOURCE.into())),
        }
        // Tauri check() 不限制响应大小。分批截断，未知长度的响应也要遵守同一上限。
        let mut bytes = Vec::new();
        response
            .take((MAX_MANIFEST_BYTES + 1) as u64)
            .read_to_end(&mut bytes)
            .map_err(|_| CheckFailure::Offline)?;
        if bytes.len() > MAX_MANIFEST_BYTES {
            return Err(CheckFailure::Rejected(BAD_MANIFEST.into()));
        }
        // 强制门户、代理错误页常以 200 返回网页。不是 JSON 对象的响应按网络暂不可用处理；
        // 真正的清单仍须通过下面的根签名校验，这里不放宽任何验证。
        if bytes.iter().find(|b| !b.is_ascii_whitespace()) != Some(&b'{') {
            return Err(CheckFailure::Offline);
        }
        Ok(Some(bytes))
    }

    pub fn verify(&self, bytes: &[u8], root: &[u8; 32]) -> Result<Option<Release>, String> {
        if bytes.len() > MAX_MANIFEST_BYTES {
            return Err(BAD_MANIFEST.into());
        }
        let envelope: Envelope = serde_json::from_slice(bytes).map_err(|_| BAD_MANIFEST)?;
        let payload = STANDARD
            .decode(envelope.creatoros.payload)
            .map_err(|_| BAD_MANIFEST)?;
        let signature = STANDARD
            .decode(envelope.creatoros.signature)
            .map_err(|_| BAD_MANIFEST)?;
        VerifyingKey::from_bytes(root)
            .map_err(|_| BAD_MANIFEST)?
            .verify_strict(
                &[DOMAIN, payload.as_slice()].concat(),
                &Signature::from_slice(&signature).map_err(|_| BAD_MANIFEST)?,
            )
            .map_err(|_| BAD_MANIFEST)?;
        let release: Release = serde_json::from_slice(&payload).map_err(|_| BAD_MANIFEST)?;
        validate(&release.full, release.delta.as_ref()).map_err(|_| BAD_MANIFEST)?;
        if release.schema != 1
            || release.package_ref != self.package_ref
            || release.expected_channel_ref != self.expected_channel_ref
            || release.channel != self.channel
            || release.app_identifier != self.app_identifier
            || release.target != self.target
            || release.version != envelope.version
            || release.notes != envelope.notes
            || release.signature != envelope.signature
            || release.signature.trim().is_empty()
            || release.signature.len() > 16384
            || release.notes.len() > 65536
            || release.version.len() > 128
            || envelope.url != format!("{}objects/{}", self.base, release.full.sha256)
        {
            return Err(BAD_MANIFEST.into());
        }
        let version = Version::parse(&release.version).map_err(|_| BAD_MANIFEST)?;
        if !version.cmp_precedence(&self.current).is_gt() {
            return Ok(None);
        }
        Ok(Some(release))
    }
}

fn decoded_text(s: &str) -> Result<String, String> {
    String::from_utf8(STANDARD.decode(s).map_err(|_| BAD_FILE)?).map_err(|_| BAD_FILE.into())
}

impl Release {
    /// 流式复核文件内容和 Tauri minisign，返回打开的同一个句柄，不根据 UI 参数重开文件。
    pub fn open_verified(&self, file: &Path, public_key: &str) -> Result<File, String> {
        self.open_interruptible(file, public_key, &std::sync::atomic::AtomicBool::new(false))
    }

    pub fn open_interruptible(
        &self,
        file: &Path,
        public_key: &str,
        stop: &std::sync::atomic::AtomicBool,
    ) -> Result<File, String> {
        let mut file = File::open(file).map_err(|_| BAD_FILE)?;
        let metadata = file.metadata().map_err(|_| BAD_FILE)?;
        if !metadata.is_file() || metadata.len() != self.full.size {
            return Err(BAD_FILE.into());
        }
        let key =
            minisign_verify::PublicKey::decode(&decoded_text(public_key)?).map_err(|_| BAD_FILE)?;
        let signature = minisign_verify::Signature::decode(&decoded_text(&self.signature)?)
            .map_err(|_| BAD_FILE)?;
        let mut verifier = key.verify_stream(&signature).map_err(|_| BAD_FILE)?;
        let mut sha = Sha256::new();
        let mut buf = vec![0u8; 256 * 1024];
        loop {
            if stop.load(std::sync::atomic::Ordering::Acquire) {
                return Err(super::CANCELLED.into());
            }
            let len = file.read(&mut buf).map_err(|_| BAD_FILE)?;
            if len == 0 {
                break;
            }
            verifier.update(&buf[..len]);
            sha.update(&buf[..len]);
        }
        if format!("{:x}", sha.finalize()) != self.full.sha256 {
            return Err(BAD_FILE.into());
        }
        verifier.finalize().map_err(|_| BAD_FILE)?;
        file.rewind().map_err(|_| BAD_FILE)?;
        Ok(file)
    }
}

#[cfg(test)]
mod tests;

#[cfg(test)]
mod interop;
