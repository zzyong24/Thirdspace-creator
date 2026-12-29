//! 桌面更新指令和可展示状态。页面只发送动作和要延后的版本，不持有安装凭据。
use super::{
    manifest::{self, Release, Result, INVALID},
    storage::{self, Store},
};
use serde::{Deserialize, Serialize};

#[derive(Clone, Deserialize, PartialEq)]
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
    RemindLater(String),
}

#[derive(Clone, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) enum Phase {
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
    pub(super) phase: Phase,
    pub(super) enabled: bool,
    pub(super) supported: bool,
    pub(super) version: Option<String>,
    pub(super) notes: Option<String>,
    #[serde(skip)]
    pub(super) digest: Option<String>,
    pub(super) downloaded: u64,
    pub(super) total: u64,
    pub(super) message: Option<&'static str>,
    // 只随界面初始化和延后回执返回，进度事件不读盘。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) reminder: Option<storage::Reminder>,
    // 仅冷却命中时随调用返回。不能把相对时间存进下一次读取的状态。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) check_after_ms: Option<u64>,
}

impl Status {
    pub(super) fn manual(version: String, manifest: &[u8]) -> Self {
        Self {
            phase: Phase::Manual,
            version: Some(version),
            notes: serde_json::from_slice(manifest)
                .ok()
                .and_then(|doc| manifest::notes(&doc)),
            ..Self::default()
        }
    }

    pub(super) fn remind_later(mut self, cache: &Store, version: &str) -> Result<Self> {
        if self.version.as_deref() != Some(version)
            || !matches!(
                self.phase,
                Phase::Manual
                    | Phase::Available
                    | Phase::Downloading
                    | Phase::Verifying
                    | Phase::Ready
                    | Phase::Error
            )
        {
            return Err(INVALID);
        }
        self.reminder = Some(cache.remind_later(version)?);
        Ok(self)
    }

    pub(super) fn from_release(phase: Phase, release: &Release) -> Self {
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
