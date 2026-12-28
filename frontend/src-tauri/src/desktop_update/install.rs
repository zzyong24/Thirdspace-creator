//! 独立的升级进程。仅从原进程的匿名管道接收本次安装的上下文。
//! 原进程完成正常退出才提交。新程序需要通过资源校验、首页与交互检查。
use super::manifest::{Result, Trust, DISK, INVALID};
use super::storage::{limited, save, Store, CONFIRMED, ROLLED_BACK};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File},
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    thread,
    time::{Duration, Instant},
};

#[cfg(target_os = "macos")]
#[path = "install_mac.rs"]
mod platform;
#[cfg(windows)]
#[path = "install_windows.rs"]
mod platform;
const MODE: &str = "--creatoros-apply-verified-update";
const TRIAL: &str = "CREATOROS_UPDATE_TRIAL";
const RESTART_FAILED: &str = "更新进程未能启动，可稍后重试或前往下载页。";
const AGENT: &str = if cfg!(windows) {
    "upgrade-host.exe"
} else {
    "upgrade-host"
};
const WAIT_FOR_STARTUP: Duration = super::super::STARTUP_IDLE_TIMEOUT;

// 只有升级试运行会设置这个地址。计数来自已复制/解压的文件或已完成的启动阶段，
// 不接受控制台日志、定时器或网络字节作为续期信号。
static PROGRESS: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();

pub(crate) fn track_startup(app: &tauri::AppHandle) {
    let Some(id) = std::env::var_os(TRIAL) else {
        return;
    };
    let Some(dir) = super::store(app)
        .ok()
        .and_then(|cache| agent_dir(&cache, id.to_str()?).ok())
        .filter(|dir| dir.is_dir())
    else {
        return;
    };
    let _ = PROGRESS.set(dir.join("progress"));
}

pub(crate) fn progressed() {
    use std::sync::atomic::{AtomicU64, Ordering};
    static COUNT: AtomicU64 = AtomicU64::new(0);
    if let Some(path) = PROGRESS.get() {
        let count = COUNT.fetch_add(1, Ordering::Relaxed) + 1;
        let _ = save(path, &count.to_le_bytes());
    }
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Order {
    executable: PathBuf,
    hash: String,
}

pub(super) struct Handoff(ChildStdin);
impl Handoff {
    // 没有这一个字节，取消退出、进程崩溃或管道关闭都不会触发安装。
    pub fn commit(mut self) {
        let _ = self.0.write_all(b"!");
    }
}
fn agent_dir(store: &Store, id: &str) -> Result<PathBuf> {
    if id.len() != 32 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(INVALID);
    }
    Ok(store.0.join(format!("apply-{id}")))
}
pub(super) fn confirm(store: &Store, version: &str) -> Result<()> {
    let Some(id) = std::env::var_os(TRIAL) else {
        return Ok(());
    };
    let dir = agent_dir(store, id.to_str().ok_or(INVALID)?)?;
    if dir.is_dir() {
        save(&dir.join("interactive"), version.as_bytes())?;
    }
    Ok(())
}
fn build_digest(path: &Path) -> Result<[u8; 32]> {
    use sha2::{Digest, Sha256};
    let mut hash = Sha256::new();
    let mut file = File::open(path).map_err(|_| DISK)?;
    std::io::copy(&mut file, &mut hash).map_err(|_| DISK)?;
    Ok(hash.finalize().into())
}

#[cfg(target_os = "macos")]
fn prepare_agent(executable: &Path, _: &Path) -> Result<PathBuf> {
    // Developer ID 签名覆盖应用内的 Info.plist。单独复制二进制会被系统拒绝。
    // 同一程序从原 .app 进入升级模式，工作目录仍是本次独占的交接目录。
    Ok(executable.to_owned())
}

#[cfg(windows)]
fn prepare_agent(executable: &Path, dir: &Path) -> Result<PathBuf> {
    // Windows 需要释放安装目录内的程序文件锁。
    let agent = dir.join(AGENT);
    fs::copy(executable, &agent).map_err(|_| DISK)?;
    if build_digest(executable)? != build_digest(&agent)? {
        return Err(INVALID);
    }
    Ok(agent)
}

// 所有目录和操作参数由壳自身决定，调用方不能提供安装路径、下载地址或命令。
pub(super) fn prepare(store: &Store, trust: &Trust, expected_digest: &str) -> Result<Handoff> {
    let release = store.verified(trust)?;
    if release.sha256 != expected_digest {
        return Err(INVALID);
    }
    let executable = std::env::current_exe().map_err(|_| DISK)?;
    platform::preflight(&executable, release.size)?;
    let id = format!("{:032x}", rand::random::<u128>());
    let dir = agent_dir(store, &id)?;
    fs::create_dir(&dir).map_err(|_| DISK)?;
    let result = (|| {
        let agent = prepare_agent(&executable, &dir)?;
        let mut child = Command::new(&agent)
            .arg(MODE)
            .current_dir(&dir)
            .env_remove(TRIAL)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| RESTART_FAILED)?;
        let mut pipe = child.stdin.take().ok_or(RESTART_FAILED)?;
        let order = Order {
            executable,
            hash: release.sha256,
        };
        serde_json::to_writer(&mut pipe, &order).map_err(|_| RESTART_FAILED)?;
        pipe.write_all(b"\n").map_err(|_| RESTART_FAILED)?;
        let started = Instant::now();
        while started.elapsed() < Duration::from_secs(30) {
            if child.try_wait().map_err(|_| RESTART_FAILED)?.is_some() {
                return Err(RESTART_FAILED);
            }
            if dir.join("listening").is_file() {
                return Ok(Handoff(pipe));
            }
            thread::sleep(Duration::from_millis(80));
        }
        Err(RESTART_FAILED)
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(&dir);
    }
    result
}

pub(crate) fn enter_if_helper() {
    if std::env::args_os().nth(1).as_deref() != Some(std::ffi::OsStr::new(MODE)) {
        return;
    }
    let result = run();
    std::process::exit(if result.is_ok() { 0 } else { 42 });
}

// Windows 运行中的可执行文件不能删除。下一次启动只回收已结束的本应用助手，
// 不递归删除目录，失败现场、备份、未识别文件和活跃进程均保留。
pub(super) fn retire_finished(store: &Store) {
    let Ok(entries) = fs::read_dir(&store.0) else {
        return;
    };
    for item in entries.flatten() {
        let name = item.file_name();
        let Some(id) = name.to_str().and_then(|s| s.strip_prefix("apply-")) else {
            continue;
        };
        let Ok(dir) = agent_dir(store, id) else {
            continue;
        };
        if !item.file_type().is_ok_and(|ty| ty.is_dir())
            || !limited(&dir.join("finished"), 1).is_ok_and(|v| v == b"1")
            || dir.join("previous").try_exists().unwrap_or(true)
        {
            continue;
        }
        let helper = dir.join(AGENT);
        if helper.exists() && fs::remove_file(helper).is_err() {
            continue;
        }
        let _ = fs::remove_file(dir.join("finished"));
        let _ = fs::remove_dir(dir);
    }
}

fn run() -> Result<()> {
    use std::io::Read;
    let trust = Trust::compiled()?;
    let me = std::env::current_exe().map_err(|_| DISK)?;
    #[cfg(target_os = "macos")]
    let session = std::env::current_dir().map_err(|_| DISK)?;
    #[cfg(target_os = "macos")]
    let dir = session.as_path();
    #[cfg(windows)]
    let dir = me.parent().ok_or(INVALID)?;
    let base = dir.parent().ok_or(INVALID)?;
    let id = dir
        .file_name()
        .and_then(|n| n.to_str())
        .and_then(|n| n.strip_prefix("apply-"))
        .ok_or(INVALID)?;
    let store = Store(base.into());
    if base.file_name().and_then(|n| n.to_str()) != Some("desktop-update-v1")
        || agent_dir(&store, id)? != dir
    {
        return Err(INVALID);
    }
    #[cfg(windows)]
    if dir.join(AGENT) != me {
        return Err(INVALID);
    }
    #[cfg(target_os = "macos")]
    platform::validate_session(
        dir,
        &dirs::data_local_dir().ok_or(DISK)?.join(&trust.identifier),
    )?;
    let mut input = BufReader::new(std::io::stdin().take(32_768));
    let mut line = String::new();
    input.read_line(&mut line).map_err(|_| INVALID)?;
    let order: Order = serde_json::from_str(&line).map_err(|_| INVALID)?;
    let exe = &order.executable;
    if !exe.is_absolute() || exe.starts_with(base) {
        return Err(INVALID);
    }
    #[cfg(target_os = "macos")]
    if exe != &me {
        return Err(INVALID);
    }
    // 固定交接时的原版身份。Mac 换包后原路径可能已指向新版，不能拿路径和自身比较。
    let original = build_digest(&me)?;
    #[cfg(windows)]
    if build_digest(exe)? != original {
        return Err(INVALID);
    }
    let release = store.ready(&trust)?.ok_or(INVALID)?;
    if order.hash != release.sha256 {
        return Err(INVALID);
    }
    platform::preflight(exe, release.size)?;
    save(&dir.join("listening"), b"1")?;
    let mut byte = [0u8];
    if input.read_exact(&mut byte).is_err() || byte != *b"!" {
        finish_helper(dir);
        return Err(INVALID);
    }
    // 此处开始旧壳已走完正常退出路径，任何失败都必须尝试恢复原程序。
    let result = apply(&store, &trust, dir, id, exe, &release, WAIT_FOR_STARTUP);
    if result.is_err() {
        // 不让自动检查再次拉起失败版本。保留用户主动检查和重新下载入口。
        store.clear_ready();
        if build_digest(exe).is_ok_and(|digest| digest == original) {
            let _ = save(&store.0.join(ROLLED_BACK), release.version.as_bytes());
            let _ = launch(exe, None);
        }
    }
    finish_helper(dir);
    result
}

fn finish_helper(dir: &Path) {
    let _ = fs::remove_file(dir.join("listening"));
    let _ = fs::remove_file(dir.join("interactive"));
    let _ = fs::remove_file(dir.join("progress"));
    #[cfg(windows)]
    if fs::remove_file(dir.join(AGENT)).is_err() {
        let _ = save(&dir.join("finished"), b"1");
    }
    let _ = fs::remove_dir(dir);
}

#[cfg(all(test, target_os = "macos"))]
#[test]
fn mac_helper_cleanup_preserves_installed_binary() {
    let root = tempfile::tempdir().unwrap();
    let exe = root.path().join("CreatorOS.app/Contents/MacOS/CreatorOS");
    fs::create_dir_all(exe.parent().unwrap()).unwrap();
    fs::write(&exe, b"installed").unwrap();
    let dir = root.path().join(format!("apply-{:032x}", 3));
    fs::create_dir(&dir).unwrap();
    fs::write(dir.join("listening"), b"1").unwrap();
    let agent = prepare_agent(&exe, &dir).unwrap();
    assert_eq!(agent, exe);
    assert!(!dir.join(AGENT).exists());
    finish_helper(&dir);
    assert!(!dir.exists());
    assert_eq!(fs::read(exe).as_deref().ok(), Some(&b"installed"[..]));
}

fn launch(exe: &Path, id: Option<&str>) -> Result<Child> {
    let mut command = Command::new(exe);
    command
        .current_dir(exe.parent().ok_or(INVALID)?)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .env_remove(TRIAL);
    if let Some(id) = id {
        command.env(TRIAL, id);
    }
    command.spawn().map_err(|_| RESTART_FAILED)
}

// 只有本次刚启动的候选子进程会被监测。崩溃、卡在启动页或超时均不能算安装成功。
fn healthy(mut child: Child, marker: &Path, version: &str, timeout: Duration) -> bool {
    let started = Instant::now();
    let progress_path = marker.with_file_name("progress");
    let mut last_progress = started;
    let mut observed = 0;
    let mut next_poll = started;
    loop {
        if !matches!(child.try_wait(), Ok(None)) {
            return false;
        }
        if limited(marker, 128).is_ok_and(|value| value == version.as_bytes()) {
            return true;
        }
        let now = Instant::now();
        if now >= next_poll {
            let step = limited(&progress_path, 8)
                .ok()
                .and_then(|bytes| bytes.try_into().ok())
                .map(u64::from_le_bytes)
                .unwrap_or_default();
            if step > observed {
                observed = step;
                last_progress = now;
            }
            next_poll = now + Duration::from_secs(1);
        }
        if super::super::startup_watchdog_elapsed(
            now.duration_since(started),
            now.duration_since(last_progress),
            timeout,
            super::super::STARTUP_MAX_TIMEOUT,
        ) {
            break;
        }
        thread::sleep(Duration::from_millis(200));
    }
    let _ = child.kill();
    let _ = child.wait();
    false
}

pub(super) fn apply(
    store: &Store,
    trust: &Trust,
    dir: &Path,
    id: &str,
    exe: &Path,
    release: &super::manifest::Release,
    timeout: Duration,
) -> Result<()> {
    use std::io::{Seek, SeekFrom};
    let mut file = store.open_package(release)?;
    trust.verify_stream(release, &mut file, std::io::sink(), |_| Ok(()))?;
    file.seek(SeekFrom::Start(0)).map_err(|_| DISK)?;
    #[cfg(windows)]
    let mut transaction = platform::Transaction::prepare(exe, file, dir, trust, release)?;
    #[cfg(target_os = "macos")]
    let mut transaction = platform::Transaction::prepare(exe, file, dir)?;
    let confirmed = transaction
        .activate()
        .and_then(|_| launch(exe, Some(id)))
        .is_ok_and(|child| healthy(child, &dir.join("interactive"), &release.version, timeout));
    if !confirmed {
        transaction.rollback()?;
        return Err(RESTART_FAILED);
    }
    transaction.finish();
    // 健康确认成功后再清缓存。写回据失败不能反过来撤销已健康运行的新客户端。
    let _ = save(&store.0.join(CONFIRMED), release.version.as_bytes());
    let _ = store.remove(ROLLED_BACK);
    store.clear_ready();
    Ok(())
}

#[cfg(test)]
#[test]
#[ignore = "本机完整发行物的离线验签与预备检查，见 docs/verification/t1499/package-smoke.mjs"]
fn isolated_full_package() {
    use base64::{engine::general_purpose::STANDARD as B64, Engine};
    use serde_json::Value;
    let folder = PathBuf::from(std::env::var_os("CREATOROS_TEST_PACKAGE").expect("需要独立验收包"));
    assert!(folder
        .file_name()
        .unwrap()
        .to_string_lossy()
        .starts_with("cos-1499-full-"));
    let cfg: Value =
        serde_json::from_slice(&limited(&folder.join("local-fixture.json"), 65536).unwrap())
            .unwrap();
    let trust = Trust {
        target: cfg["target"].as_str().unwrap().into(),
        current: "1.1.9".into(),
        root: B64
            .decode(cfg["root"].as_str().unwrap())
            .unwrap()
            .try_into()
            .unwrap(),
        updater_key: cfg["updaterKey"].as_str().unwrap().into(),
        package: "creatoros-official".into(),
        channel: "official".into(),
        identifier: "cloud.aitongban.creatoros".into(),
        endpoint: "https://creatoros.aitongban.cloud/updates/latest.json".into(),
    };
    let temp = tempfile::tempdir_in(&folder).unwrap();
    let store = Store::open(temp.path()).unwrap();
    let manifest = limited(&folder.join("isolated/latest.json"), 65536).unwrap();
    let release = trust.signed(&manifest).unwrap();
    let input = folder.join("isolated").join(
        release
            .url
            .strip_prefix("https://creatoros.aitongban.cloud/updates/")
            .unwrap(),
    );
    let started = Instant::now();
    store
        .stage(&trust, &manifest, File::open(input).unwrap(), |_| Ok(()))
        .unwrap();
    println!(
        "完整更新制品 {} {} 字节，双签名和流式落盘耗时 {:?}",
        release.version,
        release.size,
        started.elapsed()
    );
    let dir = temp.path().join("回退 验收");
    fs::create_dir(&dir).unwrap();
    let session = tempfile::tempdir_in(temp.path()).unwrap();
    #[cfg(target_os = "macos")]
    let exe = {
        let root = dir.join("CreatorOS.app/Contents");
        fs::create_dir_all(root.join("MacOS")).unwrap();
        fs::write(root.join("Info.plist"), b"old").unwrap();
        root.join("MacOS/CreatorOS")
    };
    #[cfg(windows)]
    let exe = {
        for name in ["uninstall.exe", "sidecar.tar.gz.sig"] {
            fs::write(dir.join(name), b"old").unwrap();
        }
        dir.join("CreatorOS.exe")
    };
    fs::write(&exe, b"old").unwrap();
    fs::write(dir.join("用户内容.txt"), b"unchanged").unwrap();
    platform::preflight(&exe, release.size).unwrap();
    let file = store.open_package(&release).unwrap();
    #[cfg(target_os = "macos")]
    {
        let mut swap = platform::Transaction::prepare(&exe, file, session.path()).unwrap();
        swap.activate().unwrap();
        assert!(exe.metadata().unwrap().len() > 1024 * 1024);
        assert!(dir
            .join("CreatorOS.app/Contents/Resources/sidecar.tar.gz.sig")
            .is_file());
        swap.rollback().unwrap();
        println!("完整 .app 解包、代码签名、临时切换与还原通过");
    }
    #[cfg(windows)]
    {
        let tx =
            platform::Transaction::prepare(&exe, file, session.path(), &trust, &release).unwrap();
        assert_eq!(
            fs::metadata(session.path().join("setup.exe"))
                .unwrap()
                .len(),
            release.size
        );
        // 真正的安装器会写注册表，故仅用它验证预备和备份，执行路径由独立 NSIS 样例负责。
        fs::write(&exe, b"new").unwrap();
        tx.rollback().unwrap();
        println!("完整 NSIS 重验、备份和还原通过");
    }
    assert_eq!(fs::read(&exe).unwrap(), b"old");
    assert_eq!(fs::read(dir.join("用户内容.txt")).unwrap(), b"unchanged");
}
