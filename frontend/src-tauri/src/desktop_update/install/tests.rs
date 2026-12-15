use super::*;

#[test]
fn nsis_args_distinguish_restart_and_an_ordinary_quit() {
    assert_eq!(nsis_args(false), vec!["/P", "/UPDATE"]);
    assert_eq!(nsis_args(true), vec!["/P", "/R", "/UPDATE", "/ARGS"]);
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
    let extracted = stage_bundle(pkg, tmp.path()).unwrap();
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
        assert!(stage_bundle(package(&files), dest.path()).is_err());
    }
}
