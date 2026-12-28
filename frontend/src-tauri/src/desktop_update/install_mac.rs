use super::*;
use flate2::read::GzDecoder;
use std::path::Component;

// current_dir 由系统解析，必须是当前应用缓存的全新子目录，不能借用上次的就绪标记。
pub(super) fn validate_session(dir: &Path, app_data: &Path) -> Result<()> {
    let root = app_data
        .canonicalize()
        .map_err(|_| DISK)?
        .join("desktop-update-v1");
    if dir.parent() != Some(root.as_path())
        || !fs::symlink_metadata(&root).map_err(|_| DISK)?.is_dir()
        || !fs::symlink_metadata(dir).map_err(|_| DISK)?.is_dir()
        || fs::read_dir(dir).map_err(|_| DISK)?.next().is_some()
    {
        return Err(INVALID);
    }
    Ok(())
}

#[test]
fn session_is_fresh_and_owned_by_this_app() {
    use std::os::unix::fs::symlink;
    let root = tempfile::tempdir().unwrap();
    let app = root.path().canonicalize().unwrap();
    let store = Store::open(&app).unwrap();
    let dir = agent_dir(&store, &format!("{:032x}", 4)).unwrap();
    fs::create_dir(&dir).unwrap();
    validate_session(&dir, &app).unwrap();
    assert!(agent_dir(&store, "../outside").is_err());
    let other = tempfile::tempdir().unwrap();
    assert!(validate_session(&dir, other.path()).is_err());
    fs::write(dir.join("interactive"), b"1.3.0").unwrap();
    assert!(validate_session(&dir, &app).is_err());
    fs::remove_file(dir.join("interactive")).unwrap();
    fs::remove_dir(&dir).unwrap();
    symlink(other.path(), &dir).unwrap();
    assert!(validate_session(&dir, &app).is_err());
    fs::remove_file(&dir).unwrap();
    fs::remove_dir(&store.0).unwrap();
    symlink(other.path(), &store.0).unwrap();
    fs::create_dir(&dir).unwrap();
    assert!(validate_session(&dir, &app).is_err());
}

fn bundle(exe: &Path) -> Result<&Path> {
    let macos = exe.parent().ok_or(INVALID)?;
    let contents = macos.parent().ok_or(INVALID)?;
    let app = contents.parent().ok_or(INVALID)?;
    if !macos.ends_with("MacOS")
        || !contents.ends_with("Contents")
        || app.extension().and_then(|v| v.to_str()) != Some("app")
        || !fs::symlink_metadata(app).map_err(|_| DISK)?.is_dir()
        || !contents.join("Info.plist").is_file()
    {
        return Err("请先将应用安装到可写的应用程序目录，再使用自动更新。");
    }
    Ok(app)
}

pub(super) fn preflight(exe: &Path, size: u64) -> Result<()> {
    let parent = bundle(exe)?.parent().ok_or(DISK)?;
    if fs2::available_space(parent).map_err(|_| DISK)? < 2 * size + 128 * 1024 * 1024 {
        return Err(DISK);
    }
    tempfile::Builder::new()
        .prefix(".creatoros-write-")
        .tempdir_in(parent)
        .map_err(|_| DISK)?;
    Ok(())
}

// 压缩包里只允许一个完整 .app。当前包只包含常规文件和目录。拒绝路径穿越、设备和链接。
fn unpack(file: File, destination: &Path) -> Result<PathBuf> {
    let mut archive = tar::Archive::new(GzDecoder::new(file));
    let mut total = 0u64;
    let mut top: Option<PathBuf> = None;
    for (i, entry) in archive.entries().map_err(|_| INVALID)?.enumerate() {
        let mut entry = entry.map_err(|_| INVALID)?;
        let kind = entry.header().entry_type();
        if i >= 100_000 || !(kind.is_dir() || kind.is_file()) {
            return Err(INVALID);
        }
        total = total.checked_add(entry.size()).ok_or(INVALID)?;
        if total > 12 * 1024 * 1024 * 1024 {
            return Err(INVALID);
        }
        let path = entry.path().map_err(|_| INVALID)?;
        if path
            .components()
            .any(|p| !matches!(p, Component::Normal(_) | Component::CurDir))
        {
            return Err(INVALID);
        }
        let name = path
            .components()
            .find_map(|p| match p {
                Component::Normal(n) => Some(n),
                _ => None,
            })
            .ok_or(INVALID)?;
        let app = destination.join(name);
        if app.extension().and_then(|v| v.to_str()) != Some("app")
            || top.as_ref().is_some_and(|t| t != &app)
        {
            return Err(INVALID);
        }
        top = Some(app);
        if !entry.unpack_in(destination).map_err(|_| DISK)? {
            return Err(INVALID);
        }
    }
    top.ok_or(INVALID)
}

pub(super) struct Transaction {
    live: PathBuf,
    candidate: PathBuf,
    backup: PathBuf,
    folder: PathBuf,
    swapped: bool,
}

impl Transaction {
    pub(super) fn prepare(exe: &Path, package: File, _: &Path) -> Result<Self> {
        let live = bundle(exe)?;
        let dir = tempfile::Builder::new()
            .prefix(".creatoros-upgrade-")
            .tempdir_in(live.parent().ok_or(DISK)?)
            .map_err(|_| DISK)?;
        let candidate = unpack(package, dir.path())?;
        let binary = candidate
            .join("Contents/MacOS")
            .join(exe.file_name().ok_or(INVALID)?);
        if !binary.is_file() || !candidate.join("Contents/Info.plist").is_file() {
            return Err(INVALID);
        }
        let ok = Command::new("/usr/bin/codesign")
            .args(["--verify", "--deep", "--strict"])
            .arg(&candidate)
            .status()
            .map_err(|_| INVALID)?;
        if !ok.success() {
            return Err(INVALID);
        }
        let backup = dir.path().join("previous");
        Ok(Self {
            live: live.into(),
            candidate,
            backup,
            folder: dir.keep(),
            swapped: false,
        })
    }
    pub(super) fn activate(&mut self) -> Result<()> {
        fs::rename(&self.live, &self.backup).map_err(|_| DISK)?;
        self.swapped = true;
        fs::rename(&self.candidate, &self.live).map_err(|_| DISK)
    }
    pub(super) fn rollback(self) -> Result<()> {
        if self.swapped {
            if self.live.try_exists().map_err(|_| DISK)? {
                fs::rename(&self.live, self.folder.join("rejected")).map_err(|_| DISK)?;
            }
            fs::rename(&self.backup, &self.live).map_err(|_| DISK)?;
        }
        self.finish();
        Ok(())
    }
    pub(super) fn finish(self) {
        // 只有安装已确认或已成功回退时才清理。恢复本身失败时旧程序仍在 previous。
        let _ = fs::remove_dir_all(self.folder);
    }
}
