//! 安装只接受本机已经通过清单与 minisign 复核的文件。沿用 Tauri 生成的
//! .app.tar.gz 和 NSIS /UPDATE 契约，避免离线安装时再次访问可变化的 latest.json。
//! SEMANTIC_BOUNDARY_ALLOW: 固定平台安装路径、文件类型、签名、版本和空间边界。
use super::protocol::Release;
use std::{
    fs::File,
    path::{Path, PathBuf},
    process::Command,
    sync::atomic::{AtomicBool, Ordering},
};

const NO_SPACE: &str = "暂时无法确认安装空间，请检查磁盘或从原下载页安装。";
const INSTALL_FAILED: &str = "未能安装更新。请确认应用所在位置可写，或使用完整安装包。";

#[derive(Debug)]
pub(super) enum ApplyError {
    OriginalIntact(String),
    #[cfg(target_os = "macos")]
    Repair(String),
}

impl From<&str> for ApplyError {
    fn from(message: &str) -> Self {
        Self::OriginalIntact(message.to_owned())
    }
}

// 解压或复制单个几百 MB 的文件也要能及时取消。Interrupted 会被 io::copy 自动重试。
struct Cancellable<'a>(File, &'a AtomicBool);
impl std::io::Read for Cancellable<'_> {
    fn read(&mut self, out: &mut [u8]) -> std::io::Result<usize> {
        if self.1.load(Ordering::Acquire) {
            return Err(std::io::Error::other(super::CANCELLED));
        }
        self.0.read(out)
    }
}

#[cfg(any(windows, test))]
fn nsis_args(restart: bool) -> Vec<&'static str> {
    if restart {
        vec!["/P", "/R", "/UPDATE", "/ARGS"]
    } else {
        vec!["/P", "/UPDATE"]
    }
}

fn check_space(dir: &Path, need: u64) -> Result<(), String> {
    let space = fs2::available_space(dir).map_err(|_| NO_SPACE)?;
    if space < need {
        return Err(format!(
            "安装更新还需释放至少 {} MB 空间。",
            (need - space).div_ceil(1_000_000)
        ));
    }
    Ok(())
}

#[cfg(target_os = "macos")]
const BAD_APP: &str = "新版应用的身份、版本或签名不匹配，已停止安装。";
#[cfg(target_os = "macos")]
const VERIFY_TIMEOUT: &str = "系统签名检查超时，已保留下载的更新。请稍后重试，或使用完整安装包。";

/// 只有更新包本身的内容、签名或身份不符才作废候选。空间、权限、超时等本机环境问题保留已下载的
/// 更新，否则用户会反复“检查→秒下载→再失败”。
pub(super) fn rejects_package(message: &str) -> bool {
    #[cfg(target_os = "macos")]
    let bad_app = message == BAD_APP;
    #[cfg(not(target_os = "macos"))]
    let bad_app = false;
    bad_app || message == super::protocol::BAD_FILE
}

#[cfg(target_os = "macos")]
fn stage_bundle(file: File, stage: &Path, cancel: &AtomicBool) -> Result<PathBuf, String> {
    use std::{collections::HashSet, path::Component};
    if cancel.load(Ordering::Acquire) {
        return Err(super::CANCELLED.into());
    }
    let mut archive = tar::Archive::new(flate2::read::GzDecoder::new(Cancellable(file, cancel)));
    let mut seen = HashSet::new();
    let mut root = None;
    let mut size = 0u64;
    let free = fs2::available_space(stage).map_err(|_| NO_SPACE)?;
    for entry in archive.entries().map_err(|_| BAD_APP)? {
        if cancel.load(Ordering::Acquire) {
            return Err(super::CANCELLED.into());
        }
        let mut entry = entry.map_err(|_| BAD_APP)?;
        let path = entry.path().map_err(|_| BAD_APP)?.into_owned();
        let mut components = path.components().filter(|c| *c != Component::CurDir);
        let kind = entry.header().entry_type();
        let Some(Component::Normal(first)) = components.next() else {
            return Err(BAD_APP.into());
        };
        let bundle = Path::new(first);
        if bundle.extension() != Some("app".as_ref())
            || root.get_or_insert_with(|| stage.join(bundle)) != &stage.join(bundle)
            || !components.all(|c| matches!(c, Component::Normal(_)))
            || !seen.insert(path.clone())
            || !(kind.is_file() || kind.is_dir() || kind.is_symlink())
        {
            return Err(BAD_APP.into());
        }
        if kind.is_symlink() {
            let link = entry.link_name().map_err(|_| BAD_APP)?.ok_or(BAD_APP)?;
            let mut depth = path
                .components()
                .filter(|c| matches!(c, Component::Normal(_)))
                .count()
                .saturating_sub(2);
            for c in link.components() {
                match c {
                    Component::Normal(_) => depth += 1,
                    Component::CurDir => (),
                    Component::ParentDir if depth > 0 => depth -= 1,
                    _ => return Err(BAD_APP.into()),
                }
            }
        }
        size = size.checked_add(entry.size()).ok_or(BAD_APP)?;
        if size > free {
            return Err(NO_SPACE.into());
        }
        if !entry.unpack_in(stage).map_err(|_| INSTALL_FAILED)? {
            return Err(BAD_APP.into());
        }
    }
    root.filter(|app| app.join("Contents/Info.plist").is_file())
        .ok_or_else(|| BAD_APP.to_string())
}

#[cfg(target_os = "macos")]
fn check_bundle(app: &Path, version: &str, cancel: &AtomicBool) -> Result<(), String> {
    use std::{
        process::Stdio,
        time::{Duration, Instant},
    };
    if cancel.load(Ordering::Acquire) {
        return Err(super::CANCELLED.into());
    }
    use std::os::unix::fs::PermissionsExt;
    if !std::fs::symlink_metadata(app).is_ok_and(|meta| meta.is_dir()) {
        return Err(BAD_APP.into());
    }
    let info = app.join("Contents/Info.plist");
    for file in [
        &info,
        &app.join("Contents/Resources/sidecar.tar.gz"),
        &app.join("Contents/Resources/sidecar.tar.gz.sig"),
    ] {
        if !std::fs::symlink_metadata(file).is_ok_and(|m| m.is_file() && m.len() > 0) {
            return Err(BAD_APP.into());
        }
    }
    if std::fs::metadata(&info).map_err(|_| BAD_APP)?.len() > 1024 * 1024 {
        return Err(BAD_APP.into());
    }
    let plist = plist::Value::from_file(&info).map_err(|_| BAD_APP)?;
    let fields = plist.as_dictionary().ok_or(BAD_APP)?;
    let field = |name: &str| fields.get(name).and_then(plist::Value::as_string);
    let executable = field("CFBundleExecutable").ok_or(BAD_APP)?;
    if field("CFBundleIdentifier") != Some(env!("CREATOROS_BUILTIN_APP_IDENTIFIER"))
        || field("CFBundleShortVersionString") != Some(version)
        || Path::new(executable).file_name() != Some(executable.as_ref())
        || !std::fs::symlink_metadata(app.join("Contents/MacOS").join(executable))
            .is_ok_and(|m| m.is_file() && m.len() > 0 && m.permissions().mode() & 0o111 != 0)
    {
        return Err(BAD_APP.into());
    }
    let mut check = Command::new("/usr/bin/codesign")
        .args(["--verify", "--deep", "--strict"])
        .arg(app)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| INSTALL_FAILED)?;
    let start = Instant::now();
    loop {
        let abort = cancel.load(Ordering::Acquire);
        if !abort && start.elapsed() < Duration::from_secs(120) {
            match check.try_wait() {
                Ok(Some(status)) if status.success() => return Ok(()),
                Ok(Some(_)) => return Err(BAD_APP.into()),
                Ok(None) => {
                    std::thread::sleep(Duration::from_millis(50));
                    continue;
                }
                Err(_) => {}
            }
        }
        let _ = check.kill();
        let _ = check.wait();
        return Err(if abort { super::CANCELLED } else { VERIFY_TIMEOUT }.into());
    }
}

#[cfg(target_os = "macos")]
fn exchange_verified(
    current: &Path,
    staged: &Path,
    verify: impl FnOnce() -> Result<(), String>,
) -> Result<(), ApplyError> {
    use std::{ffi::CString, os::unix::ffi::OsStrExt};
    let a = CString::new(current.as_os_str().as_bytes()).map_err(|_| BAD_APP)?;
    let b = CString::new(staged.as_os_str().as_bytes()).map_err(|_| BAD_APP)?;
    // 两个应用目录在同一卷，原子交换失败时原目录不变。不能用先删除再移动代替。
    let swap = || {
        // SAFETY: 参数为本函数持有的 NUL 结尾的 macOS 文件系统路径。
        unsafe { libc::renamex_np(a.as_ptr(), b.as_ptr(), libc::RENAME_SWAP) == 0 }
    };
    if !swap() {
        return Err(INSTALL_FAILED.into());
    }
    if let Err(err) = verify() {
        if !swap() {
            // 原应用此时只剩暂存目录里这一份（以点开头，Finder 默认隐藏），必须告诉用户在哪里。
            return Err(ApplyError::Repair(format!(
                "自动恢复失败。原应用已保留在隐藏文件夹 {}，请勿打开当前安装目录中的应用，请从原下载页修复。",
                staged.display()
            )));
        }
        return Err(ApplyError::OriginalIntact(err));
    }
    Ok(())
}

pub(super) struct Prepared {
    #[cfg(target_os = "macos")]
    stage: tempfile::TempDir,
    #[cfg(target_os = "macos")]
    current: PathBuf,
    #[cfg(target_os = "macos")]
    version: String,
    #[cfg(windows)]
    _exclusive: File,
    candidate: PathBuf,
}

impl Prepared {
    #[cfg(target_os = "macos")]
    pub fn prepare(
        release: &Release,
        cached: &Path,
        public_key: &str,
        _updates: &Path,
        cancel: &AtomicBool,
    ) -> Result<Self, String> {
        let exe = std::env::current_exe().map_err(|_| INSTALL_FAILED)?;
        Self::prepare_for_app(release, cached, public_key, cancel, exe)
    }

    #[cfg(target_os = "macos")]
    pub(super) fn prepare_for_app(
        release: &Release,
        cached: &Path,
        public_key: &str,
        cancel: &AtomicBool,
        exe: PathBuf,
    ) -> Result<Self, String> {
        let file = release.open_interruptible(cached, public_key, cancel)?;
        let current = exe
            .ancestors()
            .nth(3)
            .filter(|app| {
                app.extension() == Some("app".as_ref())
                    && exe.starts_with(app.join("Contents/MacOS"))
            })
            .ok_or(INSTALL_FAILED)?
            .to_owned();
        let parent = current.parent().ok_or(INSTALL_FAILED)?;
        check_space(parent, release.full.size)?;
        let stage = tempfile::Builder::new()
            .prefix(".creatoros-update-")
            .tempdir_in(parent)
            .map_err(|_| INSTALL_FAILED)?;
        let candidate = stage_bundle(file, stage.path(), cancel)?;
        check_bundle(&candidate, &release.version, cancel)?;
        Ok(Self {
            current,
            stage,
            candidate,
            version: release.version.clone(),
        })
    }

    #[cfg(windows)]
    pub fn prepare(
        release: &Release,
        cached: &Path,
        public_key: &str,
        updates: &Path,
        cancel: &AtomicBool,
    ) -> Result<Self, String> {
        use std::{
            io::{Read, Write},
            os::windows::fs::OpenOptionsExt,
        };
        let file = release.open_interruptible(cached, public_key, cancel)?;
        check_space(updates, release.full.size)?;
        let mut tmp = tempfile::NamedTempFile::new_in(updates).map_err(|_| INSTALL_FAILED)?;
        let n = std::io::copy(
            &mut Cancellable(file, cancel).take(release.full.size),
            &mut tmp,
        )
        .map_err(|_| INSTALL_FAILED)?;
        if n != release.full.size {
            return Err(INSTALL_FAILED.into());
        }
        tmp.flush().map_err(|_| INSTALL_FAILED)?;
        let candidate = updates.join("verified-update.exe");
        drop(tmp.persist(&candidate).map_err(|_| INSTALL_FAILED)?);
        // 保持不可写、不可替换的只读句柄直至启动安装器；再校验实际要执行的文件。
        let lock = File::options()
            .read(true)
            .share_mode(1)
            .open(&candidate)
            .map_err(|_| INSTALL_FAILED)?;
        let mut header = [0u8; 2];
        release
            .open_interruptible(&candidate, public_key, cancel)?
            .read_exact(&mut header)
            .map_err(|_| INSTALL_FAILED)?;
        if header != *b"MZ" {
            return Err(INSTALL_FAILED.into());
        }
        Ok(Self {
            candidate,
            _exclusive: lock,
        })
    }

    #[cfg(not(any(windows, target_os = "macos")))]
    pub fn prepare(
        _: &Release,
        _: &Path,
        _: &str,
        _: &Path,
        _: &AtomicBool,
    ) -> Result<Self, String> {
        Err(INSTALL_FAILED.into())
    }

    /// 替换 / 启动安装器后才交给宿主处理退出和重启；此处不自行 process::exit。
    #[cfg(target_os = "macos")]
    pub fn apply(mut self, _restart: bool) -> Result<(), ApplyError> {
        let result = exchange_verified(&self.current, &self.candidate, || {
            check_bundle(&self.current, &self.version, &AtomicBool::new(false))
        });
        if matches!(&result, Err(ApplyError::Repair(_))) {
            // 回滚也失败时临时目录是原应用的唯一副本，不允许 TempDir 的 drop 清理它。
            self.stage.disable_cleanup(true);
        }
        result
    }

    #[cfg(windows)]
    pub fn apply(self, restart: bool) -> Result<(), ApplyError> {
        Command::new(&self.candidate)
            .args(nsis_args(restart))
            .spawn()
            .map_err(|_| INSTALL_FAILED)?;
        Ok(())
    }

    #[cfg(not(any(windows, target_os = "macos")))]
    pub fn apply(self, _: bool) -> Result<(), ApplyError> {
        Err(INSTALL_FAILED.into())
    }
}

#[cfg(test)]
mod tests;
