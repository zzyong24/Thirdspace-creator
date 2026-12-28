//! 只接受内置更新源，窗体只发送动作。平台安装与检查/下载互相独立。
mod delta;
#[cfg(any(target_os = "macos", windows))]
pub(crate) mod install;
mod manifest;
mod storage;
#[cfg(test)]
mod tests;

use manifest::{Offer, Release, Result, Trust, DISK, INVALID};
use serde::{Deserialize, Serialize};
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::Duration,
};
use storage::{Store, CANCELLED, CONFIRMED, ROLLED_BACK};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
#[cfg(any(target_os = "macos", windows))]
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

const EVENT: &str = "creatoros://desktop-update";
const BUSY: &str = "还有任务正在运行，请等任务完成后再安装。";
const NOT_READY: &str = "暂时无法确认应用是否空闲，请稍后再安装。";

#[derive(Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Action {
    Interactive,
    Automatic,
    Check,
    Download,
    Install,
    Enable,
    Disable,
    Status,
}

#[derive(Clone, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
enum Phase {
    #[default]
    Idle,
    Checking,
    Current,
    Manual,
    Available,
    Downloading,
    Verifying,
    Ready,
    Installing,
    Installed,
    RolledBack,
    Error,
}

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    phase: Phase,
    enabled: bool,
    supported: bool,
    version: Option<String>,
    notes: Option<String>,
    #[serde(skip)]
    digest: Option<String>,
    downloaded: u64,
    total: u64,
    message: Option<&'static str>,
}

impl Status {
    fn from_release(phase: Phase, release: &Release) -> Self {
        Self {
            phase,
            version: Some(release.version.clone()),
            notes: release.notes.clone(),
            digest: Some(release.sha256.clone()),
            total: release.size,
            ..Self::default()
        }
    }
}

#[derive(Default)]
pub struct Updates {
    // 一次最多一条检查、下载或安装链。读取状态和关闭自动下载不排在网络请求后。
    operation: Mutex<()>,
    status: Mutex<Status>,
    available: Mutex<Option<Vec<u8>>>,
    loaded: AtomicBool,
    cancelled: AtomicBool,
    interactive: AtomicBool,
    integrity: AtomicBool,
    #[cfg(any(target_os = "macos", windows))]
    handoff: Mutex<Option<install::Handoff>>,
}

fn store(app: &AppHandle) -> Result<Store> {
    Store::open(&app.path().app_local_data_dir().map_err(|_| DISK)?)
}

fn allowed(app: &AppHandle) -> bool {
    let license = app.state::<super::license::LicenseState>();
    let decision = license
        .0
        .last_decision
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    decision
        .as_ref()
        .is_some_and(|d| d.licensed && !d.revoked && !d.updates_blocked)
}

fn ensure_idle(app: &AppHandle) -> Result<()> {
    let license = app.state::<super::license::LicenseState>();
    check_idle(license.0.sidecar_port, &license.0.handshake_token)
}

fn check_idle(port: u16, handshake: &str) -> Result<()> {
    let client = reqwest::blocking::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        // 端口未监听时尽快返回。已建立连接后，首次请求还可能在打开本地数据库。
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|_| NOT_READY)?;
    let response = client
        .post(format!(
            "http://127.0.0.1:{port}/api/v1/local/update-readiness"
        ))
        .header("x-creatoros-handshake", handshake)
        .send()
        .map_err(|_| NOT_READY)?;
    match response.status().as_u16() {
        204 => Ok(()),
        409 => Err(BUSY),
        _ => Err(NOT_READY),
    }
}

impl Updates {
    fn current(&self) -> Status {
        self.status
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }
    fn publish(&self, app: &AppHandle, mut next: Status) -> Status {
        let mut state = self.status.lock().unwrap_or_else(|e| e.into_inner());
        next.enabled = state.enabled;
        next.supported = state.supported;
        *state = next.clone();
        drop(state);
        let _ = app.emit_to("main", EVENT, &next);
        next
    }

    // 不依赖两个信号的先后顺序。只有实际主窗口和完整性线程可以分别置位。
    fn confirm_if_ready(&self, app: &AppHandle) {
        #[cfg(any(target_os = "macos", windows))]
        if self.interactive.load(Ordering::Acquire) && self.integrity.load(Ordering::Acquire) {
            if let Ok(cache) = store(app) {
                let _ = install::confirm(&cache, &app.package_info().version.to_string());
            }
        }
    }
    #[cfg(not(debug_assertions))]
    pub fn integrity_checked(&self, app: &AppHandle) {
        self.integrity.store(true, Ordering::Release);
        self.confirm_if_ready(app);
    }
    pub fn commit_on_exit(&self) {
        #[cfg(any(target_os = "macos", windows))]
        if let Some(handoff) = self
            .handoff
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take()
        {
            handoff.commit();
        }
    }

    fn action(&self, app: &AppHandle, action: Action) -> Result<Status> {
        if action == Action::Interactive {
            self.interactive.store(true, Ordering::Release);
            self.confirm_if_ready(app);
        }
        let Ok(trust) = Trust::compiled() else {
            return Ok(Status::default());
        };
        if app.config().identifier != trust.identifier
            || app.package_info().version.to_string() != trust.current
        {
            return Err(INVALID);
        }
        let cache = store(app)?;
        if !self.loaded.swap(true, Ordering::AcqRel) {
            let mut state = self.status.lock().unwrap_or_else(|e| e.into_inner());
            #[cfg(any(target_os = "macos", windows))]
            install::retire_finished(&cache);
            state.enabled = cache.enabled();
            state.supported = true;
            if let Ok(bytes) = storage::limited(&cache.0.join(ROLLED_BACK), 128) {
                state.phase = Phase::RolledBack;
                state.version = String::from_utf8(bytes).ok();
            } else if let Ok(bytes) = storage::limited(&cache.0.join(CONFIRMED), 128) {
                if bytes == trust.current.as_bytes() {
                    state.phase = Phase::Installed;
                    state.version = Some(trust.current.clone());
                    let _ = cache.remove(CONFIRMED);
                }
            }
        }
        // 试运行的首屏先发出就绪回执，升级进程再确认。后续读取同样接收回执。
        if matches!(action, Action::Automatic | Action::Status)
            && storage::limited(&cache.0.join(CONFIRMED), 128)
                .is_ok_and(|v| v == trust.current.as_bytes())
        {
            let _ = cache.remove(CONFIRMED);
            return Ok(self.publish(
                app,
                Status {
                    phase: Phase::Installed,
                    version: Some(trust.current),
                    ..Status::default()
                },
            ));
        }
        if matches!(action, Action::Interactive | Action::Status) {
            return Ok(self.current());
        }
        if matches!(action, Action::Enable | Action::Disable) {
            let enabled = action == Action::Enable;
            cache.set_enabled(enabled)?;
            self.cancelled.store(!enabled, Ordering::Release);
            let mut state = self.status.lock().unwrap_or_else(|e| e.into_inner());
            state.enabled = enabled;
            return Ok(state.clone());
        }
        let Ok(_op) = self.operation.try_lock() else {
            return Ok(self.current());
        };
        if self.current().phase == Phase::Installing {
            return Ok(self.current());
        }
        self.cancelled.store(false, Ordering::Release);
        let result = match action {
            Action::Check | Action::Automatic => {
                self.check(app, &cache, &trust, action == Action::Automatic)
            }
            Action::Download => self.download(app, &cache, &trust, false),
            Action::Install => self.install(app, &cache, &trust),
            _ => return Ok(self.current()),
        };
        match result {
            Ok(status) => Ok(self.publish(app, status)),
            Err(CANCELLED) => Ok(self.publish(app, Status::default())),
            Err(message) => {
                let mut state = self.current();
                if action == Action::Install
                    && message != INVALID
                    && cache.ready(&trust).ok().flatten().is_some()
                {
                    state.phase = Phase::Ready;
                } else {
                    state.phase = Phase::Error;
                }
                state.message = Some(message);
                Ok(self.publish(app, state))
            }
        }
    }

    fn check(
        &self,
        app: &AppHandle,
        cache: &Store,
        trust: &Trust,
        automatic: bool,
    ) -> Result<Status> {
        let current = self.current();
        if automatic && (!current.enabled || !allowed(app) || current.phase == Phase::Ready) {
            return Ok(current);
        }
        if automatic && current.phase == Phase::Idle {
            if let Ok(Some(release)) = cache.ready(trust) {
                self.publish(app, Status::from_release(Phase::Verifying, &release));
                if !cache.rejected(&release.version) && cache.verified(trust).is_ok() {
                    return Ok(Status::from_release(Phase::Ready, &release));
                }
                cache.clear_ready();
            }
        }
        if automatic && !cache.due() {
            return Ok(current);
        }
        cache.mark_check()?;
        self.publish(
            app,
            Status {
                phase: Phase::Checking,
                ..Status::default()
            },
        );
        *self.available.lock().unwrap_or_else(|e| e.into_inner()) = None;
        let client = storage::client()?;
        let (offer, manifest) = cache.read_offer(trust, &client)?;
        match offer {
            Offer::Current => Ok(Status {
                phase: Phase::Current,
                ..Status::default()
            }),
            Offer::Manual(version) => Ok(Status {
                phase: Phase::Manual,
                version: Some(version),
                notes: serde_json::from_slice(&manifest)
                    .ok()
                    .and_then(|doc| manifest::notes(&doc)),
                ..Status::default()
            }),
            Offer::Signed(release) => {
                if automatic && cache.rejected(&release.version) {
                    return Ok(Status::from_release(Phase::RolledBack, &release));
                }
                if !allowed(app) {
                    return Err("当前授权暂不支持自动安装更新。");
                }
                if cache.ready(trust).ok().flatten().is_some_and(|saved| {
                    saved.sha256 == release.sha256 && saved.version == release.version
                }) && cache.verified(trust).is_ok()
                {
                    return Ok(Status::from_release(Phase::Ready, &release));
                }
                *self.available.lock().unwrap_or_else(|e| e.into_inner()) = Some(manifest);
                if automatic {
                    self.download(app, cache, trust, true)
                } else {
                    Ok(Status::from_release(Phase::Available, &release))
                }
            }
        }
    }
    fn download(
        &self,
        app: &AppHandle,
        cache: &Store,
        trust: &Trust,
        auto: bool,
    ) -> Result<Status> {
        if !allowed(app) {
            return Err("当前授权暂不支持下载更新。");
        }
        if auto && !self.current().enabled {
            return Err(CANCELLED);
        }
        let manifest = self
            .available
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
            .ok_or(INVALID)?;
        let release = trust.signed(&manifest)?;
        let mut progress = Status::from_release(Phase::Downloading, &release);
        self.publish(app, progress.clone());
        let mut percent = 0;
        cache.download(trust, &storage::client()?, &manifest, |bytes| {
            if self.cancelled.load(Ordering::Acquire) {
                return Err(CANCELLED);
            }
            let next = bytes * 100 / release.size;
            if bytes == 0 && percent != 0 {
                // 增量不可用时重新展示整包实际进度，避免停在上一次的“验证中”。
                percent = 0;
                progress.phase = Phase::Downloading;
                progress.downloaded = 0;
                self.publish(app, progress.clone());
            } else if next > percent {
                percent = next;
                progress.downloaded = bytes;
                if bytes == release.size {
                    progress.phase = Phase::Verifying;
                }
                self.publish(app, progress.clone());
            }
            Ok(())
        })?;
        Ok(Status::from_release(Phase::Ready, &release))
    }
    #[cfg(any(target_os = "macos", windows))]
    fn install(&self, app: &AppHandle, cache: &Store, trust: &Trust) -> Result<Status> {
        if self.current().phase != Phase::Ready || !allowed(app) {
            return Err("当前无法安装，请重新检查更新。");
        }
        if !self.integrity.load(Ordering::Acquire) {
            return Err("正在校验本机程序，请稍后再安装。");
        }
        let release = cache.ready(trust)?.ok_or(INVALID)?;
        let shown = self.current();
        if shown.version.as_ref() != Some(&release.version)
            || shown.digest.as_ref() != Some(&release.sha256)
        {
            return Err(INVALID);
        }
        ensure_idle(app)?;
        let accepted = app
            .dialog()
            .message(format!(
                "安装 {} 将关闭并重新打开软件。请先保存作品，确认已完成编辑。",
                release.version
            ))
            .title("安装软件更新")
            .buttons(MessageDialogButtons::OkCancelCustom(
                "安装并重启".into(),
                "稍后".into(),
            ))
            .blocking_show();
        if !accepted {
            return Ok(Status::from_release(Phase::Ready, &release));
        }
        self.publish(app, Status::from_release(Phase::Verifying, &release));
        let handoff = install::prepare(cache, trust, &release.sha256)?;
        // 准备期间可能提交了新任务，退出前再读一次。
        ensure_idle(app)?;
        if !allowed(app) {
            return Err("授权状态已改变，请重新检查更新。");
        }
        *self.handoff.lock().unwrap_or_else(|e| e.into_inner()) = Some(handoff);
        let state = Status::from_release(Phase::Installing, &release);
        self.publish(app, state.clone());
        app.exit(0);
        Ok(state)
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    fn install(&self, _: &AppHandle, _: &Store, _: &Trust) -> Result<Status> {
        Err(INVALID)
    }
}

fn is_own_window(label: &str, url: &tauri::Url, port: u16) -> bool {
    label == "main"
        && port != 0
        && url.scheme() == "http"
        && url.host_str() == Some("127.0.0.1")
        && url.port() == Some(port)
        && url.username().is_empty()
        && url.password().is_none()
}

#[tauri::command]
pub async fn desktop_update(
    window: WebviewWindow,
    action: Action,
) -> std::result::Result<Status, String> {
    let app = window.app_handle().clone();
    let port = app.state::<super::license::LicenseState>().0.sidecar_port;
    if !is_own_window(
        window.label(),
        &window.url().map_err(|_| INVALID.to_string())?,
        port,
    ) {
        return Err(INVALID.into());
    }
    tauri::async_runtime::spawn_blocking(move || app.state::<Updates>().action(&app, action))
        .await
        .map_err(|_| "更新服务暂时不可用。".to_string())?
        .map_err(str::to_owned)
}
