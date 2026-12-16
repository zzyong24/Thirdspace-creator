use super::*;

#[test]
fn nsis_args_distinguish_restart_and_an_ordinary_quit() {
    assert_eq!(nsis_args(false), vec!["/P", "/UPDATE"]);
    assert_eq!(nsis_args(true), vec!["/P", "/R", "/UPDATE", "/ARGS"]);
}

#[test]
fn only_package_problems_discard_the_downloaded_update() {
    assert!(rejects_package(super::super::protocol::BAD_FILE));
    #[cfg(target_os = "macos")]
    {
        assert!(rejects_package(BAD_APP));
        assert!(!rejects_package(VERIFY_TIMEOUT));
    }
    assert!(!rejects_package(NO_SPACE));
    assert!(!rejects_package(INSTALL_FAILED));
    assert!(!rejects_package(super::super::CANCELLED));
    assert!(!rejects_package("安装更新还需释放至少 12 MB 空间。"));
}

#[cfg(target_os = "macos")]
#[test]
fn atomic_mac_swap_preserves_the_old_app_until_verification_succeeds() {
    use std::fs;
    let temp = tempfile::tempdir().unwrap();
    let current = temp.path().join("正在用.app");
    let next = temp.path().join("候选.app");
    for (dir, bytes) in [(&current, b"old"), (&next, b"new")] {
        fs::create_dir(dir).unwrap();
        fs::write(dir.join("version"), bytes).unwrap();
    }
    let read = |dir: &Path| fs::read(dir.join("version")).unwrap();
    assert!(exchange_verified(&current, &next, || Err("签名不符".into())).is_err());
    assert_eq!(read(&current), b"old");
    assert_eq!(read(&next), b"new");
    exchange_verified(&current, &next, || Ok(())).unwrap();
    assert_eq!(read(&current), b"new");
    assert_eq!(read(&next), b"old");
    assert!(exchange_verified(&current, &temp.path().join("absent"), || Ok(())).is_err());
    assert_eq!(read(&current), b"new");
}

#[cfg(target_os = "macos")]
fn package(entries: &[(&str, Option<&str>)]) -> File {
    let mut file = tempfile::tempfile().unwrap();
    let sink = flate2::write::GzEncoder::new(&mut file, flate2::Compression::fast());
    let mut writer = tar::Builder::new(sink);
    for (path, link) in entries {
        let mut h = tar::Header::new_gnu();
        h.set_mode(0o755);
        if let Some(target) = link {
            h.set_entry_type(tar::EntryType::Symlink);
            h.set_size(0);
            writer.append_link(&mut h, path, target).unwrap();
        } else {
            h.set_size(2);
            h.set_cksum();
            writer.append_data(&mut h, path, &b"ok"[..]).unwrap();
        }
    }
    writer.into_inner().unwrap().finish().unwrap();
    use std::io::Seek;
    file.rewind().unwrap();
    file
}

#[cfg(target_os = "macos")]
#[test]
fn staged_mac_bundle_is_bounded_and_cannot_write_siblings() {
    let tmp = tempfile::tempdir().unwrap();
    let pkg = package(&[
        ("Creator OS.app/Contents/Info.plist", None),
        ("Creator OS.app/Contents/MacOS/CreatorOS", None),
    ]);
    let cancelled = AtomicBool::new(true);
    let small = package(&[("Creator OS.app/Contents/Info.plist", None)]);
    assert_eq!(
        stage_bundle(small, tmp.path(), &cancelled).unwrap_err(),
        super::super::CANCELLED
    );
    assert_eq!(tmp.path().read_dir().unwrap().count(), 0);
    let extracted = stage_bundle(pkg, tmp.path(), &AtomicBool::new(false)).unwrap();
    assert_eq!(
        std::fs::read(extracted.join("Contents/Info.plist")).unwrap(),
        b"ok"
    );
    for files in [
        vec![("other.bin", None)],
        vec![("first.app/a", None), ("second.app/a", None)],
        vec![("first.app/a", None), ("first.app/a", None)],
        vec![("first.app/link", Some("../../outside"))],
        vec![("first.app/link", Some("/Applications"))],
    ] {
        let dest = tempfile::tempdir().unwrap();
        assert!(stage_bundle(package(&files), dest.path(), &AtomicBool::new(false)).is_err());
    }
}

#[cfg(target_os = "macos")]
#[test]
fn a_failed_restore_requires_repair_and_cannot_restart_the_rejected_app() {
    use std::fs;
    let temp = tempfile::tempdir().unwrap();
    let current = temp.path().join("current.app");
    let next = temp.path().join("next.app");
    let kept = temp.path().join("kept.app");
    fs::create_dir(&current).unwrap();
    fs::create_dir(&next).unwrap();
    let result = exchange_verified(&current, &next, || {
        // 仅移动测试目录，制造校验后无法原地恢复旧包的情形。
        fs::rename(&next, &kept).unwrap();
        Err("校验失败".into())
    });
    assert!(matches!(result, Err(ApplyError::Repair(_))));
    assert!(kept.exists());
}

#[cfg(target_os = "macos")]
#[test]
fn mac_bundle_checks_local_signature_version_and_resources_without_launching() {
    use std::fs;
    let root = tempfile::tempdir().unwrap();
    let app = root.path().join("Fixture.app");
    let contents = app.join("Contents");
    let resources = contents.join("Resources");
    fs::create_dir_all(&resources).unwrap();
    fs::create_dir_all(contents.join("MacOS")).unwrap();
    fs::copy("/usr/bin/true", contents.join("MacOS/Fixture")).unwrap();
    let info = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>{}</string>
<key>CFBundleExecutable</key><string>Fixture</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>1.2.3</string>
<key>CFBundleVersion</key><string>1</string>
</dict></plist>"#,
        env!("CREATOROS_BUILTIN_APP_IDENTIFIER")
    );
    fs::write(contents.join("Info.plist"), info).unwrap();
    fs::write(resources.join("sidecar.tar.gz"), b"test").unwrap();
    fs::write(resources.join("sidecar.tar.gz.sig"), b"fixture").unwrap();
    let sign = Command::new("/usr/bin/codesign")
        .args(["--force", "--sign", "-", "--timestamp=none"])
        .arg(&app)
        .output()
        .unwrap();
    assert!(
        sign.status.success(),
        "{}",
        String::from_utf8_lossy(&sign.stderr)
    );
    let active = AtomicBool::new(false);
    check_bundle(&app, "1.2.3", &active).unwrap();
    assert!(check_bundle(&app, "1.2.4", &active).is_err());
    assert_eq!(
        check_bundle(&app, "1.2.3", &AtomicBool::new(true)).unwrap_err(),
        super::super::CANCELLED
    );
    fs::write(resources.join("sidecar.tar.gz"), b"tampered").unwrap();
    assert!(check_bundle(&app, "1.2.3", &active).is_err());
    fs::remove_file(resources.join("sidecar.tar.gz.sig")).unwrap();
    assert!(check_bundle(&app, "1.2.3", &active).is_err());
}
