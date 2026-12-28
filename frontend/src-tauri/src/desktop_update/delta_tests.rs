// 固定的两份公开签名由 Tauri signer 对下列测试内容生成，发行根为当次临时测试密钥。
use super::super::storage::{Store, CANCELLED};
use super::*;
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{BufRead, BufReader, Write},
    net::{TcpListener, TcpStream},
    thread,
    time::Duration,
};

const END: &[u8] = &[0, 0, 255, 255, 0, 0, 0, 255, 255];
fn hash(data: &[u8]) -> String {
    format!("{:x}", Sha256::digest(data))
}
fn block(b: u8, n: usize) -> Vec<u8> {
    [vec![b; n], END.to_vec()].concat()
}
fn encode(bytes: &[u8], mac: bool) -> Vec<u8> {
    if !mac {
        return bytes.to_vec();
    }
    let mut out = Vec::new();
    for s in bytes.chunks(65535) {
        let n = s.len() as u16;
        out.push(0);
        out.extend(n.to_le_bytes());
        out.extend((!n).to_le_bytes());
        out.extend(s);
    }
    out
}

struct Fixture {
    trust: Trust,
    manifest: Value,
    index: Vec<u8>,
    artifact: Vec<u8>,
    old: Vec<u8>,
}
fn fixture(url: &str, mac: bool, mode: Mode) -> Fixture {
    let public: Value = serde_json::from_str(include_str!("delta-public.json")).unwrap();
    let key = test_key();
    let mut trust = policy(&key);
    trust.endpoint = format!("{url}/latest.json");
    trust.updater_key = public["pub"].as_str().unwrap().into();
    if mac {
        trust.target = "darwin-aarch64".into()
    }
    let suffix = if mac { ".app.tar.gz" } else { "-setup.exe" };
    let blocks = [
        block(b'A', 300_000),
        block(b'B', 16_384),
        block(b'C', 170_000),
    ];
    let mut artifact = vec![b'p'; 4096];
    for chunk in &blocks {
        artifact.extend(encode(chunk, mac))
    }
    artifact.extend(vec![b'z'; 4096]);
    let mut table = blocks
        .iter()
        .map(|c| json!({"size":c.len(),"sha256":hash(c)}))
        .collect::<Vec<_>>();
    if matches!(mode, Mode::Inline | Mode::BadInline | Mode::OversizedInline) {
        let size = if mode == Mode::OversizedInline {
            1025
        } else {
            1024
        };
        table.splice(
            1..2,
            blocks[1]
                .chunks(size)
                .map(|c| json!({"size":c.len(),"sha256":hash(c),"inline":B64.encode(c)})),
        );
        if mode == Mode::BadInline {
            table[1]["inline"] = json!(B64.encode([0u8; 1024]));
        }
    }
    let index = serde_json::to_vec(&json!({"offset":4096,"blocks":table})).unwrap();
    let mut meta = payload();
    meta["target"] = json!(trust.target);
    meta["url"] = json!(format!("{url}/desktop/1.3.1/{}{suffix}", trust.target));
    meta["size"] = json!(artifact.len());
    meta["sha256"] = json!(hash(&artifact));
    meta["signature"] = public[if mac { "mac" } else { "win" }].clone();
    let raw=serde_json::to_vec(&json!({"schema":"creatoros-desktop-blocks/v1","size":index.len(),"sha256":hash(&index),"artifactSha256":hash(&artifact)})).unwrap();
    let msg = [b"CreatorOS/desktop-update-blocks/v1\0".as_slice(), &raw].concat();
    let mut signed = entry(&key, &meta);
    signed["delta"] =
        json!({"payload":B64.encode(&raw),"signature":B64.encode(key.sign(&msg).to_bytes())});
    let manifest = json!({"version":"1.3.1","desktop":{"schema":"creatoros-desktop-update/v1","platforms":{(trust.target.clone()):signed}}});
    // 首个分隔符跨越 128 KiB；安装文件块顺序和目标不同。
    let old = [
        block(b'x', 131068),
        blocks[2].clone(),
        block(b'y', 8192),
        blocks[0].clone(),
        vec![1, 2],
    ]
    .concat();
    Fixture {
        trust,
        manifest,
        index,
        artifact,
        old,
    }
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum Mode {
    Valid,
    Inline,
    BadInline,
    OversizedInline,
    RepeatedShort,
    Busy,
    NoRange,
    Weak,
    Changed,
    WrongOffset,
    Corrupt,
    Short,
    CorruptIndex,
    Unsigned,
    NoBase,
    BadRoot,
    Cancel,
    Redirect,
    Missing,
}
#[derive(Default, Debug)]
struct Report {
    requests: Vec<String>,
    sent: usize,
    full: usize,
}

fn serve(listener: TcpListener, f: Fixture, mode: Mode) -> Report {
    let mut log = Report::default();
    let mut first = true;
    for conn in listener.incoming() {
        let mut stream = conn.unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(8)))
            .unwrap();
        let mut input = BufReader::new(&stream)
            .lines()
            .map_while(std::result::Result::ok);
        let line = input.next().unwrap_or_default();
        if line.is_empty() {
            break;
        }
        let headers = input
            .take_while(|l| !l.is_empty())
            .map(|l| l.to_lowercase())
            .collect::<Vec<_>>();
        let range = headers.iter().find_map(|h| h.strip_prefix("range: bytes="));
        let mut etag = "\"v2\"";
        let mut extra = String::new();
        let (status, mut data) = if line.contains(".blocks ") {
            assert!(range.is_none());
            log.requests.push("index".into());
            if mode == Mode::Redirect {
                extra = "Location: /other\r\n".into();
                ("302 Found", vec![])
            } else if mode == Mode::Missing {
                ("404 Missing", vec![])
            } else {
                let mut out = f.index.clone();
                if mode == Mode::CorruptIndex {
                    out[0] ^= 1
                }
                ("200 OK", out)
            }
        } else if let Some(r) = range.filter(|_| mode != Mode::NoRange) {
            let (s, e) = r.split_once('-').unwrap();
            let a = s.parse::<usize>().unwrap();
            let b = e.parse::<usize>().unwrap();
            if !first {
                assert!(headers
                    .iter()
                    .any(|h| h == "if-range: \"v2\"" || h == "if-match: \"v2\""))
            }
            if !first && mode == Mode::Changed {
                etag = "\"new\""
            }
            if mode == Mode::Weak {
                etag = "W/\"v2\""
            }
            log.requests.push(r.into());
            let start = if mode == Mode::WrongOffset { a + 1 } else { a };
            extra = format!("Content-Range: bytes {start}-{b}/{}\r\n", f.artifact.len());
            let mut data = f.artifact[a..=b].to_vec();
            if mode == Mode::Corrupt {
                data[0] ^= 1
            }
            if mode == Mode::Busy {
                ("503 Busy", vec![])
            } else {
                ("206 Partial Content", data)
            }
        } else {
            log.full += 1;
            log.requests.push("full".into());
            ("200 OK", f.artifact.clone())
        };
        let size = data.len();
        if range.is_some() && ((mode == Mode::Short && first) || mode == Mode::RepeatedShort) {
            data.truncate(2000)
        }
        if range.is_some() {
            first = false
        }
        log.sent += data.len();
        let _=write!(stream,"HTTP/1.1 {status}\r\nContent-Length: {size}\r\nETag: {etag}\r\n{extra}Connection: close\r\n\r\n");
        let _ = stream.write_all(&data);
    }
    log
}

fn run(mac: bool, mode: Mode) -> Report {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let mut f = fixture(&format!("http://{addr}"), mac, mode);
    let root = tempfile::tempdir().unwrap();
    let base = root.path().join("sidecar.tar.gz");
    if mode != Mode::NoBase {
        fs::write(&base, &f.old).unwrap()
    }
    let entry = &mut f.manifest["desktop"]["platforms"][&f.trust.target];
    match mode {
        Mode::Unsigned => entry["delta"]["signature"] = json!("invalid"),
        Mode::BadRoot => entry["signature"] = json!("invalid"),
        _ => (),
    }
    let manifest = serde_json::to_vec(&f.manifest).unwrap();
    let trust = f.trust.clone();
    let expected = f.artifact.clone();
    let server = thread::spawn(move || serve(listener, f, mode));
    let store = Store::open(root.path()).unwrap();
    let client = reqwest::blocking::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .build()
        .unwrap();
    let mut last = 0;
    let result = store.download_from(&trust, &client, &manifest, Some(&base), |n| {
        if mode == Mode::Cancel && n > 0 {
            return Err(CANCELLED);
        }
        last = n;
        Ok(())
    });
    drop(TcpStream::connect(addr).unwrap());
    let log = server.join().unwrap();
    let failure = match mode {
        Mode::Cancel => Some(CANCELLED),
        Mode::BadRoot => Some(INVALID),
        Mode::Busy | Mode::RepeatedShort => Some(NETWORK),
        _ => None,
    };
    if failure.is_some() {
        assert_eq!(result.err(), failure);
        assert!(!store.0.join("ready.json").exists());
    } else {
        let release = result.unwrap_or_else(|e| panic!("{mode:?} {log:?}: {e}"));
        assert_eq!(last, release.size);
        assert_eq!(fs::read(store.package(&release)).unwrap(), expected);
        assert!(store.verified(&trust).is_ok());
    }
    log
}

#[test]
fn rebuilt_windows_and_mac_preserve_both_signatures() {
    for mac in [false, true] {
        let report = run(mac, Mode::Valid);
        assert_eq!(report.full, 0, "{report:?}");
        assert_eq!(report.requests.len(), 4, "{report:?}");
        assert!(report.sent < 26000, "{report:?}");
        assert_eq!(report.requests[1], "0-4095");
    }
}
#[test]
fn bad_optional_metadata_falls_back_once_invalid_release_never_fetches() {
    for mode in [
        Mode::NoRange,
        Mode::Weak,
        Mode::Changed,
        Mode::WrongOffset,
        Mode::Corrupt,
        Mode::CorruptIndex,
        Mode::Unsigned,
        Mode::NoBase,
        Mode::Redirect,
        Mode::Missing,
    ] {
        let log = run(false, mode);
        assert_eq!(log.full, 1, "{mode:?} {log:?}");
        assert!(log.requests.len() <= 5, "{mode:?} {log:?}");
        if matches!(mode, Mode::Unsigned | Mode::NoBase) {
            assert_eq!(log.requests, ["full"])
        }
        if mode == Mode::NoRange {
            assert_eq!(log.requests, ["index", "full"])
        }
    }
    assert!(run(false, Mode::BadRoot).requests.is_empty());
    assert_eq!(run(false, Mode::Cancel).full, 0);
}
#[test]
fn one_interrupted_range_resumes_at_exact_offset() {
    let log = run(false, Mode::Short);
    assert_eq!(log.full, 0);
    assert_eq!(log.requests[2], "2000-4095");
    assert!(log.sent < 26000);
}

#[test]
fn inline_bytes_bridge_local_blocks_without_another_get() {
    let log = run(false, Mode::Inline);
    assert_eq!(log.requests.len(), 3, "{log:?}");
    assert_eq!(log.full, 0);
    for mode in [Mode::BadInline, Mode::OversizedInline] {
        let bad = run(false, mode);
        assert_eq!(bad.requests, ["index", "full"]);
    }
}
#[test]
fn network_outage_does_not_trigger_a_second_full_download() {
    for mode in [Mode::Busy, Mode::RepeatedShort] {
        let log = run(false, mode);
        assert_eq!(log.full, 0);
        assert!(log.requests.len() <= 3);
    }
}
