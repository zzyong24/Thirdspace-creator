// 独立测试程序。不会访问生产配置、工作区、系统凭据或任何网络。
#![cfg_attr(windows, windows_subsystem = "windows")]
use std::{env, fs, path::PathBuf, time::Duration};
fn main() {
    let exe = env::current_exe().unwrap();
    let root = exe
        .ancestors()
        .find(|p| p.join("test-only").is_file())
        .unwrap();
    let version = env!("COS_TRIAL_VERSION");
    let id = env::var("CREATOROS_UPDATE_TRIAL").unwrap();
    assert!(id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit()));
    let session: PathBuf = root.join("desktop-update-v1").join(format!("apply-{id}"));
    fs::write(session.join("launched"), version).unwrap();
    match fs::read_to_string(root.join("behavior")).unwrap().as_str() {
        "crash" => std::process::exit(43),
        "wrong" => fs::write(session.join("interactive"), "0.1.0").unwrap(),
        "progress" | "stalled" => {
            let slow = fs::read_to_string(root.join("behavior")).unwrap() == "progress";
            for n in 1..=5u64 {
                std::thread::sleep(Duration::from_millis(600));
                fs::write(
                    session.join("progress"),
                    if slow { n } else { 0 }.to_le_bytes(),
                )
                .unwrap();
            }
            fs::write(session.join("interactive"), version).unwrap();
        }
        "pass" => fs::write(session.join("interactive"), version).unwrap(),
        _ => std::process::exit(44),
    }
    std::thread::sleep(Duration::from_secs(3));
}
