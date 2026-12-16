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

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum StopFailure {
    Busy,
    Unconfirmed,
}

fn receipt(status: u16, bytes: &[u8]) -> Result<(), StopFailure> {
    #[derive(serde::Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Receipt {
        closed: bool,
    }
    if status == 409 {
        return Err(StopFailure::Busy);
    }
    if status == 200
        && bytes.len() <= 256
        && serde_json::from_slice::<Receipt>(bytes).is_ok_and(|r| r.closed)
    {
        return Ok(());
    }
    Err(StopFailure::Unconfirmed)
}

// 本地回执只发给同进程启动的 loopback 服务。不能复用已经暴露给页面的握手来授权关库。
fn close_database(context: &ShellLicenseCtx, token: &str) -> Result<(), StopFailure> {
    use std::io::Read;
    if token.is_empty() || context.handshake_token.is_empty() {
        return Err(StopFailure::Unconfirmed);
    }
    let response = reqwest::blocking::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(150))
        .build()
        .map_err(|_| StopFailure::Unconfirmed)?
        .post(format!(
            "http://127.0.0.1:{}/api/v1/local/update-close",
            context.sidecar_port
        ))
        .header("x-creatoros-handshake", &context.handshake_token)
        .header("x-creatoros-update-stop", token)
        .send()
        .map_err(|_| StopFailure::Unconfirmed)?;
    let status = response.status().as_u16();
    let mut bytes = Vec::new();
    response
        .take(257)
        .read_to_end(&mut bytes)
        .map_err(|_| StopFailure::Unconfirmed)?;
    receipt(status, &bytes)
}

#[derive(Debug)]
enum Recovery {
    Busy,
    Restart,
    Repair(String),
}

fn stop_and_apply(
    flushed: Result<(), StopFailure>,
    stop: impl FnOnce() -> Result<(), ()>,
    apply: impl FnOnce() -> Result<(), install::ApplyError>,
) -> Result<(), Recovery> {
    match flushed {
        Err(StopFailure::Busy) => return Err(Recovery::Busy),
        Err(StopFailure::Unconfirmed) => {
            return Err(Recovery::Repair(
                "未能确认本地数据已保存，没有替换应用。请完全退出软件并确认本地服务结束后再打开。"
                    .into(),
            ))
        }
        Ok(()) => {}
    }
    stop().map_err(|_| {
        Recovery::Repair(
            "未能确认本地服务已退出，没有替换应用。请完全退出并确认本地服务结束后再打开。".into(),
        )
    })?;
    apply().map_err(|err| match err {
        install::ApplyError::OriginalIntact(reason) => {
            eprintln!("[update] 未能完成安装，原应用仍在原位：{reason}");
            Recovery::Restart
        }
        #[cfg(target_os = "macos")]
        install::ApplyError::Repair(reason) => Recovery::Repair(reason),
    })
}

impl Engine {
    pub(super) fn install(&self, app: &AppHandle, restart: bool) {
        let ctx = app.state::<LicenseState>().0.clone();
        let mut recovery = None;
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
            let Some(path) = transfer
                .cached_interruptible(&self.pause)
                .map_err(|e| e.to_string())?
            else {
                retry_download = true;
                return Err(CACHE_MISS.into());
            };
            if self.lock().cancelled {
                return Err(CANCELLED.into());
            }
            let prepared = install::Prepared::prepare(
                &job.release,
                &path,
                &dist.public_key,
                &self.dir,
                &self.pause,
            )
            .inspect_err(|message| {
                invalid = install::rejects_package(message);
            })?;
            let (request_id, rx) = {
                let mut s = self.lock();
                let rx = s.start_confirmation().ok_or(CANCELLED)?;
                (s.request_id, rx)
            };
            app.emit_to("main", "desktop-update-install-request", request_id)
                .map_err(|_| CANCELLED)?;
            if !rx.recv_timeout(Duration::from_secs(15)).unwrap_or(false) {
                return Err(CANCELLED.into());
            }

            // 授权心跳可能正在联网，不能在最后一轮确认后让用户无限等待。
            let _activation = ctx.chain_lock.try_lock().map_err(|_| BUSY)?;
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
            stop_and_apply(
                close_database(&ctx, &self.stop_token),
                || {
                    crate::close_local_bridges(app);
                    let child = app
                        .state::<crate::SidecarHandle>()
                        .0
                        .lock()
                        .map_err(|_| ())?
                        .take()
                        .ok_or(())?;
                    child.kill_confirmed().map_err(|_| ())
                },
                || prepared.apply(restart),
            )
            .map_err(|outcome| {
                recovery = Some(outcome);
                BUSY.to_string()
            })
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
            Err(_) if matches!(recovery, Some(Recovery::Restart)) => {
                // 仅限落盘与旧进程退出已确认、旧应用原位完整。普通退出时不擅自唤起新窗口。
                if restart {
                    app.request_restart();
                } else {
                    app.exit(1);
                }
            }
            Err(message) => {
                let mut s = self.lock();
                self.pause.store(false, Ordering::Release);
                s.committing = false;
                s.installing = None;
                s.confirmation = None;
                if let Some(Recovery::Repair(reason)) = recovery {
                    s.candidate = None;
                    s.view.clear(Phase::Repair);
                    s.view.message = Some(reason);
                } else if s.cancelled {
                    s.view.phase = Phase::Ready;
                    s.view.message = Some(CANCELLED.into());
                } else if invalid || retry_download || message == BLOCKED {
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
        let request_id = {
            let mut s = self.lock();
            if s.view.phase == Phase::Installing || s.exit_requested {
                return true;
            }
            if !s.request_exit() {
                return false;
            }
            s.request_id
        };
        let engine = self.clone();
        let app = app.clone();
        let sent = app
            .emit_to("main", "desktop-update-exit-request", request_id)
            .is_ok();
        // 页面消失时撤销这次预约；再次退出不会被无响应的窗口永久拦住。
        tauri::async_runtime::spawn_blocking(move || {
            if sent {
                std::thread::sleep(Duration::from_secs(15));
            }
            let mut s = engine.lock();
            if s.exit_requested && s.request_id == request_id {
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

#[cfg(test)]
mod tests;
