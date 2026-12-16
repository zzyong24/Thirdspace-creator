use super::*;

#[test]
fn automatic_checks_are_quiet_when_busy_recent_or_manual() {
    let mut state = View::default();
    assert!(state.should_check(true, 0, 123));
    assert!(!state.should_check(true, 100, 123));
    assert!(state.should_check(false, 100, 123));
    assert!(state.should_check(true, 124, 123)); // 校准系统时间后不永久停更
    state.mode = Mode::Manual;
    assert!(!state.should_check(true, 0, 123));
    assert!(state.should_check(false, 0, 123));
    state.mode = Mode::Notify;
    assert!(state.should_check(true, 0, 123));
    for phase in [
        Phase::Checking,
        Phase::Downloading,
        Phase::Installing,
        Phase::Ready,
        Phase::Paused,
    ] {
        state.phase = phase;
        assert!(!state.should_check(true, 0, 123));
    }
}

#[test]
fn one_update_at_a_time_and_pause_does_not_mean_install() {
    let mut state = View::default();
    assert!(!state.may_download());
    assert!(!state.accept_install());
    state.phase = Phase::Available;
    assert!(state.may_download());
    state.phase = Phase::Downloading;
    assert!(!state.may_download());
    assert!(!state.accept_install());
    state.phase = Phase::Paused;
    assert!(state.may_download());
    assert!(!state.accept_install());
    state.phase = Phase::Ready;
    state.install_on_exit = true;
    assert!(state.accept_install());
    assert!(!state.install_on_exit);
    assert!(!state.accept_install());
}

#[test]
fn error_retry_respects_which_phase_was_interrupted() {
    let mut state = View::default();
    state.fail("校验失败".into(), false);
    assert!(!state.may_download());
    state.fail("下载失败".into(), true);
    assert!(state.may_download());
    state.fail("更新已停用".into(), false);
    assert!(!state.may_download());
    assert_eq!(state.message.as_deref(), Some("更新已停用"));
}

#[test]
fn progress_updates_and_settings_round_trip_are_renderer_compatible() {
    let mut state = View {
        phase: Phase::Downloading,
        ..View::default()
    };
    state.apply_progress(Progress {
        downloaded_bytes: 42,
        total_bytes: 1024,
        incremental: true,
    });
    let value = serde_json::to_value(&state).unwrap();
    assert_eq!(value["downloadedBytes"], 42);
    assert_eq!(value["totalBytes"], 1024);
    assert_eq!(value["phase"], "downloading");
    assert_eq!(value["mode"], "auto");
    assert_eq!(value["installOnExit"], false);
    assert_eq!(value["incremental"], true);
    assert_eq!(value["canResume"], false);
    assert!(serde_json::from_str::<Action>("\"installFromUrl\"").is_err());
    assert!(serde_json::from_str::<Action>("\"confirmInstall\"").is_ok());
    let dir = tempfile::tempdir().unwrap();
    let prefs = Preferences {
        mode: Mode::Notify,
        checked_at: 42,
        ..Default::default()
    };
    prefs.write(dir.path()).unwrap();
    let after = Preferences::load(dir.path());
    assert_eq!(after.mode, Mode::Notify);
    assert_eq!(after.checked_at, 42);
    std::fs::write(dir.path().join("settings-v1.json"), b"{").unwrap();
    assert_eq!(Preferences::load(dir.path()).mode, Mode::Manual);
    // 旧文件缺少后来新增的字段时保留用户选择的模式。
    std::fs::write(dir.path().join("settings-v1.json"), br#"{"mode":"notify"}"#).unwrap();
    let older = Preferences::load(dir.path());
    assert_eq!(older.mode, Mode::Notify);
    assert_eq!(older.checked_at, 0);
}

#[test]
fn restart_preserves_user_pause_and_never_automatically_schedules_an_install() {
    let mut view = View {
        mode: Mode::Auto,
        phase: Phase::Paused,
        ..View::default()
    };
    let pending = Pending::from_view(&view, "signed".into());
    assert_eq!(pending.phase, Phase::Paused);
    view.phase = Phase::Installing;
    view.install_on_exit = true;
    let restored = Pending::from_view(&view, "signed".into());
    assert_eq!(restored.phase, Phase::Ready);
    assert!(!serde_json::to_string(&restored)
        .unwrap()
        .contains("installOnExit"));
    view.phase = Phase::Downloading;
    assert_eq!(
        Pending::from_view(&view, "signed".into()).phase,
        Phase::Paused
    );
}
