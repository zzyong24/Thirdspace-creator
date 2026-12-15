//! 从公共接口验证内容分块、暂停、断网与全量回退。只使用独立临时目录与内存传输源。
use creatoros_update_transfer::{
    validate, Blob, Delta, Error, Progress, Response, Resume, Transfer, Transport,
};
use sha2::{Digest, Sha256};
use std::{
    cell::RefCell,
    fs,
    io::{self, Cursor, Read},
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
};
use url::Url;

fn blob(data: &[u8]) -> Blob {
    Blob {
        sha256: format!("{:x}", Sha256::digest(data)),
        size: data.len() as u64,
    }
}

fn origin() -> Url {
    Url::parse("https://updates.example.org/updates/v2/packages/test/stable/darwin-aarch64/")
        .unwrap()
}

fn transfer<'a>(
    url: &'a Url,
    dir: &'a Path,
    full: &'a Blob,
    delta: Option<&'a Delta>,
    sidecar: Option<&'a Path>,
) -> Transfer<'a> {
    Transfer {
        base_url: url,
        cache_dir: dir,
        sidecar,
        full,
        delta,
    }
}

struct Mock<F>(F);
impl<F: Fn(&Url, Option<Resume<'_>>) -> Result<Response, Error>> Transport for Mock<F> {
    fn get(&self, url: &Url, resume: Option<Resume<'_>>) -> Result<Response, Error> {
        (self.0)(url, resume)
    }
}

fn send(data: &[u8]) -> Result<Response, Error> {
    Ok(Response::complete(Cursor::new(data.to_vec())))
}

fn literal(out: &mut Vec<u8>, bytes: &[u8]) {
    out.push(0);
    out.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
    out.extend_from_slice(bytes);
}

fn copy(out: &mut Vec<u8>, start: u32, len: u32) {
    out.push(1);
    out.extend_from_slice(&start.to_le_bytes());
    out.extend_from_slice(&len.to_le_bytes());
}

// JS 端独立计算的协议 v1 向量。块起点跨越读取缓冲，末块小于最小切块长度。
fn source() -> Vec<u8> {
    let mut seed = 123_u32;
    (0..6 * 1024 * 1024 + 17)
        .map(|_| {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            (seed >> 24) as u8
        })
        .collect()
}

#[test]
fn cdc_cross_language_reorder_repeat_change_and_read_back_without_network() {
    let dir = tempfile::tempdir().unwrap();
    let data = source();
    let sidecar = dir.path().join("sidecar.tar.gz");
    fs::write(&sidecar, &data).unwrap();
    let url = origin();
    let old1 = &data[..1_355_986];
    let old2 = &data[1_355_986..2_588_494];
    let short = &data[6_215_640..];
    assert_eq!(
        blob(short).sha256,
        "4c56debe95dc2b4690ea5b0fc7cb9b6c7a43a0a686d41d5e66dbbe0a3e4c1bb8"
    );
    let added = vec![42; 262_150];
    let reordered = [old2, &added, old1, &added, short].concat();
    for header in [&b"MZ"[..], &b"\x1f\x8b\x08"[..]] {
        let cache = dir.path().join(header.len().to_string());
        let mut recipe = b"COSDLT1\0".to_vec();
        literal(&mut recipe, header);
        copy(&mut recipe, 19, reordered.len() as u32 - 19);
        copy(&mut recipe, 0, 19);
        literal(&mut recipe, b"end");
        let bytes = [header, &reordered[19..], &reordered[..19], b"end"].concat();
        let full = blob(&bytes);
        let delta = Delta {
            recipe: blob(&recipe),
            chunks: [old2, &added, old1, &added, short].map(blob).to_vec(),
        };
        let count = (recipe.len() + added.len()) as u64;
        let t = transfer(&url, &cache, &full, Some(&delta), Some(&sidecar));
        let stop = AtomicBool::new(false);
        let want = Progress {
            downloaded_bytes: 0,
            total_bytes: count,
            incremental: true,
        };
        assert_eq!(t.estimate(&stop).unwrap(), want);
        let requests = RefCell::new(Vec::new());
        let src = Mock(|u: &Url, range: Option<Resume<'_>>| {
            assert_eq!(u.origin(), url.origin());
            assert!(range.is_none());
            requests.borrow_mut().push(u.clone());
            if *u
                == url
                    .join(&format!("objects/{}", delta.recipe.sha256))
                    .unwrap()
            {
                send(&recipe)
            } else if *u
                == url
                    .join(&format!("objects/{}", delta.chunks[1].sha256))
                    .unwrap()
            {
                send(&added)
            } else {
                panic!("意外请求 {u}")
            }
        });
        let mut progress = Vec::new();
        let path = t.download_with(&src, &stop, |p| progress.push(p)).unwrap();
        assert_eq!(progress.first(), Some(&want));
        assert_eq!(
            progress.last(),
            Some(&Progress {
                downloaded_bytes: count,
                ..want
            })
        );
        assert_eq!(requests.borrow().len(), 2);
        assert_eq!(fs::read(&path).unwrap(), bytes);
        assert!(matches!(
            t.cached_interruptible(&AtomicBool::new(true)),
            Err(Error::Paused)
        ));
        assert_eq!(t.cached().unwrap(), Some(path.clone()));
        assert_eq!(t.download_with(&src, &stop, |_| {}).unwrap(), path);
        assert_eq!(requests.borrow().len(), 2);
        let mut broken = bytes.clone();
        broken[100] ^= 1;
        fs::write(path, broken).unwrap();
        assert!(t.cached().unwrap().is_none());
    }
    assert_eq!(fs::read(sidecar).unwrap(), data);
}

#[test]
fn manifest_limits_and_closed_shape() {
    let one = blob(&[1]);
    validate(&one, None).unwrap();
    for bad in [
        String::new(),
        "f".repeat(63),
        "A".repeat(64),
        "g".repeat(64),
        "../outside".into(),
    ] {
        assert!(validate(
            &Blob {
                sha256: bad,
                size: 1
            },
            None
        )
        .is_err());
    }
    for size in [0, 2_147_483_648, u64::MAX] {
        assert!(validate(
            &Blob {
                size,
                ..one.clone()
            },
            None
        )
        .is_err());
    }
    let full = blob(b"installer");
    for chunks in [
        vec![],
        vec![Blob {
            size: 4_194_305,
            ..one.clone()
        }],
        vec![
            Blob {
                size: 262_144,
                ..one.clone()
            };
            8193
        ],
        vec![
            Blob {
                size: 4_194_304,
                ..one.clone()
            };
            512
        ],
        vec![
            Blob {
                size: 262_144,
                ..one.clone()
            },
            one.clone(),
        ],
    ] {
        assert!(validate(
            &full,
            Some(&Delta {
                recipe: blob(b"recipe"),
                chunks
            })
        )
        .is_err());
    }
    assert!(serde_json::from_value::<Blob>(
        serde_json::json!({"sha256":one.sha256,"size":1,"url":"https://other.example/"})
    )
    .is_err());
    assert!(serde_json::from_value::<Delta>(
        serde_json::json!({"recipe":one,"chunks":[one],"url":"file:"})
    )
    .is_err());
}

#[test]
fn invalid_instruction_or_bad_hash_triggers_exactly_one_full_download() {
    let dir = tempfile::tempdir().unwrap();
    let url = origin();
    let stop = AtomicBool::new(false);
    let sidecar = dir.path().join("sidecar.tar.gz");
    let data = vec![6; 20_000];
    fs::write(&sidecar, &data).unwrap();
    let full = blob(&data[1..]);
    let mut valid = b"COSDLT1\0".to_vec();
    copy(&mut valid, 1, 19_999);
    let mut bad = vec![b"not-a-recipe".to_vec(), valid[..12].to_vec()];
    for (start, len) in [
        (0, 0),
        (1, 20_000),
        (u32::MAX, u32::MAX),
        (0, 19_998),
        (0, 20_000),
    ] {
        let mut recipe = b"COSDLT1\0".to_vec();
        copy(&mut recipe, start, len);
        bad.push(recipe);
    }
    for tail in [&[255][..], &[0, 0, 0, 0, 0], &[0, 5, 0, 0, 0, 1], &[1, 0]] {
        let mut recipe = valid.clone();
        recipe.extend_from_slice(tail);
        bad.push(recipe);
    }
    let mut wrong = b"COSDLT1\0".to_vec();
    literal(&mut wrong, b"x");
    copy(&mut wrong, 0, 19_998);
    bad.push(wrong);
    // 合法指令但 CDN 字节被篡改。
    bad.push(valid.clone());
    for (i, recipe) in bad.into_iter().enumerate() {
        let delta = Delta {
            recipe: blob(&recipe),
            chunks: vec![blob(&data)],
        };
        let cache = dir.path().join(i.to_string());
        let t = transfer(&url, &cache, &full, Some(&delta), Some(&sidecar));
        let requested = RefCell::new(Vec::new());
        let src = Mock(|u: &Url, _: Option<Resume<'_>>| {
            requested.borrow_mut().push(u.clone());
            if u.path().ends_with(&full.sha256) {
                send(&data[1..])
            } else if recipe == valid {
                send(&vec![9; recipe.len()])
            } else {
                send(&recipe)
            }
        });
        let mut progress = Vec::new();
        let path = t.download_with(&src, &stop, |p| progress.push(p)).unwrap();
        assert_eq!(fs::read(path).unwrap(), data[1..]);
        assert_eq!(requested.borrow().len(), 2);
        assert!(progress[0].incremental);
        let expected_total = full.size + delta.recipe.size;
        assert_eq!(
            progress.last(),
            Some(&Progress {
                total_bytes: expected_total,
                downloaded_bytes: expected_total,
                incremental: false
            })
        );
    }
}

#[test]
fn no_baseline_and_unprofitable_delta_fall_back_without_fetching_chunks() {
    let dir = tempfile::tempdir().unwrap();
    let url = origin();
    let stop = AtomicBool::new(false);
    let data = vec![24; 20000];
    let full = blob(&data);
    let delta = Delta {
        recipe: blob(b"recipe"),
        chunks: vec![blob(&vec![9; 20000])],
    };
    let missing = dir.path().join("missing");
    let t = transfer(&url, dir.path(), &full, Some(&delta), Some(&missing));
    let mut requests = 0;
    let src = Mock(|u: &Url, _: Option<Resume<'_>>| {
        assert!(u.path().ends_with(&full.sha256));
        send(&vec![1; 20000])
    });
    assert!(!t.estimate(&stop).unwrap().incremental);
    assert!(matches!(
        t.download_with(&src, &stop, |_| requests += 1),
        Err(Error::Integrity)
    ));
    assert!(requests > 0);
    assert!(t.cached().unwrap().is_none());
}

struct Broken {
    data: Cursor<Vec<u8>>,
}
impl Read for Broken {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        match self.data.read(buf)? {
            0 => Err(io::Error::from(io::ErrorKind::ConnectionReset)),
            n => Ok(n),
        }
    }
}

#[test]
fn resume_after_disconnect_validates_strong_etag_range_and_whole_hash() {
    let url = origin();
    let data = vec![23; 200_000];
    let full = blob(&data);
    let stop = AtomicBool::new(false);
    for scenario in [
        "resume",
        "changed",
        "weak",
        "ignored",
        "range",
        "range_rejected",
        "range_corrupt",
        "prefix_corrupt",
        "different_url",
        "missing_etag",
    ] {
        let dir = tempfile::tempdir().unwrap();
        let t = transfer(&url, dir.path(), &full, None, None);
        let first = Mock(|_: &Url, _: Option<Resume<'_>>| {
            let mut response = Response::complete(Broken {
                data: Cursor::new(data[..60_000].to_vec()),
            });
            response.etag = match scenario {
                "weak" => Some("W/\"1\"".into()),
                "missing_etag" => None,
                _ => Some("\"1\"".into()),
            };
            Ok(response)
        });
        assert!(matches!(
            t.download_with(&first, &stop, |_| {}),
            Err(Error::Network)
        ));
        if scenario == "prefix_corrupt" {
            let part = dir
                .path()
                .join("transfer-v1")
                .join(&full.sha256)
                .with_extension("part");
            fs::write(part, vec![1; 60_000]).unwrap();
        }
        let second_url = if scenario == "different_url" {
            url.join("../windows-x86_64/").unwrap()
        } else {
            url.clone()
        };
        let t = transfer(&second_url, dir.path(), &full, None, None);
        let no_range = matches!(scenario, "weak" | "different_url" | "missing_etag");
        assert_eq!(
            t.estimate(&stop).unwrap().total_bytes,
            if no_range { 200_000 } else { 140_000 }
        );
        let calls = RefCell::new(vec![]);
        let src = Mock(|_: &Url, resume: Option<Resume<'_>>| {
            calls.borrow_mut().push(resume.map(|r| r.offset));
            let Some(r) = resume else { return send(&data) };
            assert_eq!(r.offset, 60_000);
            assert_eq!(r.etag, "\"1\"");
            if scenario == "ignored" {
                return send(&data);
            }
            let body = if scenario == "range_corrupt" {
                vec![1; 140_000]
            } else {
                data[60_000..].to_vec()
            };
            let mut response = Response::complete(Cursor::new(body));
            response.status = if scenario == "range_rejected" {
                416
            } else {
                206
            };
            response.etag = Some(
                if scenario == "changed" {
                    "\"2\""
                } else {
                    "\"1\""
                }
                .into(),
            );
            response.content_range = Some(
                if scenario == "range" {
                    "bytes 60000-199999/200001"
                } else {
                    "bytes 60000-199999/200000"
                }
                .into(),
            );
            Ok(response)
        });
        let mut events = vec![];
        let path = t.download_with(&src, &stop, |p| events.push(p)).unwrap();
        assert_eq!(fs::read(path).unwrap(), data);
        assert_eq!(
            events.last().unwrap().downloaded_bytes,
            if scenario == "resume" {
                140_000
            } else if matches!(scenario, "range_corrupt" | "prefix_corrupt") {
                340_000
            } else {
                200_000
            }
        );
        assert_eq!(
            calls.into_inner(),
            if no_range {
                vec![None]
            } else if matches!(
                scenario,
                "changed" | "range" | "range_rejected" | "range_corrupt" | "prefix_corrupt"
            ) {
                vec![Some(60_000), None]
            } else {
                vec![Some(60_000)]
            }
        );
    }
}

#[test]
fn pausing_delta_never_fetches_full_fallback() {
    let dir = tempfile::tempdir().unwrap();
    let url = origin();
    let stop = AtomicBool::new(false);
    let sidecar = dir.path().join("sidecar.tar.gz");
    let data = vec![90; 100_000];
    fs::write(&sidecar, &data).unwrap();
    let full = blob(&data[..90_000]);
    let mut recipe = b"COSDLT1\0".to_vec();
    copy(&mut recipe, 0, 90_000);
    let delta = Delta {
        recipe: blob(&recipe),
        chunks: vec![blob(&data)],
    };
    let t = transfer(&url, dir.path(), &full, Some(&delta), Some(&sidecar));
    let src = Mock(|u: &Url, _: Option<Resume<'_>>| {
        assert!(u.path().ends_with(&delta.recipe.sha256));
        send(&recipe)
    });
    let result = t.download_with(&src, &stop, |p| {
        if p.downloaded_bytes > 0 {
            stop.store(true, Ordering::Release)
        }
    });
    assert!(matches!(result, Err(Error::Paused)));
    assert!(t.cached().unwrap().is_none());
    stop.store(false, Ordering::Release);
    assert_eq!(
        fs::read(t.download_with(&src, &stop, |_| {}).unwrap()).unwrap(),
        data[..90_000]
    );
}

#[test]
fn only_preconfigured_https_origins_are_accepted() {
    let dir = tempfile::tempdir().unwrap();
    let stop = AtomicBool::new(false);
    let full = blob(b"data");
    for url in [
        "http://updates.example.org/",
        "https://localhost/",
        "https://[::1]/",
        "https://127.0.0.1/",
        "https://update.example.org:444/a/",
        "https://x@y.example.org/a/",
        "https://example.org/?q=x",
        "https://example.org/#x",
        "https://example.org/missing-slash",
    ] {
        let url = Url::parse(url).unwrap();
        let t = transfer(&url, dir.path(), &full, None, None);
        let src = Mock(
            |_: &Url, _: Option<Resume<'_>>| -> Result<Response, Error> {
                panic!("无效请求不应到达传输器")
            },
        );
        assert!(t.download_with(&src, &stop, |_| {}).is_err());
    }
}

#[test]
fn second_writer_cannot_replace_an_active_download() {
    let dir = tempfile::tempdir().unwrap();
    let url = origin();
    let data = b"full installer";
    let full = blob(data);
    let t = transfer(&url, dir.path(), &full, None, None);
    let stop = AtomicBool::new(false);
    let second = Mock(|_: &Url, _: Option<Resume<'_>>| send(data));
    let first = Mock(|_: &Url, _: Option<Resume<'_>>| {
        assert!(
            t.download_with(&second, &stop, |_| {}).is_err(),
            "并行写入必须返回占用"
        );
        send(data)
    });
    let path = t.download_with(&first, &stop, |_| {}).unwrap();
    assert_eq!(fs::read(path).unwrap(), data);
}

#[test]
fn cancellation_during_failed_request_wins_over_network_error() {
    let dir = tempfile::tempdir().unwrap();
    let url = origin();
    let full = blob(b"full installer");
    let t = transfer(&url, dir.path(), &full, None, None);
    let stop = AtomicBool::new(false);
    let transport = Mock(|_: &Url, _: Option<Resume<'_>>| {
        stop.store(true, Ordering::Release);
        Err(Error::Network)
    });
    assert!(matches!(
        t.download_with(&transport, &stop, |_| {}),
        Err(Error::Paused)
    ));
}

#[test]
fn prune_keeps_current_resume_and_skips_unknown_files_and_links() {
    let dir = tempfile::tempdir().unwrap();
    let url = origin();
    let stop = AtomicBool::new(false);
    let old = blob(b"previous");
    let old_task = transfer(&url, dir.path(), &old, None, None);
    let old_source = Mock(|_: &Url, _: Option<Resume<'_>>| send(b"previous"));
    let prior = old_task.download_with(&old_source, &stop, |_| {}).unwrap();
    let contents = prior.parent().unwrap();
    let user_path = contents.join("untouched.dat");
    fs::write(&user_path, b"ordinary file").unwrap();
    fs::create_dir(contents.join("f".repeat(64))).unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(&user_path, contents.join("a".repeat(64))).unwrap();
    let data = b"latest installer";
    let full = blob(data);
    let t = transfer(&url, dir.path(), &full, None, None);
    let broken = Mock(|_: &Url, _: Option<Resume<'_>>| {
        let mut response = Response::complete(Broken {
            data: Cursor::new(data[..5].to_vec()),
        });
        response.etag = Some("\"1\"".into());
        Ok(response)
    });
    assert!(matches!(
        t.download_with(&broken, &stop, |_| {}),
        Err(Error::Network)
    ));
    assert_eq!(t.prune().unwrap(), old.size);
    assert!(!prior.exists());
    assert_eq!(t.estimate(&stop).unwrap().total_bytes, full.size - 5);
    let replacement = Mock(|_: &Url, _: Option<Resume<'_>>| {
        assert_eq!(t.prune(), Err(Error::Busy));
        assert_eq!(
            creatoros_update_transfer::clear_cache(dir.path()),
            Err(Error::Busy)
        );
        send(data)
    });
    let final_path = t.download_with(&replacement, &stop, |_| {}).unwrap();
    assert_eq!(t.prune().unwrap(), 0);
    assert_eq!(fs::read(&final_path).unwrap(), data);
    assert_eq!(
        creatoros_update_transfer::clear_cache(dir.path()).unwrap(),
        full.size
    );
    assert!(!final_path.exists());
    assert_eq!(fs::read(user_path).unwrap(), b"ordinary file");
    assert!(contents.join("f".repeat(64)).is_dir());
    #[cfg(unix)]
    assert!(contents.join("a".repeat(64)).is_symlink());
}

#[test]
fn resumed_pause_downloads_only_remaining_bytes() {
    let dir = tempfile::tempdir().unwrap();
    let url = origin();
    let bytes = vec![5; 1_048_576];
    let full = blob(&bytes);
    let t = transfer(&url, dir.path(), &full, None, None);
    let stop = AtomicBool::new(false);
    let calls = RefCell::new(Vec::new());
    let source = Mock(|_: &Url, range: Option<Resume<'_>>| {
        let start = range.map_or(0, |r| r.offset);
        calls.borrow_mut().push(start);
        let mut response = Response::complete(Cursor::new(bytes[start as usize..].to_vec()));
        response.etag = Some("\"unchanged\"".to_owned());
        if start > 0 {
            response.status = 206;
            response.content_range = Some(format!(
                "bytes {}-{}/{}",
                start,
                bytes.len() - 1,
                bytes.len()
            ));
        }
        Ok(response)
    });
    let mut prefix = 0;
    let result = t.download_with(&source, &stop, |p| {
        if p.downloaded_bytes > 0 {
            prefix = p.downloaded_bytes;
            stop.store(true, Ordering::Release);
        }
    });
    assert_eq!(result, Err(Error::Paused));
    assert!(prefix > 0 && prefix < full.size);
    assert!(t.cached().unwrap().is_none());
    stop.store(false, Ordering::Release);
    assert_eq!(t.estimate(&stop).unwrap().total_bytes, full.size - prefix);
    let mut received = 0;
    let path = t
        .download_with(&source, &stop, |p| received = p.downloaded_bytes)
        .unwrap();
    assert_eq!(calls.into_inner(), vec![0, prefix]);
    assert_eq!(prefix + received, full.size);
    assert_eq!(fs::read(path).unwrap(), bytes);
}

#[test]
fn storage_and_network_errors_do_not_trigger_automatic_full_download() {
    let dir = tempfile::tempdir().unwrap();
    let url = origin();
    let data = vec![4; 12000];
    let full = blob(&data[100..]);
    let sidecar = dir.path().join("sidecar.tar.gz");
    fs::write(&sidecar, &data).unwrap();
    let delta = Delta {
        recipe: blob(b"recipe"),
        chunks: vec![blob(&data)],
    };
    let t = transfer(&url, dir.path(), &full, Some(&delta), Some(&sidecar));
    for err in [
        Error::Space { missing: 124 },
        Error::Storage,
        Error::Network,
        Error::Paused,
    ] {
        let src = Mock(|u: &Url, _: Option<Resume<'_>>| {
            assert!(u.path().ends_with(&delta.recipe.sha256));
            Err(err)
        });
        assert_eq!(
            t.download_with(&src, &AtomicBool::new(false), |_| {}),
            Err(err)
        );
    }
    assert_eq!(fs::read(sidecar).unwrap(), data);
}

#[test]
fn rejects_extra_or_incomplete_data_without_installable_artifact() {
    let dir = tempfile::tempdir().unwrap();
    let url = origin();
    let full = blob(b"complete");
    let t = transfer(&url, dir.path(), &full, None, None);
    for bytes in [&b"complete!"[..], &b"complet"[..], &b"modified"[..]] {
        let src = Mock(|_: &Url, _: Option<Resume<'_>>| send(bytes));
        assert!(t
            .download_with(&src, &AtomicBool::new(false), |_| {})
            .is_err());
        assert_eq!(t.cached().unwrap(), None);
        assert!(
            !dir.path()
                .join("transfer-v1")
                .join(&full.sha256)
                .with_extension("part")
                .exists(),
            "不可续传的损坏对象不应长期占用安装空间"
        );
    }
}

#[test]
#[cfg(unix)]
fn refuses_symlinked_cache_root_before_connecting() {
    let dir = tempfile::tempdir().unwrap();
    let url = origin();
    let full = blob(b"installer");
    let elsewhere = dir.path().join("user-files");
    fs::create_dir(&elsewhere).unwrap();
    fs::write(elsewhere.join(&full.sha256), b"do not touch").unwrap();
    std::os::unix::fs::symlink(&elsewhere, dir.path().join("transfer-v1")).unwrap();
    let t = transfer(&url, dir.path(), &full, None, None);
    let src = Mock(
        |_: &Url, _: Option<Resume<'_>>| -> Result<Response, Error> {
            panic!("不应发起下载")
        },
    );
    assert_eq!(
        t.download_with(&src, &AtomicBool::new(false), |_| {}),
        Err(Error::Storage)
    );
    assert_eq!(t.prune(), Err(Error::Storage));
    assert_eq!(
        fs::read(elsewhere.join(&full.sha256)).unwrap(),
        b"do not touch"
    );
}
