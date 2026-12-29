use super::manifest::*;
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use ed25519_dalek::{Signer, SigningKey};
use serde_json::{json, Value};

#[test]
fn automatic_check_reports_only_the_remaining_cooldown_across_restarts() {
    use super::{storage::Store, Status};
    use std::time::{Duration, SystemTime};

    let root = tempfile::tempdir().unwrap();
    let cache = Store::open(root.path()).unwrap();
    cache.mark_check().unwrap();
    let file = std::fs::OpenOptions::new()
        .write(true)
        .open(cache.0.join("checked"))
        .unwrap();
    file.set_modified(SystemTime::now() - Duration::from_secs(5 * 3600))
        .unwrap();
    let resumed = Store::open(root.path()).unwrap();
    let wait = resumed.check_after_ms().unwrap();
    assert!((3_590_000..=3_601_000).contains(&wait));
    let ack = Status {
        check_after_ms: Some(wait),
        ..Status::default()
    };
    assert_eq!(json!(ack)["checkAfterMs"], wait);
    assert!(json!(Status::default()).get("checkAfterMs").is_none());
    file.set_modified(SystemTime::now() - Duration::from_secs(7 * 3600))
        .unwrap();
    assert_eq!(resumed.check_after_ms(), None);
}

#[test]
fn reminder_command_requires_an_explicit_version_not_download_instructions() {
    use super::Action;
    let valid = serde_json::from_value::<Action>(json!({"remindLater":"1.3.2"}));
    assert!(valid.is_ok(), "延后必须绑定正在显示的版本");
    for value in [
        json!("remindLater"),
        json!({"remindLater":null}),
        json!({"remindLater":{"url":"https://example.org/"}}),
        json!({"remindLater":"1.3.2", "install":true}),
    ] {
        assert!(serde_json::from_value::<Action>(value).is_err());
    }
}

#[test]
fn only_the_offered_version_can_be_deferred_and_the_deadline_survives_reopen() {
    use super::{storage::Store, Phase, Status};
    let root = tempfile::tempdir().unwrap();
    let store = Store::open(root.path()).unwrap();
    let offer = Status {
        phase: Phase::Downloading,
        version: Some("1.3.2".into()),
        ..Status::default()
    };
    for invalid in ["", "1.3.1", "https://example.org/", "../ready.json"] {
        assert!(offer.clone().remind_later(&store, invalid).is_err());
    }
    for phase in [
        Phase::Installed,
        Phase::RolledBack,
        Phase::Installing,
        Phase::Idle,
    ] {
        let other = Status {
            phase,
            ..offer.clone()
        };
        assert!(other.remind_later(&store, "1.3.2").is_err());
    }
    assert!(store.reminder().is_none());
    let before = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap();
    let receipt = offer
        .remind_later(&store, "1.3.2")
        .unwrap()
        .reminder
        .unwrap();
    let reopened = Store::open(root.path()).unwrap();
    let saved = reopened.reminder().unwrap();
    assert_eq!(saved.version, "1.3.2");
    assert_eq!(saved.until_ms, receipt.until_ms);
    assert!(saved.until_ms >= before.as_millis() as u64 + 21_600_000);
    assert!(reopened.enabled() && reopened.check_after_ms().is_none());
    let path = reopened.0.join("reminder.json");
    for record in [
        json!({"version":"1.3.2","untilMs":1}),
        json!({"version":"1.3.2","untilMs":u64::MAX}),
        json!({"version":"broken","untilMs":saved.until_ms}),
    ] {
        std::fs::write(&path, record.to_string()).unwrap();
        assert!(reopened.reminder().is_none());
    }
    for bytes in [b"{".to_vec(), vec![0; 257]] {
        std::fs::write(&path, bytes).unwrap();
        assert!(reopened.reminder().is_none());
    }
    assert!(reopened.enabled() && reopened.check_after_ms().is_none());
}

fn test_key() -> SigningKey {
    SigningKey::from_bytes(&rand::random())
}
fn policy(key: &SigningKey) -> Trust {
    Trust {
        package: "creatoros-official".into(),
        channel: "official".into(),
        identifier: "cloud.aitongban.creatoros".into(),
        target: "windows-x86_64".into(),
        current: "1.2.0".into(),
        endpoint: "https://creatoros.aitongban.cloud/updates/latest.json".into(),
        root: key.verifying_key().to_bytes(),
        updater_key: String::new(),
    }
}
fn payload() -> Value {
    json!({"schema":"creatoros-desktop-update/v1","packageRef":"creatoros-official","channelRef":"official",
        "appIdentifier":"cloud.aitongban.creatoros","target":"windows-x86_64","version":"1.3.1",
        "url":"https://creatoros.aitongban.cloud/updates/desktop/1.3.1/windows-x86_64-setup.exe",
        "sha256":"a".repeat(64),"size":32,"signature":"dGVzdA=="})
}
fn entry(key: &SigningKey, body: &Value) -> Value {
    let payload = serde_json::to_vec(body).unwrap();
    let msg = [b"creatoros-desktop-update/v1\0".as_slice(), &payload].concat();
    json!({"payload":B64.encode(&payload),"signature":B64.encode(key.sign(&msg).to_bytes())})
}
fn latest(key: &SigningKey, body: &Value) -> Value {
    json!({"version":body["version"], "desktop":{"schema":"creatoros-desktop-update/v1","platforms":{"windows-x86_64":entry(key,body)}}})
}

#[test]
fn signed_metadata_binds_package_target_origin_and_exact_file() {
    let key = test_key();
    let trust = policy(&key);
    assert!(matches!(
        trust.classify(&latest(&key, &payload())),
        Ok(Offer::Signed(_))
    ));
    for (field, value) in [
        ("channelRef",json!("partner")), ("packageRef",json!("foreign")),
        ("appIdentifier",json!("other.app")), ("target",json!("darwin-aarch64")),
        ("url",json!("http://creatoros.aitongban.cloud/updates/desktop/1.3.1/windows-x86_64-setup.exe")),
        ("url",json!("https://u:p@creatoros.aitongban.cloud/updates/desktop/1.3.1/windows-x86_64-setup.exe")),
        ("url",json!("https://bad.example/updates/desktop/1.3.1/windows-x86_64-setup.exe")),
        ("url",json!("https://creatoros.aitongban.cloud/updates/%2e%2e/desktop/1.3.1/windows-x86_64-setup.exe")),
        ("url",json!("https://creatoros.aitongban.cloud/updates/desktop/1.3.1/windows-x86_64-setup.exe?q=x")),
        ("size",json!(0)), ("size",json!(4_294_967_297_u64)), ("sha256",json!("bad")),
        ("signature",json!("")), ("extra",json!("shell")),
    ] {
        let mut bad = payload(); bad[field] = value;
        assert!(trust.classify(&latest(&key,&bad)).is_err(), "{field}");
    }
    assert!(policy(&test_key())
        .classify(&latest(&key, &payload()))
        .is_err());
    let mut wrong = latest(&key, &payload());
    wrong["version"] = json!("1.4.0");
    assert!(trust.classify(&wrong).is_err());
}
#[test]
fn version_only_is_manual_and_replay_never_installs() {
    let key = test_key();
    let trust = policy(&key);
    assert!(matches!(
        trust.classify(&json!({"version":"1.3.1","url":"http://bad.example"})),
        Ok(Offer::Manual(_))
    ));
    assert!(matches!(
        trust.classify(&json!({"version":"1.2.0"})),
        Ok(Offer::Current)
    ));
    assert!(matches!(
        trust.classify(&json!({"version":"1.1.0"})),
        Ok(Offer::Current)
    ));
    for v in ["1.3", "01.3.0", "../bad", "1.3.0+test", "1.3.0-alpha"] {
        assert!(trust.classify(&json!({"version":v})).is_err());
    }
    for v in ["1.2.0", "1.1.9"] {
        let mut old = payload();
        old["version"] = json!(v);
        assert!(!matches!(
            trust.classify(&latest(&key, &old)),
            Ok(Offer::Signed(_))
        ));
    }
}

fn cli_fixture() -> (Trust, Vec<u8>, Vec<u8>) {
    let f: Value = serde_json::from_str(include_str!(
        "../../../../docs/verification/t1499/fixtures/desktop-public.json"
    ))
    .unwrap();
    let mut trust = policy(&test_key());
    trust.root = B64
        .decode(f["root"].as_str().unwrap())
        .unwrap()
        .try_into()
        .unwrap();
    trust.updater_key = f["updaterKey"].as_str().unwrap().into();
    let data = f["content"].as_str().unwrap().as_bytes().to_vec();
    (trust, serde_json::to_vec(&f["latest"]).unwrap(), data)
}

#[test]
fn damaged_cache_exits_verification_during_cooldown() {
    check_invalid_cache(false);
}

#[test]
fn missing_cache_exits_verification_during_cooldown() {
    check_invalid_cache(true);
}

fn check_invalid_cache(missing: bool) {
    use super::{storage::Store, Phase, Status, Updates};
    use std::time::{Duration, SystemTime};

    let (trust, manifest, content) = cli_fixture();
    let dir = tempfile::tempdir().unwrap();
    let cache = Store::open(dir.path()).unwrap();
    let release = cache
        .stage(&trust, &manifest, &content[..], |_| Ok(()))
        .unwrap();
    let file = cache.package(&release);
    let reminder = cache.remind_later(&release.version).unwrap();
    cache.mark_check().unwrap();
    let clock = std::fs::OpenOptions::new()
        .write(true)
        .open(cache.0.join("checked"))
        .unwrap();
    clock
        .set_modified(SystemTime::now() - Duration::from_secs(5 * 3600))
        .unwrap();
    if missing {
        std::fs::remove_file(&file).unwrap();
    } else {
        let mut damaged = content.clone();
        damaged[0] ^= 1;
        std::fs::write(&file, damaged).unwrap();
    }
    let reopened = Store::open(dir.path()).unwrap();
    let mut visible = Status {
        enabled: true,
        supported: true,
        ..Status::default()
    };
    let mut seen = vec![];
    // 冷却时间只出现在命令回执，不会再发一次事件。切回窗口时读到的是最后发布的状态。
    for _ in 0..2 {
        let reply = Updates::local_check(&reopened, &trust, visible.clone(), |state| {
            seen.push(json!(state)["phase"].clone());
            visible = state;
        })
        .unwrap();
        assert!((3_590_000..=3_601_000).contains(&reply.check_after_ms.unwrap()));
        assert!(reply.phase == Phase::Idle);
        assert_eq!(json!(visible)["phase"], "idle", "missing={missing}");
        assert!(visible.check_after_ms.is_none() && visible.version.is_none());
    }
    assert_eq!(seen, ["verifying", "idle"]);
    assert!(reopened.ready(&trust).unwrap().is_none() && !file.exists());
    assert_eq!(reopened.reminder().unwrap().until_ms, reminder.until_ms);
    assert!(reopened.enabled());
    clock
        .set_modified(SystemTime::now() - Duration::from_secs(7 * 3600))
        .unwrap();
    assert!(Updates::local_check(&reopened, &trust, visible.clone(), |_| panic!()).is_none());
    reopened
        .stage(&trust, &manifest, &content[..], |_| Ok(()))
        .unwrap();
    let good = Updates::local_check(&reopened, &trust, visible, |s| {
        assert!(s.phase == Phase::Verifying);
    })
    .unwrap();
    assert!(good.phase == Phase::Ready && good.check_after_ms.is_none());
}

#[test]
fn tauri_and_node_signatures_survive_reopen_and_detect_modified_cache() {
    use super::storage::*;
    let (trust, manifest, content) = cli_fixture();
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    assert_eq!(store.check_after_ms(), None);
    store.mark_check().unwrap();
    assert!(store.check_after_ms().is_some());
    store.set_enabled(false).unwrap();
    assert!(!Store::open(dir.path()).unwrap().enabled());
    store.set_enabled(true).unwrap();
    assert_eq!(store.check_after_ms(), None);
    let mut received = 0;
    let r = store
        .stage(&trust, &manifest, &content[..], |n| {
            received = n;
            Ok(())
        })
        .unwrap();
    assert_eq!(received, r.size);
    let reopened = Store::open(dir.path()).unwrap();
    assert_eq!(reopened.verified(&trust).unwrap().version, "1.3.1");
    let path = reopened.package(&r);
    let mut damaged = content;
    damaged[0] ^= 1;
    std::fs::write(&path, damaged).unwrap();
    assert!(reopened.verified(&trust).is_err());
    reopened.clear_ready();
    assert!(!path.exists());
    assert!(reopened.ready(&trust).unwrap().is_none());
}

#[test]
fn interrupted_download_bad_key_and_trailing_bytes_never_replace_ready_version() {
    use super::storage::*;
    let (trust, manifest, bytes) = cli_fixture();
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    let mut extra = bytes.clone();
    extra.push(1);
    for bad in [&bytes[1..], &extra[..]] {
        assert!(store.stage(&trust, &manifest, bad, |_| Ok(())).is_err());
        assert!(store.ready(&trust).unwrap().is_none());
    }
    store
        .stage(&trust, &manifest, &bytes[..], |_| Ok(()))
        .unwrap();
    assert!(store
        .stage(&trust, &manifest, &bytes[..], |_| Err(CANCELLED))
        .is_err());
    let mut wrong = trust.clone();
    wrong.updater_key = "invalid".into();
    assert!(store
        .stage(&wrong, &manifest, &bytes[..], |_| Ok(()))
        .is_err());
    assert!(store.verified(&trust).is_ok());
}

#[test]
fn network_client_rejects_insecure_origins_without_issuing_a_request() {
    let (mut trust, _, _) = cli_fixture();
    let dir = tempfile::tempdir().unwrap();
    let store = super::storage::Store::open(dir.path()).unwrap();
    trust.endpoint = "http://127.0.0.1:1/fake".into();
    assert!(store
        .read_offer(&trust, &super::storage::client().unwrap())
        .is_err());
}

#[test]
fn only_the_main_window_at_the_current_sidecar_port_may_operate() {
    for (label, url, expected) in [
        ("main", "http://127.0.0.1:41414/settings", true),
        ("main", "http://127.0.0.1:41415/", false),
        ("secondary", "http://127.0.0.1:41414/", false),
        ("main", "http://user@127.0.0.1:41414/", false),
        ("main", "http://localhost:41414/", false),
        ("main", "https://127.0.0.1:41414/", false),
    ] {
        assert_eq!(
            super::is_own_window(label, &tauri::Url::parse(url).unwrap(), 41414),
            expected
        );
    }
}

#[cfg(any(target_os = "macos", windows))]
#[test]
#[ignore = "需要独立临时签名和平台原生制品，见 docs/verification/t1499/installer-smoke.mjs"]
fn native_installer_smoke() {
    use super::{install, storage::Store};
    use std::{fs, path::PathBuf, time::Duration};
    let fixtures =
        PathBuf::from(std::env::var_os("CREATOROS_TEST_UPDATE_DIR").expect("缺少本轮测试目录"));
    assert!(fixtures
        .file_name()
        .unwrap()
        .to_string_lossy()
        .starts_with("cos-1499-"));
    let meta: Value =
        serde_json::from_slice(&fs::read(fixtures.join("fixture.json")).unwrap()).unwrap();
    let mut trust = policy(&test_key());
    trust.target = meta["target"].as_str().unwrap().into();
    trust.root = B64
        .decode(meta["root"].as_str().unwrap())
        .unwrap()
        .try_into()
        .unwrap();
    trust.updater_key = meta["updaterKey"].as_str().unwrap().into();
    let manifest = serde_json::to_vec(&meta["latest"]).unwrap();
    let package = fixtures.join("bundle").join(if cfg!(windows) {
        "CreatorOS_1.3.1_x64-setup.exe"
    } else {
        "CreatorOS.app.tar.gz"
    });
    let original = fixtures.join(if cfg!(windows) { "old.exe" } else { "old" });
    for scenario in ["crash", "wrong", "tamper", "stalled", "progress", "pass"] {
        let should_update = matches!(scenario, "progress" | "pass");
        let scratch = tempfile::Builder::new()
            .prefix("跨屏 更新测试 ")
            .tempdir_in(&fixtures)
            .unwrap();
        let root = scratch.path();
        fs::write(root.join("test-only"), "isolated").unwrap();
        fs::write(root.join("behavior"), scenario).unwrap();
        let installation = root.join("安装 空格");
        fs::create_dir_all(&installation).unwrap();
        let exe = if cfg!(windows) {
            fs::write(installation.join("test-only-install"), "ok").unwrap();
            fs::write(installation.join("uninstall.exe"), b"test").unwrap();
            fs::write(installation.join("sidecar.tar.gz.sig"), b"test").unwrap();
            installation.join("CreatorOS.exe")
        } else {
            let app = installation.join("CreatorOS.app/Contents");
            fs::create_dir_all(app.join("MacOS")).unwrap();
            fs::write(app.join("Info.plist"), "old").unwrap();
            app.join("MacOS/CreatorOS")
        };
        fs::copy(&original, &exe).unwrap();
        let work = installation.join("我的作品.txt");
        fs::write(&work, "这是一份未改动的旧文件").unwrap();
        let store = Store::open(root).unwrap();
        let release = store
            .stage(&trust, &manifest, fs::File::open(&package).unwrap(), |_| {
                Ok(())
            })
            .unwrap();
        let id = format!("{:032x}", rand::random::<u128>());
        let session = store.0.join(format!("apply-{id}"));
        fs::create_dir(&session).unwrap();
        if scenario == "tamper" {
            let path = store.package(&release);
            let mut item = fs::read(&path).unwrap();
            item[0] ^= 1;
            fs::write(path, item).unwrap();
        }
        let result = install::apply(
            &store,
            &trust,
            &session,
            &id,
            &exe,
            &release,
            Duration::from_secs(2),
        );
        assert_eq!(result.is_ok(), should_update, "{scenario} {result:?}");
        assert_eq!(fs::read_to_string(&work).unwrap(), "这是一份未改动的旧文件");
        assert_eq!(
            fs::read(&exe).unwrap() == fs::read(&original).unwrap(),
            !should_update
        );
        if scenario != "tamper" {
            assert_eq!(
                fs::read_to_string(session.join("launched")).unwrap(),
                "1.3.1"
            );
        } else {
            assert!(!session.join("launched").exists());
        }
        if should_update {
            assert_eq!(
                fs::read_to_string(store.0.join("confirmed")).unwrap(),
                "1.3.1"
            );
            assert!(store.ready(&trust).unwrap().is_none());
        } else {
            assert!(!store.0.join("confirmed").exists());
        }
        println!(
            "安装验收 {scenario}：1.2.0 → {}，原文件一致",
            if result.is_ok() { "1.3.1" } else { "1.2.0" }
        );
    }
}

#[test]
fn rollback_only_suppresses_automatic_download_of_the_rejected_version() {
    use super::storage::*;
    let dir = tempfile::tempdir().unwrap();
    let cache = Store::open(dir.path()).unwrap();
    save(&cache.0.join(ROLLED_BACK), b"1.3.1").unwrap();
    assert!(cache.rejected("1.3.1"));
    assert!(!cache.rejected("1.3.2"));
    assert!(!cache.rejected("1.4.0"));
}

#[cfg(any(target_os = "macos", windows))]
#[test]
fn retired_helper_cleanup_never_removes_backup_or_other_files() {
    use super::{install::retire_finished, storage::*};
    use std::fs;
    let dir = tempfile::tempdir().unwrap();
    let cache = Store::open(dir.path()).unwrap();
    let owned = cache.0.join(format!("apply-{:032x}", 8));
    let active = cache.0.join(format!("apply-{:032x}", 9));
    let failed = cache.0.join(format!("apply-{:032x}", 10));
    let fake = cache.0.join("apply-a");
    let host = if cfg!(windows) {
        "upgrade-host.exe"
    } else {
        "upgrade-host"
    };
    for root in [&owned, &active, &failed, &fake] {
        fs::create_dir(root).unwrap();
        fs::write(root.join(host), b"test").unwrap();
        if *root != active {
            fs::write(root.join("finished"), b"1").unwrap();
        }
    }
    fs::create_dir(failed.join("previous")).unwrap();
    fs::write(failed.join("previous/backup"), b"backup").unwrap();
    retire_finished(&cache);
    assert!(!owned.exists());
    assert!(active.join(host).exists());
    assert!(fake.join(host).exists());
    assert!(failed.join("previous/backup").exists());
}

#[test]
#[ignore = "需要独立的临时 HTTPS 发行源，见 docs/verification/t1499/https-smoke.mjs"]
fn isolated_https_release_smoke() {
    use super::storage::*;
    let config = std::env::var_os("CREATOROS_TEST_HTTPS").expect("需要合成的 HTTPS 配置");
    let fixture: Value = serde_json::from_slice(&std::fs::read(config).unwrap()).unwrap();
    let (mut trust, _, bytes) = cli_fixture();
    trust.package = "cos-test".into();
    trust.channel = "partner-test".into();
    trust.identifier = "local.test.creatoros".into();
    trust.root = B64
        .decode(fixture["root"].as_str().unwrap())
        .unwrap()
        .try_into()
        .unwrap();
    let url = fixture["url"].as_str().unwrap();
    let certificate =
        reqwest::Certificate::from_pem(fixture["cert"].as_str().unwrap().as_bytes()).unwrap();
    let client = client_builder()
        .no_proxy()
        .add_root_certificate(certificate)
        .build()
        .unwrap();
    let temp = tempfile::tempdir().unwrap();
    let store = Store::open(temp.path()).unwrap();
    trust.endpoint = format!("{url}valid/latest.json");
    let untrusted = client_builder().no_proxy().build().unwrap();
    assert!(store.read_offer(&trust, &untrusted).is_err());
    let (offer, data) = store.read_offer(&trust, &client).unwrap();
    assert!(matches!(offer, Offer::Signed(_)));
    let mut received = Vec::new();
    let got = store
        .download(&trust, &client, &data, |n| {
            received.push(n);
            Ok(())
        })
        .unwrap();
    assert_eq!(got.notes.as_deref(), Some("升级说明仅以纯文本展示"));
    assert_eq!(received.last().copied(), Some(bytes.len() as u64));
    assert_eq!(std::fs::read(store.package(&got)).unwrap(), bytes);
    assert!(store
        .download(&trust, &client, &data, |_| Err(CANCELLED))
        .is_err());
    for mode in ["redirect", "error", "oversize"] {
        trust.endpoint = format!("{url}{mode}/latest.json");
        assert!(store.read_offer(&trust, &client).is_err(), "{mode}");
    }
    for mode in ["short", "long", "tamper"] {
        trust.endpoint = format!("{url}{mode}/latest.json");
        let (_, data) = store.read_offer(&trust, &client).unwrap();
        assert!(
            store.download(&trust, &client, &data, |_| Ok(())).is_err(),
            "{mode}"
        );
    }
    trust.endpoint = format!("{url}valid/latest.json");
    assert_eq!(
        Store::open(temp.path())
            .unwrap()
            .verified(&trust)
            .unwrap()
            .sha256,
        got.sha256
    );
    println!("已验 HTTPS、无凭据请求、双签名、取消、302、503、超长清单、截断、超长制品、篡改和原缓存重开");
}

#[test]
fn installation_requires_idle_reply_from_handshaken_local_service() {
    use std::{
        io::{BufRead, BufReader, Write},
        net::TcpListener,
    };
    for (status, result) in [
        (204, Ok(())),
        (409, Err(super::BUSY)),
        (302, Err(super::NOT_READY)),
        (500, Err(super::NOT_READY)),
    ] {
        let server = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = server.local_addr().unwrap().port();
        let probe = std::thread::spawn(move || super::check_idle(port, "readiness-fixture"));
        let (mut conn, _) = server.accept().unwrap();
        let mut request = BufReader::new(&conn).lines().map(|line| line.unwrap());
        assert_eq!(
            request.next().unwrap(),
            "POST /api/v1/local/update-readiness HTTP/1.1"
        );
        let headers: Vec<_> = request.take_while(|line| !line.is_empty()).collect();
        assert!(headers
            .iter()
            .any(|line| line.eq_ignore_ascii_case("x-creatoros-handshake: readiness-fixture")));
        write!(
            conn,
            "HTTP/1.1 {status} response\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"
        )
        .unwrap();
        assert_eq!(probe.join().unwrap(), result);
    }
}

#[path = "delta_tests.rs"]
mod incremental;
