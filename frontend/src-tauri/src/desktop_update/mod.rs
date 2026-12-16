//! T-940 桌面更新。窗口仅发动作。来源、缓存、当前授权和正在安装的制品全部由壳持有。
//! SEMANTIC_BOUNDARY_ALLOW: 固定包身份、版本、更新动作、单任务互斥和进程退出协议。
mod install;
mod lifecycle;
pub(crate) use lifecycle::intercept_exit;
mod protocol;
mod state;

use crate::license::{LicenseState, ShellLicenseCtx};
use creatoros_update_transfer::{Progress, Transfer};
use protocol::{CheckFailure, Release, Source};
use state::{now, Action, Mode, Pending, Phase, Preferences, View};
use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver, Sender},
        Arc, Mutex, MutexGuard,
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager, RunEvent, WebviewWindow, WindowEvent};

const CANCELLED: &str = "已暂缓安装，可以稍后再试。";
const BUSY: &str = "仍有任务在进行，请等任务完成后再更新。";
const UNKNOWN: &str = "暂时无法确认本机任务是否结束，已暂缓更新。";
const BLOCKED: &str = "当前激活状态暂时无法接收更新，请在设置里查看激活状态。";
const UNAVAILABLE: &str = "当前版本暂不支持应用内安装，可使用原下载页。";
const SAVE_FAILED: &str = "无法保存更新设置，请检查磁盘空间和目录权限。";
const CACHE_MISS: &str = "没有找到完整的更新包，请重新下载。";

#[derive(PartialEq, Eq, Debug)]
enum Work {
    None,
    Check { automatic: bool },
    Download,
    Install { restart: bool },
}

struct Candidate {
    manifest: String,
    release: Release,
}

#[derive(Default)]
struct Session {
    view: View,
    checked_at: u64,
    failed_check_at: Option<Instant>,
    checking_from: Option<Phase>,
    waiting_for_license: bool,
    previous_install_failed: bool,
    candidate: Option<Arc<Candidate>>,
    // 预约退出与二次确认都只在当前进程内有效。
    exit_requested: bool,
    request_id: u64,
    cancelled: bool,
    confirmation: Option<Sender<bool>>,
    committing: bool,
    installing: Option<String>,
}

impl Session {
    fn begin(&mut self, action: Action, mode: Option<Mode>, automatic: bool) -> Work {
        if self.committing {
            return Work::None;
        }
        match action {
            Action::SetMode if self.view.phase != Phase::Installing => {
                if let Some(mode) = mode {
                    self.view.mode = mode;
                    self.waiting_for_license &= mode == Mode::Auto;
                }
            }
            Action::Check if self.view.should_check(automatic, self.checked_at, now()) => {
                // 断网时频繁切换窗口不能触发一连串请求，用户手动重试则立即响应。
                if self.exit_requested
                    || (automatic
                        && self
                            .failed_check_at
                            .is_some_and(|last| last.elapsed() < Duration::from_secs(10 * 60)))
                {
                    return Work::None;
                }
                self.failed_check_at = None;
                self.waiting_for_license = false;
                self.checking_from = matches!(self.view.phase, Phase::Ready | Phase::Paused)
                    .then_some(self.view.phase);
                self.view.phase = Phase::Checking;
                self.view.message = None;
                return Work::Check { automatic };
            }
            Action::Download if self.view.may_download() => {
                self.start_download();
                return Work::Download;
            }
            Action::Pause if self.view.phase == Phase::Downloading => {
                self.view.message = Some("正在保存已下载的部分…".into());
            }
            Action::Install if self.view.accept_install() => {
                self.cancelled = false;
                self.confirmation = None;
                return Work::Install {
                    restart: !std::mem::take(&mut self.exit_requested),
                };
            }
            Action::Defer | Action::CancelDefer if self.view.phase == Phase::Ready => {
                self.view.install_on_exit = action == Action::Defer;
                self.view.message = None;
                self.exit_requested = false;
            }
            Action::CancelExit => {
                self.exit_requested = false;
                self.view.install_on_exit = false;
                if self.view.phase == Phase::Installing {
                    self.cancelled = true;
                    self.view.message = Some("正在取消安装，已下载的更新会保留。".into());
                    if let Some(tx) = self.confirmation.take() {
                        let _ = tx.send(false);
                    }
                }
            }
            Action::ConfirmInstall if self.view.phase == Phase::Installing && !self.cancelled => {
                if let Some(tx) = self.confirmation.take() {
                    let _ = tx.send(true);
                }
            }
            _ => {}
        }
        Work::None
    }

    // 用户主动点重启时没有请求编号。退出与安装前复核的回执只对本次请求有效。
    fn accepts_response(&self, action: Action, id: Option<u64>) -> bool {
        match (action, id) {
            (Action::Install, None) => !self.exit_requested,
            (Action::Install, Some(id)) => self.exit_requested && id == self.request_id,
            (Action::ConfirmInstall, Some(id)) => {
                self.confirmation.is_some() && id == self.request_id
            }
            (Action::ConfirmInstall, None) => false,
            (Action::CancelExit, Some(id)) => {
                (self.exit_requested || self.confirmation.is_some()) && id == self.request_id
            }
            (_, None) => true,
            _ => false,
        }
    }
    fn request_exit(&mut self) -> bool {
        if self.view.phase != Phase::Ready || !self.view.install_on_exit || self.exit_requested {
            return false;
        }
        self.request_id += 1;
        self.exit_requested = true;
        true
    }
    fn start_confirmation(&mut self) -> Option<Receiver<bool>> {
        if self.cancelled || self.view.phase != Phase::Installing || self.confirmation.is_some() {
            return None;
        }
        let (tx, rx) = mpsc::channel();
        self.request_id += 1;
        self.confirmation = Some(tx);
        Some(rx)
    }
    fn should_auto_download(&self, automatic: bool) -> bool {
        automatic && self.view.mode == Mode::Auto
    }
    fn start_download(&mut self) {
        self.waiting_for_license = false;
        self.view.phase = Phase::Downloading;
        self.view.downloaded_bytes = 0;
        self.view.total_bytes = 0;
        self.view.can_resume = false;
        self.view.message = Some("正在核对本机可复用的文件…".into());
    }
    fn fail_check(&mut self, failure: CheckFailure) {
        self.failed_check_at = Some(Instant::now());
        let error = match failure {
            CheckFailure::Offline if self.restore_checked(Some(protocol::NETWORK.into())) => return,
            CheckFailure::Offline => protocol::NETWORK.into(),
            CheckFailure::Rejected(reason) => reason,
        };
        self.candidate = None;
        self.checking_from = None;
        self.view.clear(Phase::Error);
        self.view.fail(error, false);
    }
    fn restore_checked(&mut self, message: Option<String>) -> bool {
        if let Some(phase) = self.checking_from.take() {
            self.view.phase = phase;
            self.view.message = message;
            return true;
        }
        false
    }
    #[cfg(any(not(debug_assertions), test))]
    fn finish_startup(&mut self, version: &str) -> bool {
        if self.installing.as_deref() != Some(version) || self.committing {
            return false;
        }
        self.installing = None;
        self.checked_at = now();
        self.candidate = None;
        self.view.clear(Phase::Current);
        self.view.message = Some(format!("已更新到 {version}。"));
        true
    }
    fn save(&self, dir: &std::path::Path) -> std::io::Result<()> {
        Preferences {
            mode: self.view.mode,
            checked_at: self.checked_at,
            pending: self.candidate.as_ref().map(|job| {
                let mut pending = Pending::from_view(&self.view, job.manifest.clone());
                if let Some(phase) = self.checking_from {
                    pending.phase = phase;
                }
                pending
            }),
            installing: self.installing.clone(),
        }
        .write(dir)
    }
    fn offer(&mut self, candidate: Arc<Candidate>) {
        self.checking_from = None;
        self.view.clear(Phase::Available);
        self.view.version = Some(candidate.release.version.clone());
        self.view.notes = Some(candidate.release.notes.clone());
        self.view.full_bytes = candidate.release.full.size;
        self.candidate = Some(candidate);
    }
}

struct Distribution {
    source: Source,
    root: [u8; 32],
    public_key: String,
}

impl Distribution {
    fn compiled(app: &AppHandle) -> Option<Self> {
        // 开发包没有生产对应的升级身份，继续提供固定下载页，避免开发环境被正式版替换。
        #[cfg(debug_assertions)]
        let root: Option<[u8; 32]> = None;
        #[cfg(not(debug_assertions))]
        let root = (option_env!("CREATOROS_LOCAL_PACKAGE") != Some("1"))
            .then_some(crate::RELEASE_SIDECAR_ROOT);
        let source = Source::from_app(app).ok()?;
        let public_key = app.config().plugins.0.get("updater")?["pubkey"]
            .as_str()?
            .to_string();
        Some(Self {
            source,
            root: root?,
            public_key,
        })
    }

    fn parse(&self, bytes: Vec<u8>) -> Result<Option<Arc<Candidate>>, String> {
        let Some(release) = self.source.verify(&bytes, &self.root)? else {
            return Ok(None);
        };
        Ok(Some(Arc::new(Candidate {
            manifest: String::from_utf8(bytes).map_err(|_| UNAVAILABLE)?,
            release,
        })))
    }
}

pub(crate) struct Engine {
    distribution: Option<Distribution>,
    dir: PathBuf,
    sidecar: Option<PathBuf>,
    session: Mutex<Session>,
    pause: AtomicBool,
    stop_token: String,
}

impl Engine {
    pub fn new(app: &AppHandle, ctx: &ShellLicenseCtx, stop_token: String) -> Arc<Self> {
        let dir = ctx.app_data_dir.join("updates");
        let distribution = Distribution::compiled(app);
        let saved = Preferences::load(&dir);
        let mut s = Session {
            checked_at: saved.checked_at,
            ..Default::default()
        };
        s.view.mode = saved.mode;
        let now_running = app.package_info().version.to_string();
        let applied = saved.installing.as_deref() == Some(now_running.as_str());
        if let Some(dist) = &distribution {
            if applied {
                // 进程启动不代表页面和完整资源可用。只有后台资源校验成功后才可确认安装。
                s.installing = Some(now_running);
                s.view.phase = Phase::Checking;
                s.view.message = Some("正在验证新版应用是否可用…".into());
            } else if let Some(pending) = saved.pending {
                // 缓存来自可写目录，重新验证签名和当前版本，绝不自动恢复安装意图。
                if let Ok(Some(candidate)) = dist.parse(pending.manifest.into_bytes()) {
                    s.offer(candidate);
                    match pending.phase {
                        Phase::Ready => {
                            s.checking_from = Some(Phase::Ready);
                            s.view.phase = Phase::Checking;
                            s.view.message = Some("正在复核上次下载的更新包…".into());
                        }
                        Phase::Paused => s.view.phase = Phase::Paused,
                        _ => {}
                    }
                    if pending.total <= 2 * s.view.full_bytes && pending.downloaded <= pending.total
                    {
                        s.view.incremental = pending.incremental;
                        s.view.downloaded_bytes = pending.downloaded;
                        s.view.total_bytes = pending.total;
                    }
                    if saved.installing.is_some() {
                        s.previous_install_failed = true;
                        s.view.message = Some("上次更新未完成，当前版本仍可使用。".into());
                    }
                } else {
                    s.checked_at = 0;
                }
            }
        } else {
            s.view.phase = Phase::Unavailable;
        }
        if !applied && saved.installing.is_some() {
            let _ = s.save(&dir);
        }
        let engine = Arc::new(Self {
            distribution,
            dir,
            sidecar: crate::resolve_bundled_sidecar_tarball(app).ok(),
            session: Mutex::new(s),
            pause: AtomicBool::new(false),
            stop_token,
        });
        let pending = {
            let s = engine.lock();
            s.candidate
                .clone()
                .filter(|_| s.checking_from == Some(Phase::Ready))
        };
        if let Some(job) = pending {
            let owner = engine.clone();
            let app = app.clone();
            tauri::async_runtime::spawn_blocking(move || owner.restore_download(&app, &job));
        }
        engine
    }

    fn restore_download(&self, app: &AppHandle, job: &Candidate) {
        let verified = self.distribution.as_ref().is_some_and(|dist| {
            self.transfer(dist, &job.release)
                .cached()
                .ok()
                .flatten()
                .is_some_and(|path| job.release.open_verified(&path, &dist.public_key).is_ok())
        });
        let mut s = self.lock();
        let message = s
            .previous_install_failed
            .then(|| "上次更新未完成，当前版本仍可使用。".into());
        if verified {
            s.restore_checked(message);
        } else {
            s.checking_from = None;
            s.view.phase = Phase::Available;
            s.view.total_bytes = 0;
            s.view.downloaded_bytes = 0;
            s.view.incremental = false;
            s.view.message = Some(CACHE_MISS.into());
        }
        self.publish(app, &mut s, true);
    }

    #[cfg(not(debug_assertions))]
    pub fn confirm_startup(&self, app: &AppHandle) {
        let mut s = self.lock();
        if !s.finish_startup(&app.package_info().version.to_string()) {
            return;
        }
        self.publish(app, &mut s, true);
        drop(s);
        // 验证线程已在后台，清理无需再阻塞窗口，缓存锁会拒绝与另一任务同时写入。
        let _ = creatoros_update_transfer::clear_cache(&self.dir);
        #[cfg(windows)]
        if state::directory_ok(&self.dir).is_ok() {
            let _ = std::fs::remove_file(self.dir.join("verified-update.exe"));
        }
    }

    fn lock(&self) -> MutexGuard<'_, Session> {
        self.session
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    // 所有状态变更串行编号，迟到的 IPC 响应不会覆盖已经广播的进度。
    fn publish(&self, app: &AppHandle, s: &mut Session, save: bool) -> View {
        if save && s.save(&self.dir).is_err() {
            s.view.message = Some(SAVE_FAILED.into());
        }
        s.view.revision += 1;
        let _ = app.emit_to("main", "desktop-update-state", &s.view);
        s.view.clone()
    }

    fn transfer<'a>(&'a self, dist: &'a Distribution, release: &'a Release) -> Transfer<'a> {
        Transfer {
            base_url: &dist.source.base,
            cache_dir: &self.dir,
            sidecar: self.sidecar.as_deref(),
            full: &release.full,
            delta: release.delta.as_ref(),
        }
    }

    fn dispatch(
        self: Arc<Self>,
        app: AppHandle,
        action: Action,
        mode: Option<Mode>,
        automatic: bool,
        request_id: Option<u64>,
    ) -> View {
        let (work, view) = {
            let mut s = self.lock();
            if action == Action::Status || !s.accepts_response(action, request_id) {
                return s.view.clone();
            }
            let work = s.begin(action, mode, automatic);
            if matches!(
                work,
                Work::Download | Work::Install { .. } | Work::Check { .. }
            ) {
                self.pause.store(false, Ordering::Release);
            }
            if (action == Action::Pause && s.view.phase == Phase::Downloading)
                || (action == Action::CancelExit
                    && s.cancelled
                    && !s.committing
                    && s.view.phase == Phase::Installing)
            {
                self.pause.store(true, Ordering::Release)
            }
            if work == Work::None
                && matches!(action, Action::Check | Action::Install | Action::Download)
            {
                return s.view.clone();
            }
            let save = action == Action::SetMode || work == Work::Download;
            let view = self.publish(&app, &mut s, save);
            (work, view)
        };
        match work {
            Work::Check { automatic } => return self.check(app, automatic),
            Work::Download => {
                tauri::async_runtime::spawn_blocking(move || self.download(&app));
            }
            Work::Install { restart } => {
                tauri::async_runtime::spawn_blocking(move || self.install(&app, restart));
            }
            Work::None => {}
        }
        view
    }

    fn check(self: Arc<Self>, app: AppHandle, automatic: bool) -> View {
        let checked = (|| -> Result<_, CheckFailure> {
            let Some(dist) = &self.distribution else {
                return Ok((Phase::Unavailable, None));
            };
            let Some(bytes) = dist.source.fetch()? else {
                return Ok((Phase::Unavailable, None));
            };
            let candidate = dist.parse(bytes).map_err(CheckFailure::Rejected)?;
            Ok((
                if candidate.is_some() {
                    Phase::Available
                } else {
                    Phase::Current
                },
                candidate,
            ))
        })();
        let candidate = {
            let mut s = self.lock();
            match checked {
                Err(e) => {
                    s.fail_check(e);
                    return self.publish(&app, &mut s, true);
                }
                Ok((phase, None)) => {
                    s.checked_at = now();
                    s.candidate = None;
                    s.checking_from = None;
                    s.view.clear(phase);
                    return self.publish(&app, &mut s, true);
                }
                Ok((_, Some(candidate))) => {
                    s.checked_at = now();
                    if s.candidate.as_ref().is_some_and(|old| {
                        old.release.version == candidate.release.version
                            && old.release.full == candidate.release.full
                    }) && s.restore_checked(None)
                    {
                        s.view.notes = Some(candidate.release.notes.clone());
                        s.candidate = Some(candidate);
                        return self.publish(&app, &mut s, true);
                    }
                    s.offer(candidate.clone());
                    if s.should_auto_download(automatic) && authorized(&app) {
                        s.start_download();
                        self.pause.store(false, Ordering::Release);
                        let view = self.publish(&app, &mut s, true);
                        drop(s);
                        tauri::async_runtime::spawn_blocking(move || self.download(&app));
                        return view;
                    }
                    s.view.phase = Phase::Checking;
                    candidate
                }
            }
        };
        let dist = self.distribution.as_ref().expect("签名清单绑定了更新源");
        let transfer = self.transfer(dist, &candidate.release);
        let estimate = transfer.estimate(&self.pause);
        let mut s = self.lock();
        s.view.phase = Phase::Available;
        match estimate {
            Ok(progress) => s.view.apply_progress(progress),
            Err(e) => s.view.fail(e.to_string(), true),
        }
        s.waiting_for_license =
            s.should_auto_download(automatic) && s.view.phase == Phase::Available;
        if s.waiting_for_license && !authorized(&app) {
            // 公开版本检查不依赖授权，在启动授权判定完成前保留候选与下载意图。
            s.view.message = Some("授权通过后将自动下载，也可以稍后手动检查。".into());
        }
        let view = self.publish(&app, &mut s, true);
        drop(s);
        self.resume_authorized(&app);
        view
    }

    fn resume_authorized(self: &Arc<Self>, app: &AppHandle) {
        let mut s = self.lock();
        if s.waiting_for_license
            && s.view.phase == Phase::Available
            && s.view.mode == Mode::Auto
            && authorized(app)
        {
            s.start_download();
            self.pause.store(false, Ordering::Release);
            self.publish(app, &mut s, true);
            drop(s);
            let engine = self.clone();
            let app = app.clone();
            tauri::async_runtime::spawn_blocking(move || engine.download(&app));
        }
    }

    fn download(&self, app: &AppHandle) {
        let job = self.lock().candidate.clone();
        let mut can_resume = false;
        let result = (|| -> Result<Phase, String> {
            if !authorized(app) {
                return Err(BLOCKED.into());
            }
            let job = job.as_ref().ok_or(UNAVAILABLE)?;
            let dist = self.distribution.as_ref().ok_or(UNAVAILABLE)?;
            let transfer = self.transfer(dist, &job.release);
            let _ = transfer.prune();
            let mut last: Option<Instant> = None;
            let mut final_progress = None;
            let file = transfer.download(&self.pause, |p: Progress| {
                if last.is_none()
                    || last.is_some_and(|t| t.elapsed() >= Duration::from_millis(200))
                    || final_progress.is_some_and(|v: Progress| v.incremental != p.incremental)
                {
                    let mut s = self.lock();
                    if !self.pause.load(Ordering::Acquire) {
                        s.view.apply_progress(p);
                        s.view.message = None;
                        self.publish(app, &mut s, false);
                    }
                    last = Some(Instant::now());
                }
                final_progress = Some(p);
            });
            if let Some(progress) = final_progress {
                let mut s = self.lock();
                s.view.apply_progress(progress);
                if file.is_ok() {
                    s.view.message = Some("下载完成，正在核对更新签名…".into());
                    self.publish(app, &mut s, false);
                }
            }
            let path = match file {
                Err(creatoros_update_transfer::Error::Paused) => return Ok(Phase::Paused),
                Err(err) => {
                    can_resume = true;
                    return Err(err.to_string());
                }
                Ok(path) => path,
            };
            let verified = job
                .release
                .open_interruptible(&path, &dist.public_key, &self.pause);
            if self.pause.load(Ordering::Acquire) {
                return Ok(Phase::Paused);
            }
            verified?;
            if !authorized(app) {
                return Err(BLOCKED.into());
            }
            Ok(Phase::Ready)
        })();
        let mut s = self.lock();
        self.pause.store(false, Ordering::Release);
        match result {
            Ok(phase) => {
                s.view.phase = phase;
                s.view.message = None;
            }
            Err(message) => {
                if !can_resume {
                    s.candidate = None;
                }
                s.view.fail(message, can_resume);
            }
        }
        self.publish(app, &mut s, true);
    }
}

pub(crate) fn license_changed(app: &AppHandle) {
    if let Some(engine) = app.try_state::<Arc<Engine>>() {
        engine.resume_authorized(app);
    }
}

fn valid_caller(label: &str, url: &url::Url, port: u16) -> bool {
    label == "main"
        && url.scheme() == "http"
        && url.host_str() == Some("127.0.0.1")
        && url.port() == Some(port)
        && url.username().is_empty()
        && url.password().is_none()
}

fn authorized(app: &AppHandle) -> bool {
    let state = app.state::<LicenseState>();
    let allowed = state.0.last_decision.lock().ok().is_some_and(|decision| {
        decision
            .as_ref()
            .is_some_and(|d| d.licensed && !d.updates_blocked && !d.revoked)
    });
    allowed
}

#[tauri::command]
pub(crate) async fn desktop_update(
    app: AppHandle,
    window: WebviewWindow,
    action: Action,
    mode: Option<Mode>,
    automatic: Option<bool>,
    request_id: Option<u64>,
) -> Result<View, String> {
    let port = app.state::<LicenseState>().0.sidecar_port;
    if !valid_caller(
        window.label(),
        &window.url().map_err(|_| UNAVAILABLE)?,
        port,
    ) {
        return Err(UNAVAILABLE.into());
    }
    let engine = app.state::<Arc<Engine>>().inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        engine.dispatch(app, action, mode, automatic.unwrap_or(false), request_id)
    })
    .await
    .map_err(|_| "暂时无法完成更新操作，请稍后再试。".to_string())
}

#[cfg(test)]
mod tests;
