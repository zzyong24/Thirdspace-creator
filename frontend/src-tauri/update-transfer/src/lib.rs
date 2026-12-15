//! 已验签更新清单的内容传输。宿主负责绑定包身份、核验根签名和最终安装签名。
//! 只读本机 sidecar，仅在包专属缓存内写文件。调用方在阻塞工作线程串行执行下载。
//! SEMANTIC_BOUNDARY_ALLOW: 固定二进制协议、内容哈希、下载量与磁盘空间检查。

mod cache;
mod delta;
mod network;

use cache::{Cache, Object};
use delta::Base;
pub use network::{Response, Resume, Transport};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    fmt,
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
};
use url::{Host, Url};

const MAX_BYTES: u64 = i32::MAX as u64;
const MAX_BLOCKS: usize = 8192;
const BUFFER: usize = 128 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, Eq, PartialEq, Hash)]
#[serde(deny_unknown_fields)]
pub struct Blob {
    pub sha256: String,
    pub size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Eq, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Delta {
    pub recipe: Blob,
    pub chunks: Vec<Blob>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Error {
    Invalid,
    Network,
    Unavailable,
    Integrity,
    Storage,
    Space { missing: u64 },
    Paused,
    Busy,
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Invalid => "更新信息不完整或来源不可信，请稍后重新检查。",
            Self::Network => "下载中断，请检查网络后重试。",
            Self::Unavailable => "更新文件暂时不可用，请稍后重试。",
            Self::Integrity => "更新文件校验失败，已保留当前版本。请重新下载。",
            Self::Storage => "无法读写更新缓存，请检查磁盘空间和目录权限。",
            Self::Space { missing } => {
                return write!(
                    f,
                    "磁盘空间不足，至少还需释放 {} MB。",
                    missing.div_ceil(1_000_000)
                )
            }
            Self::Paused => "下载已暂停。",
            Self::Busy => "已有更新任务正在使用缓存，请稍后再试。",
        })
    }
}

impl std::error::Error for Error {}

impl From<std::io::Error> for Error {
    fn from(_: std::io::Error) -> Self {
        Self::Storage
    }
}

fn check_pause(paused: &AtomicBool) -> Result<(), Error> {
    if paused.load(Ordering::Acquire) {
        Err(Error::Paused)
    } else {
        Ok(())
    }
}

fn is_digest(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// 在拼接对象路径或下载前，确认描述符的唯一含义及其资源上限。
pub fn validate(full: &Blob, delta: Option<&Delta>) -> Result<(), Error> {
    let mut seen = HashMap::new();
    let mut check = |object: &Blob| {
        if !(1..=MAX_BYTES).contains(&object.size)
            || !is_digest(&object.sha256)
            || seen
                .insert(object.sha256.clone(), object.size)
                .is_some_and(|size| size != object.size)
        {
            return Err(Error::Invalid);
        }
        Ok(())
    };
    check(full)?;
    if let Some(delta) = delta {
        check(&delta.recipe)?;
        if !(1..=MAX_BLOCKS).contains(&delta.chunks.len()) {
            return Err(Error::Invalid);
        }
        let mut length = 0;
        for (i, chunk) in delta.chunks.iter().enumerate() {
            check(chunk)?;
            length += chunk.size;
            if length > MAX_BYTES
                || chunk.size > delta::MAX_CHUNK
                || (i + 1 < delta.chunks.len() && chunk.size < delta::MIN_CHUNK)
            {
                return Err(Error::Invalid);
            }
        }
    }
    Ok(())
}

/// 每次调用仅统计本次经过传输器读取的对象字节。断点与有效缓存从预计用量扣除。
/// 发生回退时 total_bytes 包括已传输的增量及仍需传输的全量字节。
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Progress {
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub incremental: bool,
}

struct Meter<'a> {
    state: Progress,
    report: &'a mut dyn FnMut(Progress),
}

impl Meter<'_> {
    fn emit(&mut self) {
        (self.report)(self.state)
    }
    fn advance(&mut self, n: u64) {
        self.state.downloaded_bytes += n;
        self.emit();
    }
}

/// base_url 为壳内固定的 HTTPS 包/渠道/平台目录，含末尾斜线。cache_dir 为该包的 updates 目录。
pub struct Transfer<'a> {
    pub base_url: &'a Url,
    pub cache_dir: &'a Path,
    pub sidecar: Option<&'a Path>,
    pub full: &'a Blob,
    pub delta: Option<&'a Delta>,
}

enum Plan<'a> {
    Ready(PathBuf),
    Full(Object<'a>),
    Incremental {
        delta: &'a Delta,
        base: Base,
        missing: Vec<Object<'a>>,
    },
}

/// 确认新版本已成功启动后，清理旧传输对象。返回移除的文件字节数，仅匹配本库专属缓存。
pub fn clear_cache(cache_dir: &Path) -> Result<u64, Error> {
    Cache::new(cache_dir)?.prune(&HashSet::new())
}

impl Plan<'_> {
    fn progress(&self) -> Progress {
        Progress {
            downloaded_bytes: 0,
            total_bytes: match self {
                Self::Ready(_) => 0,
                Self::Full(file) => file.remaining(),
                Self::Incremental { missing, .. } => missing.iter().map(Object::remaining).sum(),
            },
            incremental: matches!(self, Self::Incremental { .. }),
        }
    }
}

impl Transfer<'_> {
    fn cache(&self) -> Result<Cache, Error> {
        validate(self.full, self.delta)?;
        let url = self.base_url;
        if url.scheme() != "https"
            || !matches!(url.host(),Some(Host::Domain(host)) if host.trim_end_matches('.')!="localhost" && !host.trim_end_matches('.').ends_with(".localhost"))
            || !url.username().is_empty()
            || url.password().is_some()
            || url.port().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
            || !url.path().ends_with('/')
        {
            return Err(Error::Invalid);
        }
        Cache::new(self.cache_dir)
    }

    /// 返回重验过 SHA-256 和长度的完整候选。宿主仍须核对即将交给安装器的字节和签名。
    pub fn cached(&self) -> Result<Option<PathBuf>, Error> {
        self.cached_interruptible(&AtomicBool::new(false))
    }

    /// 用户取消安装时，正在复查的大包也必须能在下一段读取之前停下。
    pub fn cached_interruptible(&self, cancelled: &AtomicBool) -> Result<Option<PathBuf>, Error> {
        check_pause(cancelled)?;
        self.cache()?.verified(self.full, cancelled)
    }

    /// 发现新版本后，可清理不再引用的对象。保留完整包、指令、块及其断点。
    pub fn prune(&self) -> Result<u64, Error> {
        let cache = self.cache()?;
        let mut keep = HashSet::from([self.full.sha256.as_str()]);
        if let Some(delta) = self.delta {
            keep.insert(delta.recipe.sha256.as_str());
            keep.extend(delta.chunks.iter().map(|chunk| chunk.sha256.as_str()));
        }
        cache.prune(&keep)
    }

    fn plan(&self, cache: &Cache, paused: &AtomicBool) -> Result<Plan<'_>, Error> {
        check_pause(paused)?;
        if let Some(path) = cache.verified(self.full, paused)? {
            return Ok(Plan::Ready(path));
        }
        let full = cache.object(self.base_url, self.full)?;
        let Some(delta) = self.delta else {
            return Ok(Plan::Full(full));
        };
        let mut missing = Vec::new();
        if cache.verified(&delta.recipe, paused)?.is_none() {
            let recipe = cache.object(self.base_url, &delta.recipe)?;
            if recipe.remaining() >= full.remaining() {
                return Ok(Plan::Full(full));
            }
            missing.push(recipe);
        }
        let base = Base::index(self.sidecar, &delta.chunks, paused)?;
        let mut seen = HashSet::from([&delta.recipe]);
        for chunk in &delta.chunks {
            check_pause(paused)?;
            if seen.insert(chunk) && !base.has(chunk) && cache.verified(chunk, paused)?.is_none() {
                missing.push(cache.object(self.base_url, chunk)?);
            }
        }
        if missing.iter().map(Object::remaining).sum::<u64>() >= full.remaining() {
            return Ok(Plan::Full(full));
        }
        Ok(Plan::Incremental {
            delta,
            base,
            missing,
        })
    }

    /// 不发起网络请求。先索引已安装的原始资源，再比较真正缺失的唯一对象与完整包。
    pub fn estimate(&self, paused: &AtomicBool) -> Result<Progress, Error> {
        Ok(self.plan(&self.cache()?, paused)?.progress())
    }

    pub fn download(
        &self,
        paused: &AtomicBool,
        progress: impl FnMut(Progress),
    ) -> Result<PathBuf, Error> {
        check_pause(paused)?;
        self.download_with(&network::Https::new()?, paused, progress)
    }

    /// 允许测试和离线验证注入只读传输器。传输器不能指定目标路径或放宽内容校验。
    pub fn download_with(
        &self,
        source: &dyn Transport,
        paused: &AtomicBool,
        mut progress: impl FnMut(Progress),
    ) -> Result<PathBuf, Error> {
        check_pause(paused)?;
        let cache = self.cache()?;
        let _lock = cache.lock()?;
        let plan = self.plan(&cache, paused)?;
        let mut meter = Meter {
            state: plan.progress(),
            report: &mut progress,
        };
        meter.emit();
        check_pause(paused)?;
        let full = match plan {
            Plan::Ready(path) => return Ok(path),
            Plan::Full(file) => file,
            Plan::Incremental {
                delta,
                mut base,
                missing,
            } => {
                // 保留重建输出空间，断点续传采用新文件合并，旧前缀确认后才替换。
                cache.reserve(
                    self.full.size + missing.iter().map(|obj| obj.blob.size).sum::<u64>(),
                )?;
                let attempt = (|| {
                    for obj in &missing {
                        cache.fetch(obj, source, paused, &mut meter)?;
                    }
                    delta::assemble(&cache, self.full, delta, &mut base, paused)
                })();
                match attempt {
                    Err(Error::Integrity | Error::Unavailable) => (),
                    other => return other,
                }
                // 磁盘、暂停和断网不触发第二笔下载。损坏或缺失的增量最多回退一次。
                check_pause(paused)?;
                let file = cache.object(self.base_url, self.full)?;
                meter.state.incremental = false;
                meter.state.total_bytes = meter.state.downloaded_bytes + file.remaining();
                meter.emit();
                file
            }
        };
        check_pause(paused)?;
        cache.reserve(self.full.size)?;
        cache.fetch(&full, source, paused, &mut meter)
    }
}
