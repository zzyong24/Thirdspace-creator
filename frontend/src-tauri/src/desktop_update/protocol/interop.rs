//! 仅测试：真实发布脚本 → 临时回环对象服务 → 正式传输库 → 两把独立公钥。
//! macOS 使用临时目录内的独立样本执行原子交换。始终不启动应用或安装器。
use super::*;
use creatoros_update_transfer::{Error, Response, Resume, Transfer, Transport};
use std::{
    io::{BufRead, BufReader},
    process::{Child, Command, Stdio},
    sync::atomic::AtomicBool,
};

struct Fixture {
    node: Child,
    local: String,
    client: Client,
    root: [u8; 32],
    updater_key: String,
    corrupt_recipe: bool,
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = self.node.stdin.take();
        let _ = self.node.wait();
    }
}

impl Transport for Fixture {
    fn get(&self, url: &Url, _resume: Option<Resume<'_>>) -> Result<Response, Error> {
        assert_eq!(url.host_str(), Some("creatoros.aitongban.cloud"));
        let response = self
            .client
            .get(format!("{}{}", self.local, url.path()))
            .header(
                "x-test-damage",
                if self.corrupt_recipe { "yes" } else { "no" },
            )
            .send()
            .unwrap()
            .error_for_status()
            .unwrap();
        Ok(Response::complete(response))
    }
}

#[test]
fn signed_cross_version_round_trip() {
    let root = tempfile::tempdir().unwrap();
    let mut node = Command::new("node")
        .arg(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../scripts/desktop/update-interop.mjs"
        ))
        .arg(root.path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let line = BufReader::new(node.stdout.take().unwrap())
        .lines()
        .next()
        .expect("发布样本未生成")
        .unwrap();
    let meta: serde_json::Value = serde_json::from_str(&line).unwrap();
    let mut fixture = Fixture {
        node,
        local: format!("http://127.0.0.1:{}", meta["port"].as_u64().unwrap()),
        client: Client::builder()
            .timeout(Duration::from_secs(30))
            .no_proxy()
            .build()
            .unwrap(),
        root: STANDARD
            .decode(meta["root"].as_str().unwrap())
            .unwrap()
            .try_into()
            .unwrap(),
        updater_key: meta["updaterKey"].as_str().unwrap().to_owned(),
        corrupt_recipe: false,
    };
    let paused = AtomicBool::new(false);
    for target in ["darwin-aarch64", "windows-x86_64"] {
        let source = Source::new(
            "creatoros-official",
            "cloud.aitongban.creatoros",
            "official",
            target,
            "1.2.0",
            None,
        )
        .unwrap();
        let bytes = fixture
            .client
            .get(format!(
                "{}{}latest.json",
                fixture.local,
                source.base.path()
            ))
            .send()
            .unwrap()
            .error_for_status()
            .unwrap()
            .bytes()
            .unwrap();
        let release = source.verify(&bytes, &fixture.root).unwrap().unwrap();
        let base = root.path().join("installed.tar.gz");
        let delta = release.delta.as_ref().expect("应生成可复用的增量");
        for damage in [false, true] {
            fixture.corrupt_recipe = damage;
            let cache = root.path().join(format!("cache-{target}-{damage}"));
            let transfer = Transfer {
                base_url: &source.base,
                cache_dir: &cache,
                sidecar: Some(&base),
                full: &release.full,
                delta: Some(delta),
            };
            let mut progress = transfer.estimate(&paused).unwrap();
            assert!(progress.incremental);
            let result = transfer
                .download_with(&fixture, &paused, |p| progress = p)
                .unwrap();
            let received = fixture
                .client
                .get(format!("{}/bytes", fixture.local))
                .send()
                .unwrap()
                .text()
                .unwrap()
                .parse::<u64>()
                .unwrap();
            assert_eq!(progress.downloaded_bytes, received);
            assert_eq!(progress.incremental, !damage);
            if !damage {
                assert!(received < release.full.size, "增量不能比全量大");
            } else {
                assert!(received >= release.full.size, "损坏指令应自动取完整包");
            }
            println!(
                "{target} 损坏={damage} 完整包={} 实际传输={received}",
                release.full.size
            );
            release
                .open_verified(&result, &fixture.updater_key)
                .unwrap();
            assert_eq!(
                std::fs::read(&result).unwrap(),
                std::fs::read(root.path().join(format!("{target}.expected"))).unwrap()
            );
            #[cfg(target_os = "macos")]
            if target == "darwin-aarch64" && std::env::consts::ARCH == "aarch64" {
                // 完整走落盘、解包、签名校验、原子交换和最终内容确认，绝不触碰已安装的应用。
                let sandbox = tempfile::tempdir_in(root.path()).unwrap();
                let current = sandbox.path().join("Test.app/Contents/MacOS");
                std::fs::create_dir_all(&current).unwrap();
                let exe = current.join("Fixture");
                std::fs::write(&exe, b"previous").unwrap();
                let prepared = super::super::install::Prepared::prepare_for_app(
                    &release,
                    &result,
                    &fixture.updater_key,
                    &paused,
                    exe.clone(),
                )
                .unwrap();
                assert_eq!(std::fs::read(&exe).unwrap(), b"previous");
                prepared.apply(false).unwrap();
                assert_eq!(
                    std::fs::read(&exe).unwrap(),
                    std::fs::read(root.path().join("Test.app/Contents/MacOS/Fixture")).unwrap()
                );
                assert_eq!(
                    std::fs::read(
                        sandbox
                            .path()
                            .join("Test.app/Contents/Resources/sidecar.tar.gz")
                    )
                    .unwrap(),
                    std::fs::read(root.path().join("sidecar.tar.gz")).unwrap()
                );
            }
            let mut altered = release.clone();
            altered.signature = meta["wrongSignature"].as_str().unwrap().to_owned();
            assert!(altered
                .open_verified(&result, &fixture.updater_key)
                .is_err());
            assert_eq!(transfer.estimate(&paused).unwrap().total_bytes, 0);
        }
    }
}
