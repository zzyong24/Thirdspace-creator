//! 下载与持久化不占用 Tauri 主线程。清单最后才提交，中断时只留下临时文件。
use super::manifest::{Offer, Release, Result, Trust, DISK, INVALID, MAX_MANIFEST, NETWORK};
use reqwest::blocking::{Client, Response};
use std::{
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    time::{Duration, Instant, SystemTime},
};

const INTERVAL: Duration = Duration::from_secs(6 * 60 * 60);
const MANIFEST: &str = "ready.json";
const DISABLED: &str = "disabled";
const LAST_CHECK: &str = "checked";
const REMINDER: &str = "reminder.json";
pub(super) const CANCELLED: &str = "已停止自动下载。";
pub(super) const CONFIRMED: &str = "confirmed";
pub(super) const ROLLED_BACK: &str = "rolled-back";

#[derive(Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Reminder {
    pub version: String,
    pub until_ms: u64,
}

fn now_ms() -> Option<u64> {
    SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .ok()?
        .as_millis()
        .try_into()
        .ok()
}

pub(super) fn limited(path: &Path, max: u64) -> Result<Vec<u8>> {
    let meta = fs::symlink_metadata(path).map_err(|_| DISK)?;
    if !meta.is_file() || meta.len() > max {
        return Err(INVALID);
    }
    let mut bytes = Vec::new();
    File::open(path)
        .map_err(|_| DISK)?
        .take(max + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| DISK)?;
    if bytes.len() as u64 > max {
        return Err(INVALID);
    }
    Ok(bytes)
}
pub(super) fn save(path: &Path, bytes: &[u8]) -> Result<()> {
    let mut temp = tempfile::NamedTempFile::new_in(path.parent().ok_or(DISK)?).map_err(|_| DISK)?;
    temp.write_all(bytes).map_err(|_| DISK)?;
    temp.as_file().sync_all().map_err(|_| DISK)?;
    temp.persist(path).map_err(|_| DISK)?;
    Ok(())
}

#[derive(Clone)]
pub(super) struct Store(pub PathBuf);
pub(super) fn client() -> Result<Client> {
    client_builder().build().map_err(|_| NETWORK)
}
pub(super) fn client_builder() -> reqwest::blocking::ClientBuilder {
    Client::builder()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(10))
}
fn fetch(client: &Client, url: &str, timeout: Duration, size: Option<u64>) -> Result<Response> {
    let response = client
        .get(url)
        .timeout(timeout)
        .send()
        .map_err(|_| NETWORK)?;
    if response.status() != reqwest::StatusCode::OK {
        return Err(NETWORK);
    }
    if let Some(n) = response.content_length() {
        if size.map_or(n > MAX_MANIFEST, |s| s != n) {
            return Err(INVALID);
        }
    }
    Ok(response)
}

impl Store {
    pub fn open(root: &Path) -> Result<Self> {
        let dir = root.join("desktop-update-v1");
        fs::create_dir_all(&dir).map_err(|_| DISK)?;
        if !fs::symlink_metadata(&dir).map_err(|_| DISK)?.is_dir() {
            return Err(DISK);
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&dir, fs::Permissions::from_mode(0o700)).map_err(|_| DISK)?;
        }
        Ok(Self(dir))
    }
    pub fn enabled(&self) -> bool {
        !self.0.join(DISABLED).try_exists().unwrap_or(true)
    }
    pub fn set_enabled(&self, enabled: bool) -> Result<()> {
        if enabled {
            self.remove(DISABLED)?;
            self.remove(LAST_CHECK)
        } else {
            save(&self.0.join(DISABLED), b"off")
        }
    }
    pub fn remove(&self, name: &str) -> Result<()> {
        match fs::remove_file(self.0.join(name)) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            _ => Err(DISK),
        }
    }
    pub fn rejected(&self, version: &str) -> bool {
        limited(&self.0.join(ROLLED_BACK), 128).is_ok_and(|v| v == version.as_bytes())
    }
    pub fn check_after_ms(&self) -> Option<u64> {
        let last = fs::metadata(self.0.join(LAST_CHECK))
            .ok()?
            .modified()
            .ok()?;
        let remaining = INTERVAL.checked_sub(last.elapsed().ok()?)?;
        (!remaining.is_zero()).then(|| remaining.as_millis().max(1) as u64)
    }
    pub fn mark_check(&self) -> Result<()> {
        save(&self.0.join(LAST_CHECK), b"1")
    }

    // 提醒不改检查时间、自动更新开关或已校验安装包。重启可能更换本地端口，
    // 因此使用与更新开关相同的包私有目录，不依赖 WebView 的来源存储。
    pub fn remind_later(&self, version: &str) -> Result<Reminder> {
        let reminder = Reminder {
            version: version.to_owned(),
            until_ms: now_ms()
                .and_then(|now| now.checked_add(INTERVAL.as_millis() as u64))
                .ok_or(DISK)?,
        };
        save(
            &self.0.join(REMINDER),
            &serde_json::to_vec(&reminder).map_err(|_| DISK)?,
        )?;
        Ok(reminder)
    }

    pub fn reminder(&self) -> Option<Reminder> {
        let data = limited(&self.0.join(REMINDER), 256).ok()?;
        let reminder: Reminder = serde_json::from_slice(&data).ok()?;
        let remaining = reminder.until_ms.checked_sub(now_ms()?)?;
        if !(1..=INTERVAL.as_millis() as u64).contains(&remaining)
            || semver::Version::parse(&reminder.version).is_err()
        {
            return None;
        }
        Some(reminder)
    }

    pub fn package(&self, release: &Release) -> PathBuf {
        // sha256 已限定为 64 位十六进制，文件名完全不取自 URL。
        self.0.join(format!("{}.package", release.sha256))
    }
    pub fn read_offer(&self, trust: &Trust, client: &Client) -> Result<(Offer, Vec<u8>)> {
        let mut bytes = Vec::new();
        fetch(client, &trust.endpoint, Duration::from_secs(25), None)?
            .take(MAX_MANIFEST + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| NETWORK)?;
        if bytes.len() as u64 > MAX_MANIFEST {
            return Err(INVALID);
        }
        let doc = serde_json::from_slice(&bytes).map_err(|_| INVALID)?;
        Ok((trust.classify(&doc)?, bytes))
    }

    pub fn download(
        &self,
        trust: &Trust,
        client: &Client,
        manifest: &[u8],
        progress: impl FnMut(u64) -> Result<()>,
    ) -> Result<Release> {
        let exe = std::env::current_exe().ok();
        let dir = exe.as_deref().and_then(Path::parent);
        #[cfg(target_os = "macos")]
        let base = dir
            .and_then(Path::parent)
            .map(|p| p.join("Resources/sidecar.tar.gz"));
        #[cfg(not(target_os = "macos"))]
        let base = dir.map(|p| p.join("sidecar.tar.gz"));
        self.download_from(trust, client, manifest, base.as_deref(), progress)
    }

    pub(super) fn download_from(
        &self,
        trust: &Trust,
        client: &Client,
        manifest: &[u8],
        base: Option<&Path>,
        mut progress: impl FnMut(u64) -> Result<()>,
    ) -> Result<Release> {
        let release = trust.signed(manifest)?;
        let space = fs2::available_space(&self.0).map_err(|_| DISK)?;
        if space < release.size * 3 + 128 * 1024 * 1024 {
            return Err(DISK);
        }
        let deadline = Instant::now() + Duration::from_secs(30 * 60);
        let mut progress = |n| {
            if Instant::now() >= deadline {
                return Err(NETWORK);
            }
            progress(n)
        };
        let mut full = None;
        if let Some(path) = base {
            if let Some(plan) = super::delta::prepare(
                trust,
                &release,
                manifest,
                path,
                client,
                deadline,
                &mut progress,
            )? {
                let mut temp = self.incoming()?;
                let result = trust.verify_parts(&release, &mut temp, &mut progress, |emit| {
                    plan.stream(client, &release, deadline, &mut full, emit)
                });
                match result {
                    Ok(()) => return self.commit(temp, manifest, release),
                    // 索引、范围服务或基线失配只允许回退一次。取消、磁盘错误和断流不能触发整包重下。
                    Err(INVALID) => (),
                    Err(error) => return Err(error),
                }
            }
        }
        progress(0)?;
        let response = match full {
            Some(response) => response,
            None => fetch(
                client,
                &release.url,
                deadline
                    .checked_duration_since(Instant::now())
                    .ok_or(NETWORK)?,
                Some(release.size),
            )?,
        };
        self.stage(trust, manifest, response, progress)
    }

    fn incoming(&self) -> Result<tempfile::NamedTempFile> {
        tempfile::Builder::new()
            .prefix("incoming-")
            .tempfile_in(&self.0)
            .map_err(|_| DISK)
    }

    pub fn stage(
        &self,
        trust: &Trust,
        manifest: &[u8],
        source: impl Read,
        progress: impl FnMut(u64) -> Result<()>,
    ) -> Result<Release> {
        let release = trust.signed(manifest)?;
        let mut temp = self.incoming()?;
        trust.verify_stream(&release, source, &mut temp, progress)?;
        self.commit(temp, manifest, release)
    }

    fn commit(
        &self,
        temp: tempfile::NamedTempFile,
        manifest: &[u8],
        release: Release,
    ) -> Result<Release> {
        temp.as_file().sync_all().map_err(|_| DISK)?;
        temp.persist(self.package(&release)).map_err(|_| DISK)?;
        save(&self.0.join(MANIFEST), manifest)?;
        self.clean_packages(Some(&release));
        Ok(release)
    }

    pub fn ready(&self, trust: &Trust) -> Result<Option<Release>> {
        let manifest = self.0.join(MANIFEST);
        if !manifest.try_exists().map_err(|_| DISK)? {
            return Ok(None);
        }
        let bytes = limited(&manifest, MAX_MANIFEST)?;
        let doc = serde_json::from_slice(&bytes).map_err(|_| INVALID)?;
        if let Offer::Signed(release) = trust.classify(&doc)? {
            return Ok(Some(release));
        }
        Ok(None)
    }

    pub fn verified(&self, trust: &Trust) -> Result<Release> {
        let release = self.ready(trust)?.ok_or(INVALID)?;
        let file = self.open_package(&release)?;
        trust.verify_stream(&release, file, std::io::sink(), |_| Ok(()))?;
        Ok(release)
    }

    pub fn open_package(&self, release: &Release) -> Result<File> {
        let path = self.package(release);
        let meta = fs::symlink_metadata(&path).map_err(|_| DISK)?;
        if !meta.is_file() || meta.len() != release.size {
            return Err(INVALID);
        }
        let mut options = File::options();
        options.read(true);
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            options.share_mode(windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ);
        }
        options.open(path).map_err(|_| DISK)
    }
    pub fn clear_ready(&self) {
        if self.remove(MANIFEST).is_ok() {
            self.clean_packages(None);
        }
    }
    fn clean_packages(&self, keep: Option<&Release>) {
        let Ok(files) = fs::read_dir(&self.0) else {
            return;
        };
        let keep = keep.map(|release| self.package(release));
        for file in files.flatten() {
            let path = file.path();
            if Some(&path) == keep.as_ref() {
                continue;
            }
            let name = file.file_name();
            let Some(name) = name.to_str() else { continue };
            let owned = name.strip_suffix(".package").is_some_and(|hash| {
                hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit())
            });
            if owned || name.starts_with("incoming-") {
                let _ = fs::remove_file(path);
            }
        }
    }
}
