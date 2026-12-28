use super::{backup_host, prepare, remove_readonly_host, restore_source, verify_cli};
use std::{fs, path::PathBuf};

const SHA: &str = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
const HOST: &str = "creatoros-server.exe";

struct Fixture {
    _root: tempfile::TempDir,
    install: PathBuf,
    sidecar: PathBuf,
    node: PathBuf,
    host: PathBuf,
    fallback: PathBuf,
}

impl Fixture {
    fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        let install = root.path().join("中文 安装目录");
        let sidecar = root.path().join("应用数据").join("sidecar");
        let cli = sidecar.join("cli");
        fs::create_dir(&install).unwrap();
        fs::create_dir_all(&cli).unwrap();
        let node = cli.join("node.exe");
        fs::write(&node, b"abc").unwrap();
        Self {
            _root: root,
            host: install.join(HOST),
            fallback: cli.join(HOST),
            install,
            sidecar,
            node,
        }
    }

    fn read_only_host(&self, bytes: &[u8]) -> fs::Permissions {
        fs::write(&self.host, bytes).unwrap();
        let original = self.host.metadata().unwrap().permissions();
        let mut permissions = original.clone();
        permissions.set_readonly(true);
        fs::set_permissions(&self.host, permissions).unwrap();
        original
    }
}

#[test]
fn only_an_unchanged_read_only_host_may_skip_restore() {
    let f = Fixture::new();
    let backup = tempfile::tempdir().unwrap();
    let saved = backup.path().join(HOST);
    let original = f.read_only_host(b"abc");
    assert!(backup_host(&f.install, backup.path()).unwrap());
    assert!(!saved.metadata().unwrap().permissions().readonly());
    assert!(restore_source(&f.install, backup.path()).unwrap().is_none());
    fs::write(&saved, b"abd").unwrap();
    assert!(restore_source(&f.install, backup.path()).is_err());
    assert_eq!(fs::read(&f.host).unwrap(), b"abc");
    fs::write(&saved, b"abc").unwrap();
    fs::set_permissions(&f.host, original).unwrap();
    assert!(restore_source(&f.install, backup.path()).unwrap().is_some());
    fs::remove_file(&f.host).unwrap();
    assert!(restore_source(&f.install, backup.path()).unwrap().is_some());
    assert!(!backup_host(&f.install, backup.path()).unwrap());
}

#[test]
fn rollback_and_uninstall_reject_linked_hosts_and_backups() {
    let f = Fixture::new();
    let backup = tempfile::tempdir().unwrap();
    let saved = backup.path().join(HOST);
    let original = f.read_only_host(b"abc");
    let alias = f._root.path().join("other.exe");
    fs::hard_link(&f.host, &alias).unwrap();
    assert!(backup_host(&f.install, backup.path()).is_err());
    fs::write(&saved, b"abc").unwrap();
    assert!(restore_source(&f.install, backup.path()).is_err());
    assert!(remove_readonly_host(&f.install, SHA).is_err());
    assert!(alias.metadata().unwrap().permissions().readonly());
    fs::set_permissions(&f.host, original).unwrap();
    fs::remove_file(&alias).unwrap();
    fs::hard_link(&saved, &alias).unwrap();
    let original = f.read_only_host(b"abc");
    assert!(restore_source(&f.install, backup.path()).is_err());
    fs::set_permissions(&f.host, original).unwrap();
}

#[test]
fn uninstall_only_removes_the_verified_read_only_host() {
    let f = Fixture::new();
    remove_readonly_host(&f.install, SHA).unwrap();
    fs::write(&f.host, b"abc").unwrap();
    remove_readonly_host(&f.install, SHA).unwrap();
    assert!(f.host.is_file());
    let original = f.read_only_host(b"abc");
    assert!(remove_readonly_host(&f.install, &"0".repeat(64)).is_err());
    assert!(remove_readonly_host(&f.install.join("../中文 安装目录"), SHA).is_err());
    assert!(f.host.metadata().unwrap().permissions().readonly());
    fs::set_permissions(&f.host, original).unwrap();
    f.read_only_host(b"abc");
    remove_readonly_host(&f.install, SHA).unwrap();
    assert!(!f.host.exists());
    assert_eq!(fs::read(&f.node).unwrap(), b"abc");
}

#[test]
fn cli_verification_is_read_only_and_does_not_leave_a_guard() {
    let f = Fixture::new();
    verify_cli(&f.sidecar, SHA).unwrap();
    assert!(!f.host.exists());
    assert!(!f.fallback.exists());
    fs::write(&f.node, b"bad").unwrap();
    assert!(verify_cli(&f.sidecar, SHA).is_err());
    fs::remove_file(&f.node).unwrap();
    assert!(verify_cli(&f.sidecar, SHA).is_err());
}

#[test]
fn install_materializes_an_independent_file_in_the_installation_root() {
    let f = Fixture::new();
    let guard = prepare(&f.install, &f.sidecar, SHA, false).unwrap();
    assert_eq!(guard.path(), f.host);
    assert!(guard.path().is_absolute());
    assert_eq!(fs::read(guard.path()).unwrap(), b"abc");
    drop(guard);
    fs::write(&f.node, b"modified").unwrap();
    assert_eq!(fs::read(&f.host).unwrap(), b"abc");
    assert!(!f.fallback.exists());
}

#[test]
fn staged_install_releases_its_tree_before_cache_migration() {
    let f = Fixture::new();
    let runtime = f.install.join("runtime-images");
    let staged = runtime.join(".staging").join("current");
    let current = runtime.join("current");
    fs::create_dir_all(&staged).unwrap();
    fs::rename(&f.sidecar, staged.join("sidecar")).unwrap();
    drop(prepare(&f.install, &staged.join("sidecar"), SHA, false).unwrap());
    fs::rename(&staged, &current).unwrap();
    fs::create_dir_all(f.sidecar.join("cli")).unwrap();
    fs::copy(current.join("sidecar/cli/node.exe"), &f.node).unwrap();
    fs::remove_dir_all(runtime).unwrap();
    let guard = prepare(&f.install, &f.sidecar, SHA, true).unwrap();
    assert_eq!(guard.path(), f.host);
    assert_eq!(fs::read(&f.host).unwrap(), b"abc");
}

#[test]
fn verify_the_tail_of_a_multi_buffer_file_before_publication() {
    let f = Fixture::new();
    let expected = "3906393794f65f3ce67995cc639367320caa7f1c8554e6f7f6603948e1fb3bbf";
    let mut bytes = vec![0xa5; 2 * 128 * 1024 + 3];
    fs::write(&f.node, &bytes).unwrap();
    drop(prepare(&f.install, &f.sidecar, expected, false).unwrap());
    assert_eq!(fs::read(&f.host).unwrap(), bytes);
    *bytes.last_mut().unwrap() = 0;
    fs::write(&f.node, &bytes).unwrap();
    assert!(prepare(&f.install, &f.sidecar, expected, true).is_err());
    assert_ne!(fs::read(&f.host).unwrap(), bytes);
}

#[test]
fn startup_recovers_a_missing_or_stale_host_without_leaving_staging_files() {
    let f = Fixture::new();
    for previous in [None, Some(b"old".as_slice()), Some(b"".as_slice())] {
        if let Some(bytes) = previous {
            fs::write(&f.host, bytes).unwrap();
        }
        let guard = prepare(&f.install, &f.sidecar, SHA, true).unwrap();
        assert_eq!(guard.path(), f.host);
        assert_eq!(fs::read(guard.path()).unwrap(), b"abc");
        assert_eq!(fs::read_dir(&f.install).unwrap().count(), 1);
        assert!(!f.fallback.exists());
    }
}

#[test]
fn matching_read_only_host_is_reused_but_the_cli_must_also_be_trusted() {
    let f = Fixture::new();
    let original = f.read_only_host(b"abc");
    for allow_fallback in [false, true] {
        let guard = prepare(&f.install, &f.sidecar, SHA, allow_fallback).unwrap();
        assert_eq!(guard.path(), f.host);
        assert!(f.host.metadata().unwrap().permissions().readonly());
    }
    fs::set_permissions(&f.host, original).unwrap();
    fs::write(&f.node, b"bad").unwrap();
    assert!(prepare(&f.install, &f.sidecar, SHA, true).is_err());
    fs::remove_file(&f.node).unwrap();
    assert!(prepare(&f.install, &f.sidecar, SHA, true).is_err());
    assert_eq!(fs::read(&f.host).unwrap(), b"abc");
    assert!(!f.fallback.exists());
}

#[test]
fn invalid_source_or_build_digest_never_replaces_existing_files() {
    let f = Fixture::new();
    fs::write(&f.host, b"old").unwrap();
    for expected in ["", "invalid", &"0".repeat(64), &"é".repeat(32)] {
        assert!(prepare(&f.install, &f.sidecar, expected, true).is_err());
    }
    fs::write(&f.node, b"").unwrap();
    let empty_sha = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
    assert!(prepare(&f.install, &f.sidecar, empty_sha, false).is_err());
    assert_eq!(fs::read(&f.host).unwrap(), b"old");
    assert_eq!(fs::read_dir(&f.install).unwrap().count(), 1);
    assert!(!f.fallback.exists());
}

#[test]
fn only_startup_may_recover_to_an_independent_verified_fallback() {
    let f = Fixture::new();
    let original = f.read_only_host(b"old");
    assert!(prepare(&f.install, &f.sidecar, SHA, false).is_err());
    assert!(!f.fallback.exists());
    for previous in [None, Some(b"old".as_slice()), Some(b"abc".as_slice())] {
        if let Some(bytes) = previous {
            fs::write(&f.fallback, bytes).unwrap();
        }
        let guard = prepare(&f.install, &f.sidecar, SHA, true).unwrap();
        assert_eq!(guard.path(), f.fallback);
        assert_eq!(fs::read(guard.path()).unwrap(), b"abc");
        assert_eq!(fs::read(&f.host).unwrap(), b"old");
    }
    fs::set_permissions(&f.host, original).unwrap();
    fs::write(&f.fallback, b"altered").unwrap();
    assert_eq!(fs::read(&f.node).unwrap(), b"abc");
}

#[test]
fn malformed_paths_and_non_files_cannot_redirect_repair() {
    let f = Fixture::new();
    assert!(prepare(".".as_ref(), &f.sidecar, SHA, true).is_err());
    assert!(prepare(&f.install.join("missing"), &f.sidecar, SHA, true).is_err());
    assert!(prepare(&f.install, &f.sidecar.join("cli/.."), SHA, true).is_err());
    fs::create_dir(&f.host).unwrap();
    assert!(prepare(&f.install, &f.sidecar, SHA, true).is_err());
    assert!(f.host.is_dir());
    assert!(!f.fallback.exists());
}

#[test]
fn reject_hard_links_even_if_the_content_matches() {
    for link in ["node", "host", "fallback"] {
        let f = Fixture::new();
        let original = f._root.path().join("other.exe");
        fs::write(&original, b"abc").unwrap();
        let permissions = match link {
            "node" => {
                fs::remove_file(&f.node).unwrap();
                fs::hard_link(&original, &f.node).unwrap();
                None
            }
            "host" => {
                fs::hard_link(&original, &f.host).unwrap();
                None
            }
            _ => {
                fs::hard_link(&original, &f.fallback).unwrap();
                Some(f.read_only_host(b"old"))
            }
        };
        assert!(
            prepare(&f.install, &f.sidecar, SHA, true).is_err(),
            "{link}"
        );
        assert_eq!(fs::read(&original).unwrap(), b"abc");
        if let Some(p) = permissions {
            fs::set_permissions(&f.host, p).unwrap();
        }
    }
}

#[cfg(unix)]
#[test]
fn reject_symbolic_links_at_every_controlled_path() {
    use std::os::unix::fs::symlink;
    for link in ["install", "sidecar", "cli", "node", "host", "fallback"] {
        let f = Fixture::new();
        fs::write(&f.host, b"abc").unwrap();
        let cli = f.sidecar.join("cli");
        let target = match link {
            "install" => &f.install,
            "sidecar" => &f.sidecar,
            "cli" => &cli,
            "node" => &f.node,
            "host" => &f.host,
            _ => {
                f.read_only_host(b"old");
                fs::write(&f.fallback, b"abc").unwrap();
                &f.fallback
            }
        };
        let real = f._root.path().join("elsewhere");
        fs::rename(target, &real).unwrap();
        symlink(&real, target).unwrap();
        assert!(
            prepare(&f.install, &f.sidecar, SHA, true).is_err(),
            "{link}"
        );
        assert!(target.is_symlink());
    }
}

#[cfg(windows)]
#[test]
fn verbatim_paths_allow_readers_and_deny_writers_and_deletion_until_spawn() {
    let f = Fixture::new();
    let install = f.install.canonicalize().unwrap();
    let sidecar = f.sidecar.canonicalize().unwrap();
    let guard = prepare(&install, &sidecar, SHA, true).unwrap();
    assert_eq!(guard.path(), install.join(HOST));
    for path in [&f.host, &f.node] {
        assert_eq!(fs::read(path).unwrap(), b"abc");
        assert!(fs::OpenOptions::new().write(true).open(path).is_err());
        assert!(fs::remove_file(path).is_err());
    }
    drop(guard);
    for path in [&f.host, &f.node] {
        fs::remove_file(path).unwrap();
    }
}
