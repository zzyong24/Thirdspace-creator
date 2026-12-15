//! 安装只接受本机已经通过清单与 minisign 复核的文件。沿用 Tauri 生成的
//! .app.tar.gz 和 NSIS /UPDATE 契约，避免离线安装时再次访问可变化的 latest.json。
//! SEMANTIC_BOUNDARY_ALLOW: 固定平台安装路径、文件类型、签名、版本和空间边界。
use super::protocol::Release;
use std::{
    fs::File,
    path::{Path, PathBuf},
    process::Command,
};

const NO_SPACE: &str = "暂时无法确认安装空间，请检查磁盘或从原下载页安装。";
const INSTALL_FAILED: &str = "未能安装更新。请确认应用所在位置可写，或使用完整安装包。";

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
fn stage_bundle(file: File, stage: &Path) -> Result<PathBuf, String> {
    use std::{collections::HashSet, path::Component};
    let mut archive = tar::Archive::new(flate2::read::GzDecoder::new(file));
    let mut seen = HashSet::new();
    let mut root = None;
    let mut size = 0u64;
    let free = fs2::available_space(stage).map_err(|_| NO_SPACE)?;
    for entry in archive.entries().map_err(|_| BAD_APP)? {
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
fn check_bundle(app: &Path, version: &str) -> Result<(), String> {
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
    let binary = Command::new("/usr/libexec/PlistBuddy")
        .args(["-c", "Print :CFBundleExecutable"])
        .arg(&info)
        .output()
        .map_err(|_| BAD_APP)?;
    let executable = std::str::from_utf8(&binary.stdout)
        .map_err(|_| BAD_APP)?
        .trim();
    if !binary.status.success()
        || Path::new(executable).file_name() != Some(executable.as_ref())
        || !std::fs::symlink_metadata(app.join("Contents/MacOS").join(executable))
            .is_ok_and(|m| m.is_file() && m.len() > 0 && m.permissions().mode() & 0o111 != 0)
    {
        return Err(BAD_APP.into());
    }
    for (property, expected) in [
        (
            "Print :CFBundleIdentifier",
            env!("CREATOROS_BUILTIN_APP_IDENTIFIER"),
        ),
        ("Print :CFBundleShortVersionString", version),
    ] {
        let cmd = Command::new("/usr/libexec/PlistBuddy")
            .arg("-c")
            .arg(property)
            .arg(&info)
            .output()
            .map_err(|_| BAD_APP)?;
        if !cmd.status.success() || String::from_utf8_lossy(&cmd.stdout).trim() != expected {
            return Err(BAD_APP.into());
        }
    }
    let signed = Command::new("/usr/bin/codesign")
        .args(["--verify", "--deep", "--strict"])
        .arg(app)
        .output()
        .map_err(|_| BAD_APP)?;
    if !signed.status.success() {
        return Err(BAD_APP.into());
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn exchange_verified(
    current: &Path,
    staged: &Path,
    verify: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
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
            return Err("自动恢复失败，请保留安装目录并使用原下载页修复。".into());
        }
        return Err(err);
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
    ) -> Result<Self, String> {
        let file = release.open_verified(cached, public_key)?;
        let exe = std::env::current_exe().map_err(|_| INSTALL_FAILED)?;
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
        let candidate = stage_bundle(file, stage.path())?;
        check_bundle(&candidate, &release.version)?;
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
    ) -> Result<Self, String> {
        use std::{
            io::{Read, Write},
            os::windows::fs::OpenOptionsExt,
        };
        let file = release.open_verified(cached, public_key)?;
        check_space(updates, release.full.size)?;
        let mut tmp = tempfile::NamedTempFile::new_in(updates).map_err(|_| INSTALL_FAILED)?;
        let n = std::io::copy(&mut file.take(release.full.size), &mut tmp)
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
            .open_verified(&candidate, public_key)?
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
    pub fn prepare(_: &Release, _: &Path, _: &str, _: &Path) -> Result<Self, String> {
        Err(INSTALL_FAILED.into())
    }

    /// 替换 / 启动安装器后才交给宿主处理退出和重启；此处不自行 process::exit。
    #[cfg(target_os = "macos")]
    pub fn apply(mut self, _restart: bool) -> Result<(), String> {
        let result = exchange_verified(&self.current, &self.candidate, || {
            check_bundle(&self.current, &self.version)
        });
        if result.is_err() {
            // 双重文件系统失败时保留原应用。已成功恢复时可以回收临时新版。
            if check_bundle(&self.candidate, &self.version).is_err() {
                self.stage.disable_cleanup(true);
            }
        }
        result
    }

    #[cfg(windows)]
    pub fn apply(self, restart: bool) -> Result<(), String> {
        Command::new(&self.candidate)
            .args(nsis_args(restart))
            .spawn()
            .map_err(|_| INSTALL_FAILED)?;
        Ok(())
    }

    #[cfg(not(any(windows, target_os = "macos")))]
    pub fn apply(self, _: bool) -> Result<(), String> {
        Err(INSTALL_FAILED.into())
    }
}

#[cfg(test)]
mod tests;
