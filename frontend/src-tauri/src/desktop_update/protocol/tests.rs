use super::*;
use ed25519_dalek::{Signer, SigningKey};
use serde_json::{json, Value};

fn source() -> Source {
    Source::new(
        "creatoros-official",
        "cloud.aitongban.creatoros",
        "official",
        "darwin-aarch64",
        "1.2.0",
        None,
    )
    .unwrap()
}

fn fixture() -> (SigningKey, Value) {
    let key = SigningKey::from_bytes(&rand::random());
    let payload = json!({
        "schema":1,"packageRef":"creatoros-official","appIdentifier":"cloud.aitongban.creatoros",
        "expectedChannelRef":"official","channel":"stable","target":"darwin-aarch64",
        "version":"1.2.1","notes":"修复草稿保存","signature":"test-signature",
        "full":{"sha256":"a".repeat(64),"size":16000},"delta":null
    });
    (key, payload)
}

fn signed(key: &SigningKey, payload: &Value) -> Value {
    let bytes = serde_json::to_vec(payload).unwrap();
    let sig = key.sign(&[b"CreatorOS/desktop-update/v1\0".as_slice(), &bytes].concat());
    json!({"version":payload["version"],"notes":payload["notes"],"signature":payload["signature"],
        "url":format!("https://creatoros.aitongban.cloud/updates/v2/packages/creatoros-official/stable/darwin-aarch64/objects/{}",payload["full"]["sha256"].as_str().unwrap()),
        "creatoros":{"payload":STANDARD.encode(bytes),"signature":STANDARD.encode(sig.to_bytes())}})
}

fn decode(source: &Source, k: &SigningKey, m: &Value) -> Result<Option<Release>, String> {
    source.verify(
        &serde_json::to_vec(m).unwrap(),
        &k.verifying_key().to_bytes(),
    )
}

#[test]
fn valid_release_is_bound_to_its_compiled_application_and_target() {
    let (key, mut payload) = fixture();
    let update = decode(&source(), &key, &signed(&key, &payload))
        .unwrap()
        .unwrap();
    assert_eq!(update.version, "1.2.1");
    assert_eq!(update.notes, "修复草稿保存");
    for version in ["1.2.0", "1.1.9", "1.2.0-beta.9", "1.2.0+other-build"] {
        payload["version"] = json!(version);
        assert!(decode(&source(), &key, &signed(&key, &payload))
            .unwrap()
            .is_none());
    }
}

#[test]
fn signed_payload_cannot_cross_package_platform_channel_or_redirect() {
    let (key, payload) = fixture();
    for field in [
        "appIdentifier",
        "channel",
        "target",
        "packageRef",
        "expectedChannelRef",
        "other",
    ] {
        let mut changed = payload.clone();
        changed[field] = json!("unexpected");
        assert!(
            decode(&source(), &key, &signed(&key, &changed)).is_err(),
            "{field}"
        );
    }
    for field in ["notes", "signature", "url", "version"] {
        let mut changed = signed(&key, &payload);
        changed[field] = json!("https://example.org/open");
        assert!(decode(&source(), &key, &changed).is_err(), "{field}");
    }
    let mut changed = signed(&key, &payload);
    changed["creatoros"]["payload"] = json!(STANDARD.encode(b"{}"));
    assert!(decode(&source(), &key, &changed).is_err());
    let (another, _) = fixture();
    assert!(decode(&source(), &another, &signed(&key, &payload)).is_err());
}

#[test]
fn invalid_lengths_schema_and_overlarge_or_truncated_responses_are_refused() {
    let (key, payload) = fixture();
    for size in [0, 2_147_483_648u64] {
        let mut changed = payload.clone();
        changed["full"]["size"] = json!(size);
        assert!(decode(&source(), &key, &signed(&key, &changed)).is_err());
    }
    assert!(source()
        .verify(&vec![b'X'; 2 * 1024 * 1024 + 1], &[0; 32])
        .is_err());
    assert!(source().verify(b"{", &[0; 32]).is_err());
    let mut bad = payload;
    bad["schema"] = json!(2);
    assert!(decode(&source(), &key, &signed(&key, &bad)).is_err());
}

#[test]
fn channel_has_no_implicit_official_fallback_and_requires_a_fixed_https_origin() {
    let prefix = "https://updates.test/updates/v2/packages/demo/beta/latest.json";
    let channel = |url: Option<&str>| {
        Source::new(
            "demo",
            "cloud.app.demo",
            "channel1",
            "windows-x86_64",
            "2.0.0",
            url,
        )
    };
    assert_eq!(
        channel(Some(prefix)).unwrap().base.as_str(),
        "https://updates.test/updates/v2/packages/demo/beta/windows-x86_64/"
    );
    assert!(channel(None).is_err());
    for invalid in [
        "http://updates.test",
        "https://foo@updates.test",
        "https://updates.test:4915",
        "https://127.0.0.1",
        "https://[::1]",
    ] {
        assert!(channel(Some(&prefix.replace("https://updates.test", invalid))).is_err());
    }
    assert!(channel(Some(&prefix.replace("/demo/", "/other/"))).is_err());
    assert!(channel(Some(&format!("{prefix}?extra=yes"))).is_err());
    assert!(channel(Some(&prefix.replace("/beta/", "/../"))).is_err());
}
