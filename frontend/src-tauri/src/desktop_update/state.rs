//! 只持久化偏好和可复核的候选。关闭、重启或安装的授权不会跨进程重放。
use creatoros_update_transfer::Progress;
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File},
    io::{self, Read, Write},
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

const CHECK_INTERVAL: u64 = 6 * 60 * 60;
const SETTINGS: &str = "settings-v1.json";

pub(super) fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Mode {
    #[default]
    Auto,
    Notify,
    Manual,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Phase {
    #[default]
    Idle,
    Checking,
    Current,
    Available,
    Downloading,
    Paused,
    Ready,
    Installing,
    Repair,
    Error,
    Unavailable,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Action {
    Status,
    Check,
    Download,
    Pause,
    Install,
    SetMode,
    Defer,
    CancelDefer,
    CancelExit,
    ConfirmInstall,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub phase: Phase,
    pub mode: Mode,
    pub version: Option<String>,
    pub notes: Option<String>,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub full_bytes: u64,
    pub incremental: bool,
    pub message: Option<String>,
    pub install_on_exit: bool,
    pub can_resume: bool,
    pub revision: u64,
}

impl View {
    pub fn should_check(&self, automatic: bool, last: u64, time: u64) -> bool {
        !self.install_on_exit
            && !matches!(
                self.phase,
                Phase::Checking | Phase::Installing | Phase::Downloading | Phase::Repair
            )
            && (!automatic
                || (self.mode != Mode::Manual
                    && !matches!(self.phase, Phase::Ready | Phase::Paused)
                    && (last == 0 || last > time || time - last >= CHECK_INTERVAL)))
    }
    pub fn may_download(&self) -> bool {
        matches!(self.phase, Phase::Paused | Phase::Available)
            || (self.phase == Phase::Error && self.can_resume)
    }
    pub fn accept_install(&mut self) -> bool {
        if self.phase != Phase::Ready {
            return false;
        }
        self.install_on_exit = false;
        self.phase = Phase::Installing;
        self.message = Some("正在复核安装包和进行中的任务…".into());
        true
    }
    pub fn clear(&mut self, phase: Phase) {
        *self = Self {
            phase,
            mode: self.mode,
            revision: self.revision,
            ..Default::default()
        };
    }
    pub fn fail(&mut self, message: String, retry_download: bool) {
        self.phase = Phase::Error;
        self.install_on_exit = false;
        self.message = Some(message);
        self.can_resume = retry_download;
    }
    pub fn apply_progress(&mut self, progress: Progress) {
        self.downloaded_bytes = progress.downloaded_bytes;
        self.total_bytes = progress.total_bytes;
        self.incremental = progress.incremental;
    }
}

// 以后新增字段时，旧版本写下的文件缺少该字段也按默认值读取，不能因此整份作废并悄悄切到手动模式。
#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub(super) struct Preferences {
    pub mode: Mode,
    pub checked_at: u64,
    pub pending: Option<Pending>,
    // 只有实际运行的版本与目标匹配，才在下一次成功载入页面后报告更新完成。
    pub installing: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Pending {
    pub manifest: String,
    pub phase: Phase,
    pub incremental: bool,
    pub downloaded: u64,
    pub total: u64,
}

impl Pending {
    pub fn from_view(view: &View, manifest: String) -> Self {
        let phase = match view.phase {
            Phase::Ready | Phase::Installing => Phase::Ready,
            Phase::Downloading | Phase::Paused | Phase::Error => Phase::Paused,
            _ => Phase::Available,
        };
        Self {
            manifest,
            phase,
            incremental: view.incremental,
            downloaded: view.downloaded_bytes,
            total: view.total_bytes,
        }
    }
}

pub(super) fn directory_ok(path: &Path) -> io::Result<()> {
    let meta = fs::symlink_metadata(path)?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return Err(io::ErrorKind::InvalidData.into());
        }
    }
    if !meta.is_dir() {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(())
}

impl Preferences {
    pub fn load(dir: &Path) -> Self {
        let read = || -> io::Result<Preferences> {
            directory_ok(dir)?;
            let path = dir.join(SETTINGS);
            let meta = fs::symlink_metadata(&path)?;
            let limit = 4 * super::protocol::MAX_MANIFEST_BYTES as u64;
            if !meta.is_file() || meta.len() > limit {
                return Err(io::ErrorKind::InvalidData.into());
            }
            Ok(serde_json::from_reader(File::open(path)?.take(limit))?)
        };
        match read() {
            Ok(prefs) => prefs,
            Err(e) if e.kind() == io::ErrorKind::NotFound => Self::default(),
            // 偏好不可信时避免意外消耗网络。仍保留显式检查和切换模式。
            Err(_) => Self {
                mode: Mode::Manual,
                ..Default::default()
            },
        }
    }

    pub fn write(&self, dir: &Path) -> io::Result<()> {
        fs::create_dir_all(dir)?;
        directory_ok(dir)?;
        let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
        tmp.write_all(&serde_json::to_vec(self)?)?;
        tmp.as_file().sync_all()?;
        tmp.persist(dir.join(SETTINGS)).map_err(|e| e.error)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests;
