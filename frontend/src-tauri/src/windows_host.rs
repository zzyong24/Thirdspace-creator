//! Windows 只从同一发行版本的 CLI 还原安装目录下的 Node 宿主。

use ring::digest::{Context, SHA256};
use std::fs::File;
use std::io::{self, Read, Seek};
use std::path::{Component, Path, PathBuf};

pub(crate) const HOST: &str = "creatoros-server.exe";

pub(crate) struct VerifiedHost {
    path: PathBuf,
    // 一直持有至 spawn 完成，避免校验后被换成另一个程序或目录。
    _host: File,
    _cli: File,
    _directories: Vec<File>,
}

impl VerifiedHost {
    pub(crate) fn path(&self) -> &Path {
        &self.path
    }
}

fn invalid_path() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "Windows 运行程序路径不可信")
}

#[cfg(windows)]
fn open_checked(path: &Path, directory: bool) -> io::Result<File> {
    open_windows(path, directory, false)
}

#[cfg(windows)]
fn open_windows(path: &Path, directory: bool, delete: bool) -> io::Result<File> {
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
    use windows_sys::Win32::Storage::FileSystem::{
        GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION, DELETE, FILE_ATTRIBUTE_DIRECTORY,
        FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
        FILE_GENERIC_READ, FILE_READ_ATTRIBUTES, FILE_SHARE_READ, FILE_SHARE_WRITE, FILE_TRAVERSE,
    };

    let mut options = File::options();
    options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS);
    if directory {
        options
            .access_mode(FILE_READ_ATTRIBUTES | FILE_TRAVERSE)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE);
    } else {
        options
            .access_mode(FILE_GENERIC_READ | if delete { DELETE } else { 0 })
            .share_mode(FILE_SHARE_READ);
    }
    let file = options.open(path)?;
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: file 在调用期持有有效句柄，info 为可写结构体。
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
        return Err(io::Error::last_os_error());
    }
    if info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0
        || (info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY != 0) != directory
        || (!directory && info.nNumberOfLinks != 1)
    {
        return Err(invalid_path());
    }
    Ok(file)
}

// 在非 Windows 构建上仅供宿主行为测试。系统临时目录的祖先可能经过 /var。
#[cfg(unix)]
fn open_checked(path: &Path, directory: bool) -> io::Result<File> {
    use std::os::unix::fs::MetadataExt;
    let meta = std::fs::symlink_metadata(path)?;
    if directory && !meta.is_dir() || !directory && (!meta.is_file() || meta.nlink() != 1) {
        return Err(invalid_path());
    }
    let file = File::open(path)?;
    let opened = file.metadata()?;
    if (opened.dev(), opened.ino()) != (meta.dev(), meta.ino()) {
        return Err(invalid_path());
    }
    Ok(file)
}

fn pin_directory(path: &Path, pins: &mut Vec<File>) -> io::Result<()> {
    if !path.is_absolute() || path.components().any(|c| c == Component::ParentDir) {
        return Err(invalid_path());
    }
    #[cfg(windows)]
    {
        use std::path::Prefix;
        let Some(Component::Prefix(prefix)) = path.components().next() else {
            return Err(invalid_path());
        };
        if !matches!(
            prefix.kind(),
            Prefix::Disk(_) | Prefix::VerbatimDisk(_) | Prefix::UNC(..) | Prefix::VerbatimUNC(..)
        ) {
            return Err(invalid_path());
        }
        // 自上而下打开，拒绝中间目录联接。保留原始路径，包括 current_exe 的长路径前缀。
        let parents: Vec<_> = path
            .ancestors()
            .skip(1)
            .filter(|p| p.file_name().is_some())
            .collect();
        for parent in parents.into_iter().rev() {
            pins.push(open_checked(parent, true)?);
        }
    }
    pins.push(open_checked(path, true)?);
    Ok(())
}

fn matches(file: &mut File, expected: &str) -> io::Result<bool> {
    if expected.len() != 64 || file.metadata()?.len() == 0 {
        return Ok(false);
    }
    file.rewind()?;
    let mut context = Context::new(&SHA256);
    let mut buffer = vec![0; 128 * 1024];
    loop {
        let n = match file.read(&mut buffer) {
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            n => n?,
        };
        if n == 0 {
            break;
        }
        context.update(&buffer[..n]);
    }
    let hash: String = context
        .finish()
        .as_ref()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    Ok(hash == expected)
}

fn existing_host(dir: &Path, pins: &mut Vec<File>, _delete: bool) -> io::Result<Option<File>> {
    pin_directory(dir, pins)?;
    #[cfg(windows)]
    let opened = open_windows(&dir.join(HOST), false, _delete);
    #[cfg(unix)]
    let opened = open_checked(&dir.join(HOST), false);
    match opened {
        Ok(file) => Ok(Some(file)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

// 备份只保留字节，避免只读属性阻止回滚工作目录清理。
pub(crate) fn backup_host(install: &Path, backup: &Path) -> io::Result<bool> {
    let mut pins = Vec::new();
    let Some(mut host) = existing_host(install, &mut pins, false)? else {
        return Ok(false);
    };
    pin_directory(backup, &mut pins)?;
    let mut saved = File::options()
        .create_new(true)
        .write(true)
        .open(backup.join(HOST))?;
    io::copy(&mut host, &mut saved)?;
    saved.sync_all()?;
    Ok(true)
}

// 仅内容完全未变的只读宿主可以免于覆盖。其他只读文件仍由原回滚流程严格处理。
pub(crate) fn restore_source(install: &Path, backup: &Path) -> io::Result<Option<File>> {
    let mut pins = Vec::new();
    let mut saved = existing_host(backup, &mut pins, false)?.ok_or_else(invalid_path)?;
    let Some(mut current) = existing_host(install, &mut pins, false)? else {
        return Ok(Some(saved));
    };
    let metadata = current.metadata()?;
    if !metadata.permissions().readonly() {
        return Ok(Some(saved));
    }
    let mut remaining = metadata.len();
    if remaining == 0 || saved.metadata()?.len() != remaining {
        return Err(invalid_path());
    }
    let (mut a, mut b) = (vec![0; 65536], vec![0; 65536]);
    while remaining > 0 {
        let n = remaining.min(a.len() as u64) as usize;
        saved.read_exact(&mut a[..n])?;
        current.read_exact(&mut b[..n])?;
        if a[..n] != b[..n] {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "只读宿主与回滚备份不符",
            ));
        }
        remaining -= n as u64;
    }
    Ok(None)
}

#[cfg(windows)]
fn delete_verified(file: File, _path: &Path) -> io::Result<()> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        FileDispositionInfoEx, SetFileInformationByHandle, FILE_DISPOSITION_FLAG_DELETE,
        FILE_DISPOSITION_FLAG_IGNORE_READONLY_ATTRIBUTE, FILE_DISPOSITION_INFO_EX,
    };
    let disposition = FILE_DISPOSITION_INFO_EX {
        Flags: FILE_DISPOSITION_FLAG_DELETE | FILE_DISPOSITION_FLAG_IGNORE_READONLY_ATTRIBUTE,
    };
    // SAFETY: 只对同一个已校验句柄操作，不按路径更改属性；不支持该标志时保留原文件。
    let ok = unsafe {
        SetFileInformationByHandle(
            file.as_raw_handle(),
            FileDispositionInfoEx,
            (&disposition as *const FILE_DISPOSITION_INFO_EX).cast(),
            std::mem::size_of_val(&disposition) as u32,
        )
    };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(unix)]
fn delete_verified(_file: File, path: &Path) -> io::Result<()> {
    std::fs::remove_file(path)
}

pub(crate) fn remove_readonly_host(install: &Path, expected: &str) -> Result<(), String> {
    let remove = || -> io::Result<()> {
        let mut pins = Vec::new();
        let Some(mut host) = existing_host(install, &mut pins, true)? else {
            return Ok(());
        };
        if !host.metadata()?.permissions().readonly() {
            return Ok(());
        }
        if !matches(&mut host, expected)? {
            return Err(invalid_path());
        }
        delete_verified(host, &install.join(HOST))
    };
    remove().map_err(|e| format!("保留未能安全删除的只读宿主：{e}"))
}

fn open_verified(path: &Path, expected: &str) -> io::Result<File> {
    let mut file = open_checked(path, false)?;
    if !matches(&mut file, expected)? {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "程序校验失败"));
    }
    Ok(file)
}

fn open_cli(sidecar: &Path, expected: &str, pins: &mut Vec<File>) -> io::Result<File> {
    pin_directory(sidecar, pins)?;
    let cli = sidecar.join("cli");
    pins.push(open_checked(&cli, true)?);
    open_verified(&cli.join("node.exe"), expected)
}

pub(crate) fn verify_cli(sidecar: &Path, expected: &str) -> Result<(), String> {
    open_cli(sidecar, expected, &mut Vec::new())
        .map(drop)
        .map_err(|e| format!("CLI 运行程序不可用：{e}"))
}

fn publish(dir: &Path, path: &Path, source: &mut File, expected: &str) -> io::Result<()> {
    let mut temp = tempfile::NamedTempFile::new_in(dir)?;
    source.rewind()?;
    io::copy(source, temp.as_file_mut())?;
    temp.as_file().sync_all()?;
    if !matches(temp.as_file_mut(), expected)? {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "临时程序校验失败",
        ));
    }
    // 同目录原子替换。先关闭可写句柄，才可按 Windows 只共享读取的方式重新锁定目标。
    drop(temp.persist(path).map_err(|e| e.error)?);
    Ok(())
}

// 仅确实无法写入时返回 None。无效链接、校验失败和磁盘错误不能改走备用路径。
fn prepare_at(
    dir: &Path,
    source: &mut File,
    expected: &str,
) -> io::Result<Option<(PathBuf, File)>> {
    let path = dir.join(HOST);
    match open_checked(&path, false) {
        Ok(mut file) => {
            let metadata = file.metadata()?;
            if metadata.len() == source.metadata()?.len() && matches(&mut file, expected)? {
                return Ok(Some((path, file)));
            }
            if metadata.permissions().readonly() {
                return Ok(None);
            }
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => (),
        Err(e) => return Err(e),
    }
    match publish(dir, &path, source, expected) {
        Ok(()) => (),
        Err(e) if e.kind() == io::ErrorKind::PermissionDenied => return Ok(None),
        #[cfg(windows)]
        Err(e)
            if e.raw_os_error()
                == Some(windows_sys::Win32::Foundation::ERROR_WRITE_PROTECT as i32) =>
        {
            return Ok(None)
        }
        Err(e) => return Err(e),
    }
    let file = open_verified(&path, expected)?;
    Ok(Some((path, file)))
}

pub(crate) fn prepare(
    install: &Path,
    sidecar: &Path,
    expected: &str,
    allow_fallback: bool,
) -> Result<VerifiedHost, String> {
    let mut pins = Vec::new();
    pin_directory(install, &mut pins).map_err(|e| format!("安装目录不可用：{e}"))?;
    let mut cli =
        open_cli(sidecar, expected, &mut pins).map_err(|e| format!("CLI 运行程序不可用：{e}"))?;
    let mut host =
        prepare_at(install, &mut cli, expected).map_err(|e| format!("启动程序准备失败：{e}"))?;
    if host.is_none() && allow_fallback {
        host = prepare_at(&sidecar.join("cli"), &mut cli, expected)
            .map_err(|e| format!("备用启动程序准备失败：{e}"))?;
    }
    let (path, host) = host.ok_or("无法写入启动程序")?;
    Ok(VerifiedHost {
        path,
        _host: host,
        _cli: cli,
        _directories: pins,
    })
}

#[cfg(test)]
#[path = "windows_host_tests.rs"]
mod tests;
