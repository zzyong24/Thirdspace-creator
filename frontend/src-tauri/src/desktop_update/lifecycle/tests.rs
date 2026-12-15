use super::*;
use std::cell::Cell;

#[test]
fn closing_requires_a_positive_bounded_receipt() {
    assert_eq!(receipt(200, br#"{"closed":true}"#), Ok(()));
    assert_eq!(receipt(409, br#"{"closed":false}"#), Err(StopFailure::Busy));
    for (status, bytes) in [
        (200, br#"{"closed":false}"#.as_slice()),
        (200, br#"{"ready":true}"#),
        (200, br#"{"closed":true,"extra":1}"#),
        (200, &vec![b' '; 257]),
        (200, br#"{"closed":true}garbage"#),
        (403, br#"{"closed":true}"#),
        (503, br#"{"closed":true}"#),
    ] {
        assert_eq!(receipt(status, bytes), Err(StopFailure::Unconfirmed));
    }
}

#[test]
fn no_install_or_restart_before_flush_and_exit_are_both_confirmed() {
    for flushed in [
        Err(StopFailure::Busy),
        Err(StopFailure::Unconfirmed),
        Ok(()),
    ] {
        let stopped = Cell::new(false);
        let out = stop_and_apply(
            flushed,
            || {
                stopped.set(true);
                Err(())
            },
            || panic!("不得提前安装"),
        );
        assert_eq!(stopped.get(), flushed.is_ok());
        assert!(!matches!(out, Ok(()) | Err(Recovery::Restart)));
    }
    assert!(matches!(
        stop_and_apply(
            Ok(()),
            || Ok(()),
            || Err(install::ApplyError::OriginalIntact("旧包未变".into()))
        ),
        Err(Recovery::Restart)
    ));
    #[cfg(target_os = "macos")]
    assert!(matches!(
        stop_and_apply(
            Ok(()),
            || Ok(()),
            || Err(install::ApplyError::Repair("回退失败".into()))
        ),
        Err(Recovery::Repair(_))
    ));
    assert!(stop_and_apply(Ok(()), || Ok(()), || Ok(())).is_ok());
}
