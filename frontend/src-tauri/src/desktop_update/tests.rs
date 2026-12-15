use super::*;

#[test]
fn check_clicks_are_serialized_and_incomplete_checks_cannot_launch_an_install() {
    let mut s = Session::default();
    assert_eq!(
        s.begin(Action::Check, None, true),
        Work::Check { automatic: true }
    );
    assert_eq!(s.begin(Action::Check, None, false), Work::None);
    assert_eq!(s.begin(Action::Install, None, false), Work::None);
    assert!(!s.request_exit());
    assert_eq!(s.view.phase, Phase::Checking);
}

#[test]
fn exiting_without_an_explicit_request_never_installs() {
    let mut s = Session::default();
    s.view.phase = Phase::Ready;
    assert!(!s.request_exit());
    s.begin(Action::Defer, None, false);
    assert!(s.request_exit());
    assert_eq!(
        s.begin(Action::Install, None, false),
        Work::Install { restart: false }
    );
    assert!(!s.view.install_on_exit);
    assert_eq!(s.begin(Action::Install, None, false), Work::None);
    assert_eq!(s.begin(Action::ConfirmInstall, None, false), Work::None);
    assert!(s.confirmation.is_none());
}

#[test]
fn exit_and_install_can_be_vetoed_and_confirmation_is_single_use() {
    let mut s = Session::default();
    s.view.phase = Phase::Ready;
    s.begin(Action::Defer, None, false);
    assert!(s.request_exit());
    s.begin(Action::CancelExit, None, false);
    assert_eq!(s.view.phase, Phase::Ready);
    assert!(!s.view.install_on_exit);
    assert!(!s.request_exit());
    assert_eq!(
        s.begin(Action::Install, None, false),
        Work::Install { restart: true }
    );
    let rx = s.start_confirmation().unwrap();
    s.begin(Action::CancelExit, None, false);
    assert!(!rx.recv().unwrap());
    assert!(s.start_confirmation().is_none());
    s.view.phase = Phase::Ready;
    s.begin(Action::Install, None, false);
    let rx = s.start_confirmation().unwrap();
    s.begin(Action::ConfirmInstall, None, false);
    assert!(rx.recv().unwrap());
    assert!(s.confirmation.is_none());
    assert_eq!(s.begin(Action::ConfirmInstall, None, false), Work::None);
}

#[test]
fn an_early_cancel_never_becomes_an_install_when_staging_finishes() {
    let mut s = Session::default();
    s.view.phase = Phase::Ready;
    s.begin(Action::Install, None, false);
    s.begin(Action::CancelExit, None, false);
    assert!(s.start_confirmation().is_none());
}

#[test]
fn no_background_transfer_when_disabled_or_user_has_paused() {
    let mut s = Session::default();
    s.begin(Action::SetMode, Some(Mode::Manual), false);
    assert_eq!(s.begin(Action::Check, None, true), Work::None);
    s.begin(Action::SetMode, Some(Mode::Notify), false);
    assert_eq!(
        s.begin(Action::Check, None, true),
        Work::Check { automatic: true }
    );
    assert!(!s.should_auto_download(true));
    s.begin(Action::SetMode, Some(Mode::Auto), false);
    assert!(s.should_auto_download(true));
    assert!(!s.should_auto_download(false));
    s.view.phase = Phase::Paused;
    assert_eq!(s.begin(Action::Check, None, true), Work::None);
}

#[test]
fn ipc_window_must_be_main_on_the_managed_loopback_port() {
    let trusted = |label: &str, url: &str| valid_caller(label, &url.parse().unwrap(), 47777);
    assert!(trusted("main", "http://127.0.0.1:47777/settings"));
    assert!(!trusted("main", "http://127.0.0.1:47778/"));
    assert!(!trusted("main", "https://127.0.0.1:47777/"));
    assert!(!trusted(
        "main",
        "http://127.0.0.1:47777@other.invalid:47777/"
    ));
    assert!(!trusted("other", "http://127.0.0.1:47777/"));
}

#[test]
fn manual_rechecks_never_discard_a_paused_or_downloaded_build_on_network_failure() {
    for phase in [Phase::Paused, Phase::Ready] {
        let mut s = Session::default();
        s.view.phase = phase;
        s.view.downloaded_bytes = 7;
        s.view.total_bytes = 10;
        assert_eq!(s.begin(Action::Check, None, true), Work::None);
        assert_eq!(
            s.begin(Action::Check, None, false),
            Work::Check { automatic: false }
        );
        assert_eq!(s.begin(Action::Install, None, false), Work::None);
        assert_eq!(s.view.downloaded_bytes, 7);
        assert!(s.restore_checked(Some("断网".into())));
        assert_eq!(s.view.phase, phase);
        assert_eq!(s.view.downloaded_bytes, 7);
        assert_eq!(s.view.message.as_deref(), Some("断网"));
    }
}

#[test]
fn installation_is_confirmed_once_only_by_verified_target_startup() {
    let mut s = Session {
        installing: Some("1.2.3".into()),
        ..Default::default()
    };
    s.view.phase = Phase::Checking;
    assert!(!s.finish_startup("1.2.2"));
    assert!(s.installing.is_some());
    assert_eq!(s.view.phase, Phase::Checking);
    s.committing = true;
    assert!(!s.finish_startup("1.2.3"));
    s.committing = false;
    assert!(s.finish_startup("1.2.3"));
    assert!(s.installing.is_none());
    assert_eq!(s.view.phase, Phase::Current);
    assert!(!s.finish_startup("1.2.3"));
}

#[test]
fn changing_mode_or_manual_download_cancels_deferred_authorization_wait() {
    let mut s = Session {
        waiting_for_license: true,
        ..Default::default()
    };
    s.view.phase = Phase::Available;
    s.begin(Action::SetMode, Some(Mode::Notify), false);
    assert!(!s.waiting_for_license);
    s.waiting_for_license = true;
    s.begin(Action::Download, None, false);
    assert!(!s.waiting_for_license);
}
