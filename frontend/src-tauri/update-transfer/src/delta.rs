//! v1 字节分块与有界指令解释器。只重建原制品，不解包、执行或修改安装目录。
use crate::{cache::Cache, check_pause, Blob, Delta, Error, BUFFER, MAX_BYTES};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs::{self, File},
    io::{BufReader, BufWriter, ErrorKind, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    sync::atomic::AtomicBool,
};

pub(super) const MIN_CHUNK: u64 = 262_144;
pub(super) const MAX_CHUNK: u64 = 4_194_304;
const AVG_CHUNK: u64 = 1_048_576;

#[derive(Default)]
pub(super) struct Base {
    source: Option<File>,
    offsets: HashMap<Blob, u64>,
}

impl Base {
    pub fn has(&self, chunk: &Blob) -> bool {
        self.offsets.contains_key(chunk)
    }

    pub fn index(path: Option<&Path>, chunks: &[Blob], paused: &AtomicBool) -> Result<Self, Error> {
        let Some(path) = path else {
            return Ok(Self::default());
        };
        // 旧安装资源缺失或不可读时，仍可复用已核验缓存或直接下载整包。
        match Self::scan(path, chunks, paused) {
            Err(Error::Storage) => Ok(Self::default()),
            other => other,
        }
    }

    fn scan(path: &Path, chunks: &[Blob], paused: &AtomicBool) -> Result<Self, Error> {
        let meta = fs::symlink_metadata(path)?;
        if !meta.is_file() || meta.len() > MAX_BYTES {
            return Ok(Self::default());
        }
        let mut file = File::open(path)?;
        let mut wanted: HashSet<_> = chunks.iter().collect();
        let gear: [u32; 256] = std::array::from_fn(|i| {
            let hash = Sha256::digest([i as u8]);
            u32::from_le_bytes([hash[0], hash[1], hash[2], hash[3]])
        });
        let mut hash = Sha256::new();
        let mut offsets = HashMap::new();
        let mut buf = vec![0; BUFFER];
        let mut start = 0;
        let mut size = 0;
        let mut rolling = 0u32;
        while start + size < meta.len() && !wanted.is_empty() {
            check_pause(paused)?;
            let take = (meta.len() - start - size).min(BUFFER as u64) as usize;
            file.read_exact(&mut buf[..take])?;
            let mut from = 0;
            for (i, byte) in buf[..take].iter().enumerate() {
                size += 1;
                rolling = rolling.wrapping_shl(1).wrapping_add(gear[*byte as usize]);
                let mask = if size < AVG_CHUNK { 0x1fffff } else { 0x7ffff };
                if size == MAX_CHUNK
                    || (size >= MIN_CHUNK && rolling & mask == 0)
                    || start + size == meta.len()
                {
                    hash.update(&buf[from..=i]);
                    let key = Blob {
                        size,
                        sha256: format!("{:x}", hash.finalize_reset()),
                    };
                    if wanted.remove(&key) {
                        offsets.insert(key, start);
                    }
                    start += size;
                    from = i + 1;
                    size = 0;
                    rolling = 0;
                }
            }
            hash.update(&buf[from..take]);
        }
        Ok(Self {
            source: Some(file),
            offsets,
        })
    }
}

fn exact(src: &mut dyn Read, bytes: &mut [u8]) -> Result<(), Error> {
    src.read_exact(bytes).map_err(|e| {
        if e.kind() == ErrorKind::UnexpectedEof {
            Error::Integrity
        } else {
            Error::Storage
        }
    })
}

fn word(src: &mut dyn Read) -> Result<u64, Error> {
    let mut buf = [0; 4];
    exact(src, &mut buf)?;
    Ok(u32::from_le_bytes(buf).into())
}

struct Output<'a> {
    paused: &'a AtomicBool,
    out: BufWriter<&'a mut File>,
    buffer: Vec<u8>,
    remaining: u64,
    digest: Sha256,
}

impl Output<'_> {
    fn append(&mut self, src: &mut dyn Read, mut length: u64) -> Result<(), Error> {
        if length == 0 || length > self.remaining {
            return Err(Error::Integrity);
        }
        self.remaining -= length;
        while length > 0 {
            check_pause(self.paused)?;
            let n = length.min(BUFFER as u64) as usize;
            let bytes = &mut self.buffer[..n];
            exact(src, bytes)?;
            self.digest.update(&*bytes);
            self.out.write_all(bytes)?;
            length -= n as u64;
        }
        Ok(())
    }
}

/// prefix 保存目标资源的块起点。块顺序、重复、源偏移互相独立，最多保留一个缓存块句柄。
struct Blocks<'a> {
    base: &'a mut Base,
    cache: &'a Cache,
    chunks: &'a [Blob],
    prefix: Vec<u64>,
    current: Option<(usize, File)>,
}

impl Blocks<'_> {
    fn copy(&mut self, mut offset: u64, len: u64, output: &mut Output<'_>) -> Result<(), Error> {
        let end = offset.checked_add(len).ok_or(Error::Integrity)?;
        if len == 0 || end > self.prefix[self.chunks.len()] || len > output.remaining {
            return Err(Error::Integrity);
        }
        while offset < end {
            check_pause(output.paused)?;
            let i = self.prefix.partition_point(|&pos| pos <= offset) - 1;
            let chunk = &self.chunks[i];
            let local = offset - self.prefix[i];
            let count = (end - offset).min(chunk.size - local);
            if let Some(start) = self.base.offsets.get(chunk) {
                let file = self.base.source.as_mut().ok_or(Error::Integrity)?;
                file.seek(SeekFrom::Start(start + local))?;
                output.append(file, count)?;
            } else {
                if self.current.as_ref().map(|(idx, _)| *idx) != Some(i) {
                    self.current = Some((i, self.cache.open(chunk)?));
                }
                let (_, file) = self.current.as_mut().ok_or(Error::Integrity)?;
                file.seek(SeekFrom::Start(local))?;
                output.append(file, count)?;
            }
            offset += count;
        }
        Ok(())
    }
}

pub(super) fn assemble(
    cache: &Cache,
    full: &Blob,
    delta: &Delta,
    base: &mut Base,
    paused: &AtomicBool,
) -> Result<PathBuf, Error> {
    let mut recipe = BufReader::new(cache.open(&delta.recipe)?);
    let mut magic = [0; 8];
    exact(&mut recipe, &mut magic)?;
    if &magic != b"COSDLT1\0" {
        return Err(Error::Integrity);
    }
    let mut prefix = Vec::with_capacity(delta.chunks.len() + 1);
    prefix.push(0);
    for chunk in &delta.chunks {
        prefix.push(prefix[prefix.len() - 1] + chunk.size);
    }
    let mut blocks = Blocks {
        base,
        cache,
        chunks: &delta.chunks,
        prefix,
        current: None,
    };
    let mut tmp = cache.temp()?;
    let mut output = Output {
        paused,
        out: BufWriter::with_capacity(BUFFER, tmp.as_file_mut()),
        buffer: vec![0; BUFFER],
        remaining: full.size,
        digest: Sha256::new(),
    };
    let mut tag = [0];
    while recipe.read(&mut tag)? != 0 {
        check_pause(paused)?;
        match tag[0] {
            0 => {
                let length = word(&mut recipe)?;
                output.append(&mut recipe, length)?;
            }
            1 => {
                let offset = word(&mut recipe)?;
                let length = word(&mut recipe)?;
                blocks.copy(offset, length, &mut output)?;
            }
            _ => return Err(Error::Integrity),
        }
    }
    if output.remaining != 0 || format!("{:x}", output.digest.finalize_reset()) != full.sha256 {
        return Err(Error::Integrity);
    }
    output.out.flush()?;
    drop(output);
    check_pause(paused)?;
    tmp.as_file().sync_all()?;
    let path = cache.path(full);
    tmp.persist(&path).map_err(|_| Error::Storage)?;
    Ok(path)
}
