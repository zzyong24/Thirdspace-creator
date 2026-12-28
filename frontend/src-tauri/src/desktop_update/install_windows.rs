use super::*;
use crate::windows_host;
use std::os::windows::fs::OpenOptionsExt;
use std::os::windows::process::CommandExt;
use windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ;

const SETUP: &str = "setup.exe";

pub(super) fn preflight(exe: &Path, size: u64) -> Result<()> {
    let install = exe.parent().ok_or(INVALID)?;
    if !install.is_absolute()
        || install.parent().is_none()
        || !install.join("uninstall.exe").is_file()
        || !install.join("sidecar.tar.gz.sig").is_file()
        || !fs::symlink_metadata(install).map_err(|_| DISK)?.is_dir()
        || install
            .to_str()
            .is_none_or(|p| p.contains(['"', '\r', '\n']) || p.starts_with(r"\\"))
    {
        return Err("此目录不支持应用内更新，请使用下载页安装。");
    }
    if fs2::available_space(install).map_err(|_| DISK)? < size * 3 + 128 * 1024 * 1024 {
        return Err(DISK);
    }
    tempfile::NamedTempFile::new_in(install).map_err(|_| DISK)?;
    Ok(())
}

// Windows 仅备份 NSIS 管理的程序文件。安装目录可能包含用户自己的文件，
// 绝不重命名或删除整个目录，也不触碰工作区、许可和浏览器数据。
pub(super) struct Transaction {
    install: PathBuf,
    dir: PathBuf,
    files: Vec<PathBuf>,
    guard: File,
}

impl Transaction {
    pub(super) fn prepare(
        exe: &Path,
        mut package: File,
        dir: &Path,
        trust: &Trust,
        release: &super::super::manifest::Release,
    ) -> Result<Self> {
        let install = exe.parent().ok_or(INVALID)?;
        let setup = dir.join(SETUP);
        let mut out = File::options()
            .write(true)
            .create_new(true)
            .open(&setup)
            .map_err(|_| DISK)?;
        std::io::copy(&mut package, &mut out).map_err(|_| DISK)?;
        out.sync_all().map_err(|_| DISK)?;
        drop(out);
        let mut guard = File::options()
            .read(true)
            .share_mode(FILE_SHARE_READ)
            .open(&setup)
            .map_err(|_| DISK)?;
        trust.verify_stream(release, &mut guard, std::io::sink(), |_| Ok(()))?;
        let backup = dir.join("previous");
        fs::create_dir(&backup).map_err(|_| DISK)?;
        let mut files = Vec::new();
        let main = exe.file_name().ok_or(INVALID)?;
        for name in [
            main,
            windows_host::HOST.as_ref(),
            "sidecar.tar.gz".as_ref(),
            "sidecar.tar.gz.sig".as_ref(),
            "THIRD_PARTY_NOTICES.md".as_ref(),
            "uninstall.exe".as_ref(),
            "WebView2Loader.dll".as_ref(),
        ] {
            let file = install.join(name);
            if name == windows_host::HOST {
                if name == main {
                    return Err(INVALID);
                }
                if windows_host::backup_host(install, &backup).map_err(|_| DISK)? {
                    files.push(file);
                }
                continue;
            }
            if !file.try_exists().map_err(|_| DISK)? && name != main {
                continue;
            }
            if !fs::symlink_metadata(&file).map_err(|_| DISK)?.is_file() {
                return Err(INVALID);
            }
            fs::copy(&file, backup.join(name)).map_err(|_| DISK)?;
            files.push(file);
        }
        Ok(Self {
            install: install.to_owned(),
            dir: dir.to_owned(),
            files,
            guard,
        })
    }
    pub(super) fn activate(&mut self) -> Result<()> {
        // NSIS 的 /D= 必须是最后一个参数，且不能加引号。安装目录只取自主程序自身。
        let mut child = Command::new(self.dir.join(SETUP))
            .args(["/S", "/UPDATE"])
            .raw_arg(format!("/D={}", self.install.display()))
            .current_dir(&self.dir)
            .spawn()
            .map_err(|_| RESTART_FAILED)?;
        let start = Instant::now();
        loop {
            match child.try_wait().map_err(|_| RESTART_FAILED)? {
                Some(status) if status.success() => return Ok(()),
                Some(_) => return Err(RESTART_FAILED),
                None if start.elapsed() > Duration::from_secs(30 * 60) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(RESTART_FAILED);
                }
                None => thread::sleep(Duration::from_millis(250)),
            }
        }
    }
    pub(super) fn rollback(self) -> Result<()> {
        let backup = self.dir.join("previous");
        for file in self.files.iter().rev() {
            let name = file.file_name().ok_or(INVALID)?;
            let mut source = if name == windows_host::HOST {
                match windows_host::restore_source(&self.install, &backup).map_err(|_| DISK)? {
                    Some(saved) => saved,
                    None => continue,
                }
            } else {
                File::open(backup.join(name)).map_err(|_| DISK)?
            };
            let mut temp = tempfile::NamedTempFile::new_in(&self.install).map_err(|_| DISK)?;
            std::io::copy(&mut source, &mut temp).map_err(|_| DISK)?;
            temp.as_file().sync_all().map_err(|_| DISK)?;
            let mut attempt = 0;
            while let Err(failed) = temp.persist(file) {
                if attempt >= 40 {
                    return Err(DISK);
                }
                temp = failed.file;
                attempt += 1;
                thread::sleep(Duration::from_millis(250));
            }
        }
        self.finish();
        Ok(())
    }
    pub(super) fn finish(self) {
        drop(self.guard);
        let _ = fs::remove_file(self.dir.join(SETUP));
        let _ = fs::remove_dir_all(self.dir.join("previous"));
    }
}
