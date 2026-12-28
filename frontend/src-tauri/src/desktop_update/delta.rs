//! 复用已安装的运行库压缩块。索引包含偏移、长度、摘要和少量原始字节，不能指定本地路径或外部下载地址。
#[cfg(test)]
mod scan_tests;
mod transfer;
use super::manifest::{digest_hex, Release, Result, Trust, INVALID};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use reqwest::blocking::{Client, Response};
use ring::digest::{digest, SHA256};
use serde::Deserialize;
use serde_json::Value;
use std::{
    collections::HashMap,
    fs::{self, File},
    io::{Read, Seek, SeekFrom},
    path::Path,
    time::Instant,
};

const MAX_INDEX: u64 = 2 * 1024 * 1024;
const MAX_BLOCK: usize = 2 * 1024 * 1024;
const MAX_COUNT: usize = 16_384;
const MAX_RANGES: usize = 128;
const MARKER: &[u8] = &[0, 0, 255, 255, 0, 0, 0, 255, 255];
const PURPOSE: &str = "CreatorOS/desktop-update-blocks/v1";

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Receipt {
    schema: String,
    artifact_sha256: String,
    size: u64,
    sha256: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Index {
    offset: u64,
    blocks: Vec<Block>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Block {
    size: usize,
    sha256: String,
    inline: Option<String>,
}
enum Source {
    Local(u64, usize),
    Inline(Vec<u8>),
}
struct Run {
    start: u64,
    end: u64,
    copies: Vec<Source>,
}
pub(super) struct Plan {
    file: File,
    stored: bool,
    runs: Vec<Run>,
}

fn checksum(data: &[u8]) -> String {
    digest_hex(digest(&SHA256, data))
}
fn hex_digest(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}

fn receipt(trust: &Trust, release: &Release, manifest: &[u8]) -> Option<Receipt> {
    let doc: Value = serde_json::from_slice(manifest).ok()?;
    let entry = doc
        .get("desktop")?
        .get("platforms")?
        .get(&trust.target)?
        .get("delta")?;
    if entry.as_object()?.len() != 2 {
        return None;
    }
    let payload = trust.authenticated(entry, PURPOSE).ok()?;
    let r: Receipt = serde_json::from_slice(&payload).ok()?;
    (r.schema == "creatoros-desktop-blocks/v1"
        && r.artifact_sha256 == release.sha256
        && (1..=MAX_INDEX).contains(&r.size)
        && hex_digest(&r.sha256))
    .then_some(r)
}

type Local = HashMap<String, (u64, usize)>;

// 任何旧格式、超长或损坏的本地文件都可以放弃复用。扫描时只保存短索引，不展开 tar。
fn scan(file: &mut File, progress: &mut impl FnMut(u64) -> Result<()>) -> Result<Local> {
    let mut found = HashMap::new();
    let mut buf = vec![0; MAX_BLOCK + 1];
    let mut used: usize = 0;
    let mut absolute = 0u64;
    let mut count = 0;
    let marker = memchr::memmem::Finder::new(MARKER);
    loop {
        progress(0)?;
        let end = (used + 128 * 1024).min(buf.len());
        let n = file.read(&mut buf[used..end]).map_err(|_| INVALID)?;
        let total = used + n;
        let mut start = 0;
        let mut scan = used.saturating_sub(MARKER.len() - 1);
        while let Some(at) = marker.find(&buf[scan..total]) {
            let stop = scan + at + MARKER.len();
            count += 1;
            if stop - start > MAX_BLOCK || count > MAX_COUNT {
                return Err(INVALID);
            }
            found.insert(
                checksum(&buf[start..stop]),
                (absolute + start as u64, stop - start),
            );
            start = stop;
            scan = stop;
        }
        if n == 0 {
            if used > 0 {
                if count == MAX_COUNT {
                    return Err(INVALID);
                }
                found.insert(checksum(&buf[..used]), (absolute, used));
            }
            return Ok(found);
        }
        used = total - start;
        if used > MAX_BLOCK {
            return Err(INVALID);
        }
        if start > 0 {
            buf.copy_within(start..total, 0);
            absolute += start as u64;
        }
    }
}

fn plan(index: Index, local: &Local, size: u64, stored: bool, index_size: u64) -> Option<Vec<Run>> {
    if index.offset > size || index.blocks.is_empty() || index.blocks.len() > MAX_COUNT {
        return None;
    }
    let mut runs: Vec<Run> = vec![];
    let mut start = index.offset;
    for b in index.blocks {
        if !(1..=MAX_BLOCK).contains(&b.size) || !hex_digest(&b.sha256) {
            return None;
        }
        let framing = if stored {
            b.size.div_ceil(65535) * 5
        } else {
            0
        };
        let end = start.checked_add((b.size + framing) as u64)?;
        if end > size {
            return None;
        }
        // 内嵌小块与本地块可连续写入，避免为变化的短 tar 头逐个发起网络请求。
        let source = if let Some(data) = b.inline {
            if b.size > 1024 || data.len() != b.size.div_ceil(3) * 4 {
                return None;
            }
            let bytes = B64.decode(data).ok()?;
            if bytes.len() != b.size || checksum(&bytes) != b.sha256 {
                return None;
            }
            Some(Source::Inline(bytes))
        } else {
            local
                .get(&b.sha256)
                .filter(|(_, len)| *len == b.size)
                .map(|&(offset, len)| Source::Local(offset, len))
        };
        if let Some(source) = source {
            if runs.last().is_none_or(|r| r.end != start) {
                runs.push(Run {
                    start,
                    end: start,
                    copies: vec![],
                });
            }
            let run = runs.last_mut()?;
            run.copies.push(source);
            run.end = end;
        }
        start = end;
    }
    // 相邻缺块一次取回。碎片过多时优先复用最大的连续区间，限制往返次数和总时长。
    if runs.len() >= MAX_RANGES {
        runs.sort_unstable_by_key(|r| std::cmp::Reverse(r.end - r.start));
        runs.truncate(MAX_RANGES - 1);
        runs.sort_unstable_by_key(|r| r.start);
    }
    let savings: u64 = runs.iter().map(|r| r.end - r.start).sum();
    (savings > index_size + size / 10).then_some(runs)
}

pub(super) fn prepare(
    trust: &Trust,
    release: &Release,
    manifest: &[u8],
    base: &Path,
    client: &Client,
    deadline: Instant,
    progress: &mut impl FnMut(u64) -> Result<()>,
) -> Result<Option<Plan>> {
    let Some(receipt) = receipt(trust, release, manifest) else {
        return Ok(None);
    };
    let Ok(meta) = fs::symlink_metadata(base) else {
        return Ok(None);
    };
    if !meta.is_file() || !(1..=4 * 1024 * 1024 * 1024u64).contains(&meta.len()) {
        return Ok(None);
    }
    let Ok(mut file) = File::open(base) else {
        return Ok(None);
    };
    let local = match scan(&mut file, progress) {
        Ok(found) => found,
        Err(INVALID) => return Ok(None),
        Err(e) => return Err(e),
    };
    let Some(raw) = transfer::index(client, release, receipt.size, deadline) else {
        return Ok(None);
    };
    if checksum(&raw) != receipt.sha256 {
        return Ok(None);
    }
    let Ok(index) = serde_json::from_slice(&raw) else {
        return Ok(None);
    };
    let stored = trust.target.starts_with("darwin-");
    Ok(
        plan(index, &local, release.size, stored, receipt.size).map(|runs| Plan {
            file,
            stored,
            runs,
        }),
    )
}

type Emit<'a> = dyn FnMut(&[u8]) -> Result<()> + 'a;
impl Plan {
    pub(super) fn stream(
        mut self,
        client: &Client,
        release: &Release,
        deadline: Instant,
        full: &mut Option<Response>,
        emit: &mut Emit,
    ) -> Result<()> {
        let mut remote = transfer::Ranges::new(client, release, deadline, full);
        let mut pos = 0;
        let mut buf = vec![0; 65535];
        for run in self.runs {
            remote.read(pos, run.start, emit)?;
            for source in run.copies {
                let mut inline;
                let (reader, mut remaining): (&mut dyn Read, usize) = match &source {
                    Source::Local(offset, size) => {
                        self.file
                            .seek(SeekFrom::Start(*offset))
                            .map_err(|_| INVALID)?;
                        (&mut self.file, *size)
                    }
                    Source::Inline(bytes) => {
                        inline = bytes.as_slice();
                        (&mut inline, bytes.len())
                    }
                };
                while remaining > 0 {
                    let n = remaining.min(buf.len());
                    reader.read_exact(&mut buf[..n]).map_err(|_| INVALID)?;
                    if self.stored {
                        // 外层单成员 gzip 的非末尾 DEFLATE 存储段，按每个压缩块重新分段。
                        let [a, b] = (n as u16).to_le_bytes();
                        emit(&[0, a, b, !a, !b])?;
                    }
                    emit(&buf[..n])?;
                    remaining -= n;
                }
            }
            pos = run.end;
        }
        remote.read(pos, release.size, emit)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fragmented_updates_prioritize_large_runs_and_bound_requests() {
        let mut local = Local::new();
        let mut blocks = Vec::new();
        let mut size = 2u64;
        for i in 1..=300usize {
            let sha256 = format!("{i:064x}");
            if i % 2 == 1 {
                local.insert(sha256.clone(), (0, i));
            }
            blocks.push(Block {
                size: i,
                sha256,
                inline: None,
            });
            size += i as u64;
        }
        let runs = plan(Index { offset: 1, blocks }, &local, size, false, 200).unwrap();
        assert_eq!(runs.len(), MAX_RANGES - 1);
        assert_eq!(runs[0].end - runs[0].start, 47);
        assert!(runs.windows(2).all(|pair| pair[0].end < pair[1].start));
        assert!(runs.last().unwrap().end < size);
    }

    #[test]
    fn skip_small_savings_and_reject_invalid_offsets() {
        let digest = checksum(&[1; 1024]);
        let local = Local::from([(digest.clone(), (0, 1024))]);
        let index = |offset| Index {
            offset,
            blocks: vec![Block {
                size: 1024,
                sha256: digest.clone(),
                inline: None,
            }],
        };
        assert!(plan(index(0), &local, 10000, false, 24).is_none());
        assert!(plan(index(0), &local, 10000, false, 23).is_some());
        assert!(plan(index(1), &local, 1024, false, 1).is_none());
        assert!(plan(index(0), &local, 1024, true, 1).is_none());
        assert!(plan(index(u64::MAX), &local, u64::MAX, false, 1).is_none());
    }
}
