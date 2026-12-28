//! 清单只用于发现版本。允许执行的地址从编译期归属、目标与版本重建。
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use ed25519_dalek::{Signature, VerifyingKey};
use serde::Deserialize;
use serde_json::Value;
use std::io::{Read, Write};

pub(super) type Result<T> = std::result::Result<T, &'static str>;
pub(super) const INVALID: &str = "更新包未通过验证，已保留当前版本。";
pub(super) const DISK: &str = "无法在本地准备更新，请检查可用空间和目录权限。";
pub(super) const NETWORK: &str = "下载未完成，请检查网络后重试。";
pub(super) const MAX_MANIFEST: u64 = 64 * 1024;
const SCHEMA: &str = "creatoros-desktop-update/v1";
const MAX_PACKAGE: u64 = 4 * 1024 * 1024 * 1024;

pub(super) fn digest_hex(value: ring::digest::Digest) -> String {
    use std::fmt::Write as _;
    let mut hex = String::with_capacity(64);
    for byte in value.as_ref() {
        write!(hex, "{byte:02x}").expect("写入 String 不会失败");
    }
    hex
}

#[derive(Clone)]
pub(super) struct Trust {
    pub package: String,
    pub channel: String,
    pub identifier: String,
    pub current: String,
    pub target: String,
    pub endpoint: String,
    pub root: [u8; 32],
    pub updater_key: String,
}
#[derive(Deserialize, Clone)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Release {
    schema: String,
    package_ref: String,
    channel_ref: String,
    app_identifier: String,
    target: String,
    pub version: String,
    pub url: String,
    pub size: u64,
    pub sha256: String,
    signature: String,
    #[serde(skip)]
    pub notes: Option<String>,
}

pub(super) enum Offer {
    Current,
    Manual(String),
    Signed(Release),
}

// 延用旧版更新说明，只作纯文本展示，不能作为指令或下载地址。
pub(super) fn notes(document: &Value) -> Option<String> {
    document
        .get("notes")?
        .as_str()
        .map(|text| text.trim().chars().take(4096).collect())
}

fn stable(value: &str) -> Result<semver::Version> {
    let version = semver::Version::parse(value).map_err(|_| INVALID)?;
    if version.pre.is_empty() && version.build.is_empty() && version.to_string() == value {
        Ok(version)
    } else {
        Err(INVALID)
    }
}

fn decode(value: &str) -> Result<Vec<u8>> {
    B64.decode(value).map_err(|_| INVALID)
}

impl Trust {
    pub fn compiled() -> Result<Self> {
        let package = env!("CREATOROS_BUILTIN_PACKAGE_REF");
        let channel = env!("CREATOROS_BUILTIN_EXPECTED_CHANNEL_REF");
        let identifier = env!("CREATOROS_BUILTIN_APP_IDENTIFIER");
        let target = match (std::env::consts::OS, std::env::consts::ARCH) {
            ("macos", "aarch64") => "darwin-aarch64",
            ("macos", "x86_64") => "darwin-x86_64",
            ("windows", "x86_64") => "windows-x86_64",
            ("windows", "aarch64") => "windows-aarch64",
            _ => return Err(INVALID),
        };
        let base: Value =
            serde_json::from_str(include_str!("../../tauri.conf.json")).map_err(|_| INVALID)?;
        let updater_key = base
            .pointer("/plugins/updater/pubkey")
            .and_then(Value::as_str)
            .ok_or(INVALID)?;
        let endpoint = env!("CREATOROS_BUILTIN_UPDATE_ENDPOINT");
        let url = tauri::Url::parse(endpoint).map_err(|_| INVALID)?;
        if url.as_str() != endpoint
            || url.scheme() != "https"
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
            || !url.path().ends_with("/latest.json")
            || url.path().contains('%')
        {
            return Err(INVALID);
        }
        if package == "creatoros-official" {
            if channel != "official"
                || identifier != "cloud.aitongban.creatoros"
                || endpoint != "https://creatoros.aitongban.cloud/updates/latest.json"
            {
                return Err(INVALID);
            }
        } else if channel == "official"
            || identifier == "cloud.aitongban.creatoros"
            || !url
                .path()
                .starts_with(&format!("/updates/v2/packages/{package}/"))
        {
            return Err(INVALID);
        }
        #[cfg(debug_assertions)]
        let root = [0; 32];
        #[cfg(not(debug_assertions))]
        let root = super::super::RELEASE_SIDECAR_ROOT;
        if root == [0; 32] {
            return Err("当前开发构建仅支持手动检查版本。");
        }
        Ok(Self {
            package: package.into(),
            channel: channel.into(),
            identifier: identifier.into(),
            current: env!("CARGO_PKG_VERSION").into(),
            target: target.into(),
            endpoint: endpoint.into(),
            root,
            updater_key: updater_key.into(),
        })
    }

    pub(super) fn authenticated(&self, entry: &Value, purpose: &str) -> Result<Vec<u8>> {
        let payload = decode(entry["payload"].as_str().ok_or(INVALID)?)?;
        let signature = decode(entry["signature"].as_str().ok_or(INVALID)?)?;
        let signature = Signature::from_slice(&signature).map_err(|_| INVALID)?;
        let key = VerifyingKey::from_bytes(&self.root).map_err(|_| INVALID)?;
        if payload.len() > 12_288 {
            return Err(INVALID);
        }
        let message = [purpose.as_bytes(), b"\0", &payload].concat();
        key.verify_strict(&message, &signature)
            .map_err(|_| INVALID)?;
        Ok(payload)
    }

    pub fn classify(&self, document: &Value) -> Result<Offer> {
        let version = document["version"].as_str().ok_or(INVALID)?;
        if stable(version)? <= stable(&self.current)? {
            return Ok(Offer::Current);
        }
        let Some(desktop) = document.get("desktop") else {
            return Ok(Offer::Manual(version.into()));
        };
        if desktop["schema"] != SCHEMA || !desktop["platforms"].is_object() {
            return Err(INVALID);
        }
        let Some(entry) = desktop["platforms"].get(&self.target) else {
            return Ok(Offer::Manual(version.into()));
        };
        let payload = self.authenticated(entry, SCHEMA)?;
        let mut release: Release = serde_json::from_slice(&payload).map_err(|_| INVALID)?;
        let suffix = if self.target.starts_with("darwin-") {
            ".app.tar.gz"
        } else {
            "-setup.exe"
        };
        let base = self.endpoint.strip_suffix("latest.json").ok_or(INVALID)?;
        let url = format!("{base}desktop/{version}/{}{suffix}", self.target);
        if release.schema != SCHEMA
            || release.version != version
            || release.url != url
            || release.package_ref != self.package
            || release.channel_ref != self.channel
            || release.app_identifier != self.identifier
            || release.target != self.target
            || !(1..=MAX_PACKAGE).contains(&release.size)
            || release.sha256.len() != 64
            || !release.sha256.bytes().all(|b| b.is_ascii_hexdigit())
            || release.signature.is_empty()
            || release.signature.len() >= 4096
        {
            return Err(INVALID);
        }
        release.notes = notes(document);
        Ok(Offer::Signed(release))
    }

    pub fn signed(&self, bytes: &[u8]) -> Result<Release> {
        if bytes.len() as u64 > MAX_MANIFEST {
            return Err(INVALID);
        }
        let document = serde_json::from_slice(bytes).map_err(|_| INVALID)?;
        match self.classify(&document)? {
            Offer::Signed(release) => Ok(release),
            _ => Err(INVALID),
        }
    }

    // 与 Tauri v2 的 prehashed minisign 格式一致，长度与两种摘要并行验证。
    // 校验下载、重开缓存和安装使用同一逻辑，没有未校验的快路径。
    pub fn verify_stream(
        &self,
        release: &Release,
        mut source: impl Read,
        destination: impl Write,
        progress: impl FnMut(u64) -> Result<()>,
    ) -> Result<()> {
        self.verify_parts(release, destination, progress, |emit| {
            let mut buf = vec![0; 128 * 1024];
            loop {
                let n = source.read(&mut buf).map_err(|_| NETWORK)?;
                if n == 0 {
                    return Ok(());
                }
                emit(&buf[..n])?;
            }
        })
    }

    // 整包和增量共用同一个流式校验器。只有所有片段均按顺序提交且最终验签通过才可落为就绪包。
    pub(super) fn verify_parts(
        &self,
        release: &Release,
        mut destination: impl Write,
        mut progress: impl FnMut(u64) -> Result<()>,
        produce: impl FnOnce(&mut dyn FnMut(&[u8]) -> Result<()>) -> Result<()>,
    ) -> Result<()> {
        use ring::digest::{Context, SHA256};
        let public = String::from_utf8(decode(&self.updater_key)?).map_err(|_| INVALID)?;
        let key = minisign_verify::PublicKey::decode(&public).map_err(|_| INVALID)?;
        let signature = String::from_utf8(decode(&release.signature)?).map_err(|_| INVALID)?;
        let signature = minisign_verify::Signature::decode(&signature).map_err(|_| INVALID)?;
        let mut verifier = key.verify_stream(&signature).map_err(|_| INVALID)?;
        let mut hash = Context::new(&SHA256);
        let mut total = 0u64;
        produce(&mut |bytes| {
            total += bytes.len() as u64;
            if total > release.size {
                return Err(INVALID);
            }
            verifier.update(bytes);
            hash.update(bytes);
            destination.write_all(bytes).map_err(|_| DISK)?;
            progress(total)
        })?;
        if total != release.size {
            return Err(NETWORK);
        }
        if digest_hex(hash.finish()) != release.sha256 {
            return Err(INVALID);
        }
        verifier.finalize().map_err(|_| INVALID)
    }
}
