//! 两次空闲检查之间准备完整安装包。用户暂缓、任务活跃、窗口离线时均不停止本地服务。
use super::*;

fn idle(context: &ShellLicenseCtx) -> Result<(), String> {
    let response = reqwest::blocking::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|_| UNKNOWN)?
        .post(format!(
            "http://127.0.0.1:{}/api/v1/local/update-ready",
            context.sidecar_port
        ))
        .header("x-creatoros-handshake", &context.handshake_token)
        .send()
        .and_then(|r| r.error_for_status())
        .map_err(|_| UNKNOWN)?;
    if response.status() != reqwest::StatusCode::OK {
        return Err(UNKNOWN.into());
    }
    #[derive(serde::Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Readiness {
        ready: bool,
    }
    let state: Readiness =
        serde_json::from_reader(std::io::Read::take(response, 256)).map_err(|_| UNKNOWN)?;
    if !state.ready {
        return Err(BUSY.into());
    }
    Ok(())
}

impl Engine {
    pub(super) fn install(&self, app: &AppHandle, restart: bool) {
        let ctx = app.state::<LicenseState>().0.clone();
        let mut stopping = false;
        let mut retry_download = false;
        let mut invalid = false;
        let result = (|| -> Result<(), String> {
            if !authorized(app) {
                return Err(BLOCKED.into());
            }
            idle(&ctx)?;
            let job = self.lock().candidate.clone().ok_or(UNAVAILABLE)?;
            let dist = self.distribution.as_ref().ok_or(UNAVAILABLE)?;
            // 只使用经过校验的内存候选和内容寻址缓存。页面既不能传路径也不能传 URL。
            let transfer = self.transfer(dist, &job.release);
            let Some(path) = transfer.cached().map_err(|e| e.to_string())? else {
                retry_download = true;
                return Err(CACHE_MISS.into());
            };
            if self.lock().cancelled {
                return Err(CANCELLED.into());
            }
            let prepared =
                install::Prepared::prepare(&job.release, &path, &dist.public_key, &self.dir)
                    .map_err(|e| {
                        invalid = true;
                        e
                    })?;
            let rx = self.lock().start_confirmation().ok_or(CANCELLED)?;
            app.emit_to("main", "desktop-update-install-request", ())
                .map_err(|_| CANCELLED)?;
            if !rx.recv_timeout(Duration::from_secs(15)).unwrap_or(false) {
                return Err(CANCELLED.into());
            }

            let _activation = ctx.chain_lock.lock().map_err(|_| UNKNOWN)?;
            if !authorized(app) {
                return Err(BLOCKED.into());
            }
            idle(&ctx)?;
            {
                let mut s = self.lock();
                if s.cancelled {
                    return Err(CANCELLED.into());
                }
                s.installing = Some(job.release.version.clone());
                s.save(&self.dir).map_err(|_| SAVE_FAILED)?;
                s.committing = true;
                s.view.message = Some("正在关闭本地服务并安装更新…".into());
                self.publish(app, &mut s, false);
            }
            let child = app
                .state::<crate::SidecarHandle>()
                .0
                .lock()
                .map_err(|_| UNKNOWN)?
                .take()
                .ok_or(UNKNOWN)?;
            stopping = true;
            crate::OBSERVABILITY_EXIT_EXPECTED.store(true, Ordering::Release);
            #[cfg(not(debug_assertions))]
            crate::RELEASE_BACKGROUND.cancel();
            child
                .kill_confirmed()
                .map_err(|_| "本地服务未能安全退出，已取消安装。")?;
            prepared.apply(restart)
        })();

        match result {
            Ok(()) => {
                // Windows 由 NSIS /R 启动新版本。普通退出时安装不重新唤起窗口。
                if cfg!(target_os = "macos") && restart {
                    app.request_restart()
                } else {
                    app.exit(0)
                }
            }
            Err(_) if stopping => {
                // 本地服务已经退出。旧应用仍有完整启动资源，重新启动后读取未完成标志。
                app.request_restart();
            }
            Err(message) => {
                let mut s = self.lock();
                s.committing = false;
                s.installing = None;
                s.confirmation = None;
                if invalid || retry_download || message == BLOCKED {
                    if !retry_download {
                        s.candidate = None;
                    }
                    s.view.fail(message, retry_download);
                } else {
                    s.view.phase = Phase::Ready;
                    s.view.message = Some(message);
                }
                self.publish(app, &mut s, true);
            }
        }
    }

    // 只拦截用户的关窗和退出。显式退出码、切换激活与系统重启走既有退出流程。
    fn intercept(self: &Arc<Self>, app: &AppHandle) -> bool {
        {
            let mut s = self.lock();
            if s.view.phase == Phase::Installing || s.exit_requested {
                return true;
            }
            if !s.request_exit() {
                return false;
            }
        }
        let engine = self.clone();
        let app = app.clone();
        let sent = app
            .emit_to("main", "desktop-update-exit-request", ())
            .is_ok();
        // 页面消失时撤销这次预约；再次退出不会被无响应的窗口永久拦住。
        tauri::async_runtime::spawn_blocking(move || {
            if sent {
                std::thread::sleep(Duration::from_secs(15));
            }
            let mut s = engine.lock();
            if s.exit_requested {
                s.begin(Action::CancelExit, None, false);
                s.view.message = Some(CANCELLED.into());
                engine.publish(&app, &mut s, false);
            }
        });
        true
    }
}

pub(crate) fn intercept_exit(app: &AppHandle, event: &RunEvent) -> bool {
    let wants_exit = || {
        app.try_state::<Arc<Engine>>()
            .is_some_and(|e| e.inner().intercept(app))
    };
    match event {
        RunEvent::WindowEvent {
            label,
            event: WindowEvent::CloseRequested { api, .. },
            ..
        } if label == "main" && wants_exit() => api.prevent_close(),
        RunEvent::ExitRequested {
            code: None, api, ..
        } if wants_exit() => api.prevent_exit(),
        _ => return false,
    }
    true
}
