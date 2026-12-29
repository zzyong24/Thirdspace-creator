// 独立原生验收程序。只装入提醒、签名校验和本次专用存储，不接入许可或安装命令。
#![allow(dead_code)]
#![cfg_attr(windows, windows_subsystem = "windows")]

include!("root.rs");

mod desktop_update {
    mod delta;
    mod manifest;
    mod protocol;
    mod storage;

    use manifest::{Offer, Trust};
    use protocol::{Action, Phase, Status};
    use serde_json::{json, Value};
    use std::{fs, path::PathBuf, sync::Mutex};
    use storage::Store;
    use tauri::{AppHandle, Emitter, Manager, WebviewWindowBuilder};

    const MANIFEST: &[u8] = include_bytes!("latest.json");

    struct Probe {
        cache: Store,
        current: Mutex<Status>,
        windows_package: Option<PathBuf>,
        report: PathBuf,
        events: Mutex<Vec<Value>>,
    }

    impl Probe {
        fn publish(&self, app: &AppHandle, mut next: Status) -> Status {
            next.enabled = self.cache.enabled();
            next.supported = true;
            *self.current.lock().unwrap() = next.clone();
            app.emit_to("main", "creatoros://desktop-update", &next)
                .unwrap();
            next
        }

        fn check(&self, app: &AppHandle, action: Action) -> manifest::Result<Status> {
            let trust = Trust::compiled()?;
            self.events.lock().unwrap().push(json!(match action {
                Action::Interactive => "interactive",
                Action::Automatic => "automatic",
                Action::Check => "check",
                Action::Download => "download",
                Action::RemindLater(_) => "later",
                Action::Install => "blocked-install",
                _ => return Err("验收窗口不提供安装或授权操作"),
            }));
            match action {
                Action::Install => return Err("验收窗口不提供安装操作"),
                Action::Interactive => {
                    let mut state = self.current.lock().unwrap().clone();
                    state.reminder = self.cache.reminder();
                    return Ok(state);
                }
                Action::RemindLater(version) => {
                    let snapshot = self.current.lock().unwrap().clone();
                    return snapshot.remind_later(&self.cache, &version);
                }
                _ => {}
            }
            let doc = serde_json::from_slice(MANIFEST).map_err(|_| manifest::INVALID)?;
            match trust.classify(&doc)? {
                Offer::Manual(v) => Ok(self.publish(app, Status::manual(v, MANIFEST))),
                Offer::Signed(release) => {
                    if action == Action::Check {
                        return Ok(
                            self.publish(app, Status::from_release(Phase::Available, &release))
                        );
                    }
                    if self.cache.ready(&trust)?.is_some() {
                        let ready = self.cache.verified(&trust)?;
                        return Ok(self.publish(app, Status::from_release(Phase::Ready, &ready)));
                    }
                    let path = self
                        .windows_package
                        .as_ref()
                        .ok_or("缺少已签名的发行制品")?;
                    let mut state = Status::from_release(Phase::Downloading, &release);
                    let mut step = 0;
                    self.publish(app, state.clone());
                    // 同一个发行包由本地文件提供，验收不重复向公网请求近 1 GB 的内容。
                    let ready = self.cache.stage(
                        &trust,
                        MANIFEST,
                        fs::File::open(path).map_err(|_| manifest::DISK)?,
                        |bytes| {
                            let n = bytes * 10 / release.size;
                            if n > step {
                                step = n;
                                state.downloaded = bytes;
                                if bytes == release.size {
                                    state.phase = Phase::Verifying;
                                }
                                self.publish(app, state.clone());
                            }
                            Ok(())
                        },
                    )?;
                    Ok(self.publish(app, Status::from_release(Phase::Ready, &ready)))
                }
                Offer::Current => Err("未发现比基准更新的版本"),
            }
        }
    }

    #[tauri::command]
    async fn desktop_update(app: AppHandle, action: Action) -> Result<Status, String> {
        tauri::async_runtime::spawn_blocking(move || app.state::<Probe>().check(&app, action))
            .await
            .map_err(|_| "更新检查未结束".to_string())?
            .map_err(str::to_owned)
    }

    #[tauri::command]
    fn persisted(app: AppHandle) -> bool {
        app.state::<Probe>().cache.reminder().is_some()
    }

    #[tauri::command]
    fn complete(app: AppHandle, result: Value) {
        let probe = app.state::<Probe>();
        let recorded = probe.cache.reminder();
        let status = probe.current.lock().unwrap().clone();
        let summary = json!({
            "platform": std::env::consts::OS, "arch": std::env::consts::ARCH,
            "runtime": tauri::webview_version().unwrap(),
            "observedMs": std::time::SystemTime::UNIX_EPOCH.elapsed().unwrap().as_millis(),
            "phase":status.phase, "version":status.version, "bytes":status.total,
            "reminder":recorded, "actions":*probe.events.lock().unwrap(), "view":result,
        });
        let mut file = fs::File::create_new(&probe.report).unwrap();
        serde_json::to_writer_pretty(&mut file, &summary).unwrap();
        file.sync_all().unwrap();
        app.exit(if result.get("failure").is_some() {
            2
        } else {
            0
        });
    }

    pub fn run() {
        let mut args = std::env::args_os().skip(1);
        let root = PathBuf::from(args.next().unwrap());
        let viewport = args.next().unwrap().into_string().unwrap();
        let mode = args.next().unwrap().into_string().unwrap();
        assert!(matches!(mode.as_str(), "first" | "reopen"));
        let (w, h) = match viewport.as_str() {
            "normal" => (1440., 900.),
            "small" => (800., 600.),
            _ => panic!(),
        };
        let cache = Store::open(&root).unwrap();
        let probe = Probe {
            current: Mutex::new(Status {
                supported: true,
                enabled: cache.enabled(),
                ..Status::default()
            }),
            windows_package: args.next().map(PathBuf::from),
            report: root.join(format!("{mode}.json")),
            cache,
            events: Mutex::new(Vec::new()),
        };
        tauri::Builder::default()
            .manage(probe)
            .invoke_handler(tauri::generate_handler![
                desktop_update,
                persisted,
                complete
            ])
            .setup(move |app| {
                #[cfg(target_os = "macos")]
                app.set_activation_policy(tauri::ActivationPolicy::Accessory);
                let url = format!("index.html?mode={mode}&size={viewport}");
                // 受控桌面可能比目标视口窄。明确指定跟踪尺寸，避免系统按屏幕宽度
                // 限制测试窗口，不更改系统分辨率或缩放。
                let window =
                    WebviewWindowBuilder::new(app, "main", tauri::WebviewUrl::App(url.into()))
                        .title("CreatorOS · 软件更新验收")
                        .inner_size(w, h)
                        .min_inner_size(w, h)
                        .max_inner_size(w, h)
                        .decorations(false)
                        .focused(false)
                        .data_directory(root.join("webview"))
                        .build()?;
                window.set_size(tauri::LogicalSize::new(w, h))?;
                Ok(())
            })
            .run(tauri::generate_context!())
            .unwrap();
    }
}
fn main() {
    desktop_update::run();
}
