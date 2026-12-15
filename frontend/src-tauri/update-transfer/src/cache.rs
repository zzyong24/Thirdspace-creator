//! 内容寻址的本地缓存。旧下载和断点文件只读，绝不对现存路径直接追加或截断。
use crate::{check_pause, network, Blob, Error, Meter, Resume, Transport, BUFFER};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs::{self, File},
    io::{ErrorKind, Read, Write},
    path::{Path, PathBuf},
    sync::atomic::AtomicBool,
};
use tempfile::NamedTempFile;
use url::Url;

pub(super) struct Cache(PathBuf);

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Checkpoint {
    url: String,
    size: u64,
    etag: String,
}

pub(super) struct Object<'a> {
    pub blob: &'a Blob,
    url: Url,
    prefix: Option<(u64, String)>,
}

impl Object<'_> {
    pub fn remaining(&self) -> u64 {
        self.blob.size - self.prefix.as_ref().map_or(0, |x| x.0)
    }
}

// 不跟随缓存中的符号链接、Windows 目录联接或设备节点。
fn inspect(path: &Path, dir: bool) -> Result<Option<u64>, Error> {
    let meta = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.into()),
    };
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const REPARSE_POINT: u32 = 0x400;
        if meta.file_attributes() & REPARSE_POINT != 0 {
            return Err(Error::Storage);
        }
    }
    if (dir && !meta.is_dir()) || (!dir && !meta.is_file()) {
        return Err(Error::Storage);
    }
    Ok(Some(meta.len()))
}

impl Cache {
    pub fn new(root: &Path) -> Result<Self, Error> {
        inspect(root, true)?;
        let dir = root.join("transfer-v1");
        inspect(&dir, true)?;
        Ok(Self(dir))
    }

    pub fn lock(&self) -> Result<File, Error> {
        fs::create_dir_all(&self.0)?;
        inspect(&self.0, true)?;
        let path = self.0.join(".writer.lock");
        inspect(&path, false)?;
        let guard = File::options()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(path)?;
        fs2::FileExt::try_lock_exclusive(&guard).map_err(|e| {
            if e.raw_os_error() == fs2::lock_contended_error().raw_os_error() {
                Error::Busy
            } else {
                Error::Storage
            }
        })?;
        Ok(guard)
    }

    pub fn prune(&self, keep: &HashSet<&str>) -> Result<u64, Error> {
        if inspect(&self.0, true)?.is_none() {
            return Ok(0);
        }
        let _lock = self.lock()?;
        let mut removed = 0_u64;
        for entry in fs::read_dir(&self.0)? {
            let entry = entry?;
            if !entry.file_type()?.is_file() {
                continue;
            }
            let filename = entry.file_name();
            let Some(name) = filename.to_str() else {
                continue;
            };
            let digest = name
                .strip_suffix(".part")
                .or_else(|| name.strip_suffix(".resume"))
                .unwrap_or(name);
            let abandoned_temp = name
                .strip_prefix(".transfer-")
                .and_then(|s| s.strip_suffix(".tmp"))
                .is_some_and(|id| id.len() == 16 && id.bytes().all(|b| b.is_ascii_alphanumeric()));
            if !abandoned_temp && (!crate::is_digest(digest) || keep.contains(digest)) {
                continue;
            }
            let path = entry.path();
            let Some(size) = inspect(&path, false)? else {
                continue;
            };
            fs::remove_file(path)?;
            removed = removed.saturating_add(size);
        }
        Ok(removed)
    }

    pub fn reserve(&self, bytes: u64) -> Result<(), Error> {
        let available = fs2::available_space(&self.0)?;
        if bytes > available {
            return Err(Error::Space {
                missing: bytes - available,
            });
        }
        Ok(())
    }

    pub fn temp(&self) -> Result<NamedTempFile, Error> {
        Ok(tempfile::Builder::new()
            .prefix(".transfer-")
            .rand_bytes(16)
            .suffix(".tmp")
            .tempfile_in(&self.0)?)
    }

    pub fn path(&self, obj: &Blob) -> PathBuf {
        self.0.join(&obj.sha256)
    }

    pub fn open(&self, obj: &Blob) -> Result<File, Error> {
        let path = self.path(obj);
        if inspect(&path, false)? != Some(obj.size) {
            return Err(Error::Integrity);
        }
        Ok(File::open(path)?)
    }

    pub fn verified(&self, obj: &Blob, paused: &AtomicBool) -> Result<Option<PathBuf>, Error> {
        let path = self.path(obj);
        if inspect(&path, false)? != Some(obj.size) {
            return Ok(None);
        }
        let mut source = File::open(&path)?;
        let mut hash = Sha256::new();
        let mut buf = vec![0; BUFFER];
        let mut bytes = 0;
        while bytes <= obj.size {
            check_pause(paused)?;
            let n = source.read(&mut buf)?;
            if n == 0 {
                break;
            }
            hash.update(&buf[..n]);
            bytes += n as u64;
        }
        Ok((bytes == obj.size && format!("{:x}", hash.finalize()) == obj.sha256).then_some(path))
    }

    pub fn object<'a>(&self, base: &Url, blob: &'a Blob) -> Result<Object<'a>, Error> {
        let url = base
            .join(&format!("objects/{}", blob.sha256))
            .map_err(|_| Error::Invalid)?;
        let target = self.path(blob);
        let part = target.with_extension("part");
        let etag_file = target.with_extension("resume");
        let mut prefix = None;
        if let Some(len) = inspect(&part, false)?.filter(|&n| n > 0 && n < blob.size) {
            if inspect(&etag_file, false)?.is_some_and(|n| n <= 8192) {
                let reader = File::open(etag_file)?.take(8192);
                if let Ok(mark) = serde_json::from_reader::<_, Checkpoint>(reader) {
                    if mark.url == url.as_str()
                        && mark.size == blob.size
                        && network::strong(&mark.etag)
                    {
                        prefix = Some((len, mark.etag));
                    }
                }
            }
        }
        Ok(Object { blob, url, prefix })
    }

    /// 仅接受匹配 URL、哈希、大小、本地长度、强 ETag 及 Content-Range 的断点。
    pub fn fetch(
        &self,
        obj: &Object<'_>,
        source: &dyn Transport,
        paused: &AtomicBool,
        meter: &mut Meter<'_>,
    ) -> Result<PathBuf, Error> {
        check_pause(paused)?;
        let range = obj.prefix.as_ref().map(|(offset, tag)| Resume {
            offset: *offset,
            etag: tag,
        });
        let request = |range| {
            check_pause(paused)?;
            let result = source.get(&obj.url, range);
            check_pause(paused)?;
            result
        };
        let mut response = request(range)?;
        if let Some(range) = range {
            if network::accepted_range(&response, range, obj.blob.size) {
                let before = meter.state.downloaded_bytes;
                match self.receive(obj, response, range.offset, paused, meter) {
                    // 标签相同也可能是本地断点损坏。只许一次无断点重取，保留已计流量。
                    Err(Error::Integrity) => {
                        check_pause(paused)?;
                        meter.state.total_bytes += meter.state.downloaded_bytes - before;
                        response = request(None)?;
                    }
                    other => return other,
                }
            } else if matches!(response.status, 206 | 416) {
                // 区间不符或服务器拒绝续传，重取整份。200 则直接消费服务器已返回的整份。
                drop(response);
                response = request(None)?;
            }
            meter.state.total_bytes += range.offset;
            meter.emit();
        }
        network::check_full(&response, obj.blob.size)?;
        self.receive(obj, response, 0, paused, meter)
    }

    fn receive(
        &self,
        obj: &Object<'_>,
        mut response: network::Response,
        offset: u64,
        paused: &AtomicBool,
        meter: &mut Meter<'_>,
    ) -> Result<PathBuf, Error> {
        let target = self.path(obj.blob);
        let part = target.with_extension("part");
        let etag_file = target.with_extension("resume");
        let mut hash = Sha256::new();
        let mut next = self.temp()?;
        let mut buf = vec![0; BUFFER];
        if offset > 0 {
            if inspect(&part, false)? != Some(offset) {
                return Err(Error::Integrity);
            }
            let mut previous = File::open(&part)?.take(offset);
            while previous.limit() > 0 {
                check_pause(paused)?;
                let n = previous.read(&mut buf)?;
                if n == 0 {
                    return Err(Error::Integrity);
                }
                hash.update(&buf[..n]);
                next.write_all(&buf[..n])?;
            }
        }
        check_pause(paused)?;
        // 先发布仅有已认前缀的新文件，再写标签。进程中断时以实存长度为准。
        let mut file = next.persist(&part).map_err(|_| Error::Storage)?;
        let tag = response.etag.filter(|t| network::strong(t));
        let resumable = tag.is_some();
        if let Some(tag) = tag {
            let mut meta = self.temp()?;
            let mark = Checkpoint {
                url: obj.url.to_string(),
                size: obj.blob.size,
                etag: tag,
            };
            serde_json::to_writer(&mut meta, &mark).map_err(|_| Error::Storage)?;
            meta.persist(&etag_file).map_err(|_| Error::Storage)?;
        } else {
            let _ = fs::remove_file(&etag_file);
        }
        let mut rest = obj.blob.size - offset;
        let incoming = (|| -> Result<(), Error> {
            while rest > 0 {
                check_pause(paused)?;
                let len = rest.min(BUFFER as u64) as usize;
                let read = response.body.read(&mut buf[..len]);
                check_pause(paused)?;
                let n = read.map_err(|_| Error::Network)?;
                if n == 0 {
                    return Err(Error::Network);
                }
                hash.update(&buf[..n]);
                file.write_all(&buf[..n])?;
                rest -= n as u64;
                meter.advance(n as u64);
            }
            // 不接受多出的尾字节。最多读取一个字节确认 EOF，防止无限响应。
            let tail = response
                .body
                .read(&mut [0])
                .map_err(|_| check_pause(paused).err().unwrap_or(Error::Network))?;
            if tail != 0 || format!("{:x}", hash.finalize()) != obj.blob.sha256 {
                return Err(Error::Integrity);
            }
            file.sync_all()?;
            Ok(())
        })();
        drop(file);
        if let Err(error) = incoming {
            // 无强标签、已完整但未通过校验的对象都不能续传，及时释放占用的空间。
            if !resumable || rest == 0 {
                let _ = fs::remove_file(&part);
                let _ = fs::remove_file(&etag_file);
            }
            return Err(error);
        }
        fs::rename(&part, &target)?;
        let _ = fs::remove_file(etag_file);
        check_pause(paused)?;
        Ok(target)
    }
}

#[cfg(test)]
mod tests {
    use super::{Cache, Error};

    #[test]
    fn reports_shortage_without_filling_disk() {
        let root = tempfile::tempdir().unwrap();
        let cache = Cache::new(root.path()).unwrap();
        let _lock = cache.lock().unwrap();
        assert!(matches!(cache.reserve(u64::MAX),Err(Error::Space{missing}) if missing>0));
    }
}
