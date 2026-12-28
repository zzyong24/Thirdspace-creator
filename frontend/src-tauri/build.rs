#[path = "src/release_integrity.rs"]
#[allow(dead_code)]
mod release_integrity;
mod secure_strings_build;
use base64::Engine as _;
use rand::RngCore as _;
use zeroize::Zeroize as _;

const VERDICT_KEY_BLOB_NAME: &str = "verdict-signing-key.bin";

fn decode_canonical_verdict_seed(value: &str) -> Result<[u8; 32], &'static str> {
    if value.is_empty() {
        return Err("缺少 CREATOROS_VERDICT_SIGNING_KEY_B64");
    }
    if value.trim() != value
        || value.contains('=')
        || !value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
    {
        return Err(
            "CREATOROS_VERDICT_SIGNING_KEY_B64 必须是无空白、无 padding 的 canonical base64url",
        );
    }
    let mut decoded = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(value)
        .map_err(|_| "CREATOROS_VERDICT_SIGNING_KEY_B64 不是合法 base64url")?;
    if decoded.len() != 32
        || base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(&decoded) != value
    {
        decoded.zeroize();
        return Err("CREATOROS_VERDICT_SIGNING_KEY_B64 必须解码为 32B Ed25519 seed");
    }
    let mut seed = [0u8; 32];
    seed.copy_from_slice(&decoded);
    decoded.zeroize();
    Ok(seed)
}

fn write_verdict_key_blob(out_dir: &std::path::Path, debug_build: bool) {
    let output_path = out_dir.join(VERDICT_KEY_BLOB_NAME);
    let configured = std::env::var("CREATOROS_VERDICT_SIGNING_KEY_B64").unwrap_or_default();
    let mut seed = match decode_canonical_verdict_seed(&configured) {
        Ok(seed) => seed,
        Err(_error) if debug_build && configured.is_empty() => {
            std::fs::write(&output_path, []).expect("T-656: 写入 debug 空 verdict key blob 失败");
            return;
        }
        Err(error) => panic!("T-656: {error}"),
    };

    // 同一个 OUT_DIR 的 seed 未变化时复用旧 blob，避免随机 mask 让 Cargo 每次都重编壳。
    if let Ok(existing) = std::fs::read(&output_path) {
        if existing.len() == 64
            && (0..32).all(|index| existing[index] ^ existing[index + 32] == seed[index])
        {
            seed.zeroize();
            return;
        }
    }

    let mut mask = [0u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut mask);
    let mut blob = [0u8; 64];
    blob[..32].copy_from_slice(&mask);
    for index in 0..32 {
        blob[index + 32] = seed[index] ^ mask[index];
    }
    std::fs::write(&output_path, blob).expect("T-656: 写入 verdict key blob 失败");
    seed.zeroize();
    mask.zeroize();
    blob.zeroize();
}

fn main() {
    // [T-575] 领取授权与应用内反馈均为包级能力。正式壳只读取构建期固化值，普通
    // build 缺省为关闭；debug 仍可由本机 env 指向 mock，不能把任意启动 env 变成
    // 生产后门。
    for name in [
        "CREATOROS_ENTITLEMENT_CLAIM_ENABLED",
        "CREATOROS_OWNED_DEVICES_ENABLED",
        "CREATOROS_PRODUCT_FEEDBACK_SUBMIT_ENABLED",
        "GROWTH_ENTITLEMENT_API_ORIGIN",
        "CREATOROS_FEEDBACK_OFFICIAL_ORIGINS",
        "CREATOROS_CLIENT_CONFIG_PULL_ENABLED",
        "CREATOROS_MODEL_BENEFITS_ENABLED",
        "CREATOROS_GROWTH_CLIENT_CONFIG_ORIGIN",
        "CREATOROS_GROWTH_CONFIG_PUBLIC_KEY_B64",
        "CREATOROS_GROWTH_CONFIG_KEY_ID",
        "CREATOROS_MODEL_CONFIGURATION_AUTHORITY",
    ] {
        println!("cargo:rerun-if-env-changed={name}");
    }
    let debug_build = std::env::var_os("CARGO_CFG_DEBUG_ASSERTIONS").is_some();
    let build_flag = |name: &str| {
        if std::env::var(name)
            .ok()
            .map(|value| value.trim() == "1")
            .unwrap_or(false)
        {
            "1"
        } else {
            "0"
        }
    };
    println!(
        "cargo:rustc-env=CREATOROS_BUILTIN_OWNED_DEVICES_ENABLED={}",
        build_flag("CREATOROS_OWNED_DEVICES_ENABLED")
    );
    let requested_claim_enabled = build_flag("CREATOROS_ENTITLEMENT_CLAIM_ENABLED");
    if !debug_build && requested_claim_enabled != "0" {
        panic!(
            "T-635: release/release-fast 等可分发构建的 CREATOROS_ENTITLEMENT_CLAIM_ENABLED 必须为 0"
        );
    }
    println!(
        "cargo:rustc-env=CREATOROS_BUILTIN_ENTITLEMENT_CLAIM_ENABLED={}",
        if debug_build {
            requested_claim_enabled
        } else {
            "0"
        }
    );
    println!(
        "cargo:rustc-env=CREATOROS_BUILTIN_PRODUCT_FEEDBACK_SUBMIT_ENABLED={}",
        build_flag("CREATOROS_PRODUCT_FEEDBACK_SUBMIT_ENABLED")
    );
    let client_config_pull_enabled = build_flag("CREATOROS_CLIENT_CONFIG_PULL_ENABLED");
    println!(
        "cargo:rustc-env=CREATOROS_BUILTIN_CLIENT_CONFIG_PULL_ENABLED={client_config_pull_enabled}"
    );
    println!(
        "cargo:rustc-env=CREATOROS_BUILTIN_MODEL_BENEFITS_ENABLED={}",
        build_flag("CREATOROS_MODEL_BENEFITS_ENABLED")
    );
    let profile = std::env::var("PROFILE").unwrap_or_else(|_| "debug".to_string());
    let requested_authority = std::env::var("CREATOROS_MODEL_CONFIGURATION_AUTHORITY")
        .unwrap_or_default()
        .trim()
        .to_string();
    let model_configuration_authority = if profile == "release" {
        if !requested_authority.is_empty() && requested_authority != "managed_locked" {
            panic!("正式构建 CREATOROS_MODEL_CONFIGURATION_AUTHORITY 只允许 managed_locked");
        }
        "managed_locked"
    } else {
        match requested_authority.as_str() {
            "" | "local" => "local",
            "managed_locked" => "managed_locked",
            _ => panic!("CREATOROS_MODEL_CONFIGURATION_AUTHORITY 只允许 local 或 managed_locked"),
        }
    };
    println!(
        "cargo:rustc-env=CREATOROS_BUILTIN_MODEL_CONFIGURATION_AUTHORITY={model_configuration_authority}"
    );
    let growth_origin = std::env::var("GROWTH_ENTITLEMENT_API_ORIGIN")
        .unwrap_or_default()
        .trim()
        .to_string();
    if !growth_origin.is_empty() && growth_origin != "https://growth.aitongban.cloud" {
        panic!("GROWTH_ENTITLEMENT_API_ORIGIN 只允许空值或 https://growth.aitongban.cloud");
    }
    println!("cargo:rustc-env=CREATOROS_BUILTIN_GROWTH_ENTITLEMENT_API_ORIGIN={growth_origin}");
    let feedback_official_origins = std::env::var("CREATOROS_FEEDBACK_OFFICIAL_ORIGINS")
        .unwrap_or_default()
        .trim()
        .to_string();
    if !feedback_official_origins.is_empty()
        && feedback_official_origins != "https://growth.aitongban.cloud"
    {
        panic!("CREATOROS_FEEDBACK_OFFICIAL_ORIGINS 只允许空值或 https://growth.aitongban.cloud");
    }
    println!(
        "cargo:rustc-env=CREATOROS_BUILTIN_FEEDBACK_OFFICIAL_ORIGINS={feedback_official_origins}"
    );
    let client_config_origin = std::env::var("CREATOROS_GROWTH_CLIENT_CONFIG_ORIGIN")
        .unwrap_or_default()
        .trim()
        .to_string();
    if !client_config_origin.is_empty() && client_config_origin != "https://growth.aitongban.cloud"
    {
        panic!("CREATOROS_GROWTH_CLIENT_CONFIG_ORIGIN 只允许空值或 https://growth.aitongban.cloud");
    }
    println!(
        "cargo:rustc-env=CREATOROS_BUILTIN_GROWTH_CLIENT_CONFIG_ORIGIN={client_config_origin}"
    );
    let growth_config_public_key = std::env::var("CREATOROS_GROWTH_CONFIG_PUBLIC_KEY_B64")
        .unwrap_or_default()
        .trim()
        .to_string();
    if growth_config_public_key.contains('\r') || growth_config_public_key.contains('\n') {
        panic!("CREATOROS_GROWTH_CONFIG_PUBLIC_KEY_B64 不得包含换行");
    }
    if client_config_pull_enabled == "1" {
        if client_config_origin != "https://growth.aitongban.cloud" {
            panic!("T-679: 开启渠道配置拉取时必须配置正式 Growth origin");
        }
        let mut decoded = base64::engine::general_purpose::STANDARD
            .decode(&growth_config_public_key)
            .unwrap_or_else(|_| panic!("T-679: Growth 配置验签公钥不是合法标准 base64"));
        if decoded.len() != 32 {
            decoded.zeroize();
            panic!("T-679: Growth 配置验签公钥必须解码为 32B Ed25519 公钥");
        }
        decoded.zeroize();
    }
    println!(
        "cargo:rustc-env=CREATOROS_BUILTIN_GROWTH_CONFIG_PUBLIC_KEY_B64={growth_config_public_key}"
    );
    let growth_config_key_id = std::env::var("CREATOROS_GROWTH_CONFIG_KEY_ID")
        .unwrap_or_default()
        .trim()
        .to_string();
    if !growth_config_key_id.is_empty()
        && !growth_config_key_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-'))
    {
        panic!("CREATOROS_GROWTH_CONFIG_KEY_ID 只能使用 ASCII locator");
    }
    if client_config_pull_enabled == "1" && growth_config_key_id.is_empty() {
        panic!("T-679: 开启渠道配置拉取时 CREATOROS_GROWTH_CONFIG_KEY_ID 不能为空");
    }
    println!("cargo:rustc-env=CREATOROS_BUILTIN_GROWTH_CONFIG_KEY_ID={growth_config_key_id}");
    // T-1273：只在release构建使用随机mask；dev无需随机材料或运行时解码。
    println!("cargo:rerun-if-changed=secure_strings_build.rs");
    let secure_strings_out = std::path::PathBuf::from(
        std::env::var_os("OUT_DIR").expect("Cargo必须提供OUT_DIR"));
    let mut secure_strings_key = [0u8; 32];
    if !debug_build { rand::rngs::OsRng.fill_bytes(&mut secure_strings_key); }
    secure_strings_build::write_secure_strings(&secure_strings_out, debug_build,
        &growth_config_public_key, &growth_config_key_id, secure_strings_key);
    secure_strings_key.zeroize();


    // [T-656] 签名 seed 只在 build.rs 内严格解析，壳只 include OUT_DIR 的 mask + XOR blob。
    // release/release-fast 缺失或非法均 fail-closed；debug 无 key 保留本地开发能力。
    println!("cargo:rerun-if-env-changed=CREATOROS_VERDICT_SIGNING_KEY_B64");
    let verdict_out_dir =
        std::path::PathBuf::from(std::env::var_os("OUT_DIR").expect("Cargo 必须提供 OUT_DIR"));
    write_verdict_key_blob(&verdict_out_dir, debug_build);
    let product_identity_path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("product-identity.json");
    println!("cargo:rerun-if-changed={}", product_identity_path.display());
    let product_manifest_json = std::fs::read_to_string(&product_identity_path)
        .expect("T-635: 缺 frontend/product-identity.json canonical build input");
    let product_manifest_json = product_manifest_json.trim();
    let product_manifest: serde_json::Value = serde_json::from_str(product_manifest_json)
        .expect("T-635: product-identity.json 必须是合法 JSON");
    let product_object = product_manifest
        .as_object()
        .expect("T-635: ProductManifest 必须是 JSON object");
    if product_object.len() != 4
        || product_manifest["schema"] != "thirdspace-product-manifest/v1"
        || product_manifest["productRef"] != "creatoros"
        || product_manifest["appIdentifier"] != "cloud.aitongban.creatoros"
        || product_manifest["projectKey"] != "creatoros"
    {
        panic!("T-635: canonical ProductManifest 字段、值或 exact shape 非法");
    }
    let canonical_project_key = product_manifest["projectKey"]
        .as_str()
        .expect("T-635: ProductManifest projectKey 必须为 string");
    let product_ref = product_manifest["productRef"]
        .as_str()
        .expect("T-635: ProductManifest productRef 必须为 string");
    let canonical_app_identifier = product_manifest["appIdentifier"]
        .as_str()
        .expect("T-635: ProductManifest appIdentifier 必须为 string");
    println!("cargo:rerun-if-env-changed=CREATOROS_PACKAGE_IDENTITY_PATH");
    let package_identity_json = std::env::var("CREATOROS_PACKAGE_IDENTITY_PATH")
        .ok()
        .filter(|path| !path.trim().is_empty())
        .map(|path| {
            println!("cargo:rerun-if-changed={path}");
            std::fs::read_to_string(path).expect("T-694: 无法读取渠道 PackageIdentity")
        });
    let package_identity: Option<serde_json::Value> = package_identity_json
        .as_deref()
        .map(|json| serde_json::from_str(json).expect("T-694: PackageIdentity 必须是合法 JSON"));
    let package_text = |key: &str, fallback: &str| -> String {
        package_identity
            .as_ref()
            .and_then(|value| value.get(key))
            .and_then(|value| value.as_str())
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .unwrap_or(fallback)
            .to_string()
    };
    let app_identifier = package_text("appIdentifier", canonical_app_identifier);
    let package_display_name = package_text("displayName", "CreatorOS");
    let keychain_service = package_text("keychainService", "com.creatoros.desktop");
    let package_ref = package_text("packageRef", "creatoros-official");
    let expected_channel_ref = package_text("expectedChannelRef", "official");
    // 渠道仅从本次编译用的 PackageIdentity 获取地址，运行环境不能切换更新源。
    let update_endpoint = if package_identity.is_none() {
        "https://creatoros.aitongban.cloud/updates/latest.json".to_string()
    } else {
        package_text("updateEndpoint", "")
    };
    assert!(!update_endpoint.chars().any(char::is_control), "更新入口含非法字符");
    println!("cargo:rustc-env=CREATOROS_BUILTIN_UPDATE_ENDPOINT={update_endpoint}");

    // [T-635] projectKey 是产品级 identity（不是渠道 identity）。任何关闭 debug
    // assertions 的构建都属于可分发边界（含 release/release-fast/NSIS candidate），必须 exact
    // 为 creatoros；只有 tauri dev/debug 可以使用显式的本机 key。
    println!("cargo:rerun-if-env-changed=CREATOROS_LICENSE_PROJECT_KEY");
    let project_key = std::env::var("CREATOROS_LICENSE_PROJECT_KEY")
        .unwrap_or_default()
        .trim()
        .to_string();
    if !debug_build && project_key != canonical_project_key {
        panic!(
            "T-635: 可分发构建 CREATOROS_LICENSE_PROJECT_KEY 必须 exact 为 creatoros（missing/test/其它产品均拒绝）"
        );
    }
    if debug_build
        && !project_key.is_empty()
        && !project_key
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-'))
    {
        panic!("T-635: debug CREATOROS_LICENSE_PROJECT_KEY 只能使用 ASCII locator");
    }
    let built_in_project_key = if debug_build {
        project_key.as_str()
    } else {
        canonical_project_key
    };
    println!("cargo:rustc-env=CREATOROS_BUILTIN_LICENSE_PROJECT_KEY={built_in_project_key}");
    println!("cargo:rustc-env=CREATOROS_BUILTIN_PRODUCT_REF={product_ref}");
    println!("cargo:rustc-env=CREATOROS_BUILTIN_APP_IDENTIFIER={app_identifier}");
    println!("cargo:rustc-env=CREATOROS_BUILTIN_PACKAGE_DISPLAY_NAME={package_display_name}");
    println!("cargo:rustc-env=CREATOROS_BUILTIN_KEYCHAIN_SERVICE={keychain_service}");
    println!("cargo:rustc-env=CREATOROS_BUILTIN_PACKAGE_REF={package_ref}");
    println!("cargo:rustc-env=CREATOROS_BUILTIN_EXPECTED_CHANNEL_REF={expected_channel_ref}");
    println!("cargo:rustc-env=CREATOROS_BUILTIN_PRODUCT_MANIFEST_JSON={product_manifest_json}");
    let out_dir =
        std::path::PathBuf::from(std::env::var_os("OUT_DIR").expect("Cargo 必须提供 OUT_DIR"));
    std::fs::write(
        out_dir.join("product-manifest.json"),
        product_manifest_json.as_bytes(),
    )
    .expect("T-635: 写入编译期 ProductManifest 失败");

    write_release_integrity(&out_dir, debug_build);

    // [T-372 L2 / T-487 RAT-PKG-05] sidecar 入口完整性:全平台构建期都对
    // src-tauri/sidecar.tar.gz 算 SHA-256,
    // 经 rustc-env 编进二进制(lib.rs 解压前比对,不匹配拒绝 spawn)。
    //   · beforeBuildCommand(build-sidecar.mjs)先产 tarball,再进 cargo 构建 → 此处必能读到;
    //   · dev(cargo check / 无 tarball)→ 注入空串,运行时对 dev 源目录诚实跳过校验(有日志)。
    //   诚实边界(SPEC §9 gate-F4):此哈希只防 **JS 层篡改**;patch Rust 二进制本身可绕,
    //   不假装形成全链路防篡改。
    fn sha256_file(path: &std::path::Path) -> String {
        use sha2::{Digest, Sha256};
        use std::io::Read as _;

        let mut file = match std::fs::File::open(path) {
            Ok(file) => file,
            Err(_) => return String::new(),
        };
        let mut hasher = Sha256::new();
        // [T-446] 关键:Windows 默认线程栈只有 1MB(Linux/mac 是 8MB)。栈上分配 [0u8; 1024*1024]
        //   会**直接吃光整个栈**,build.rs 进程 STATUS_STACK_OVERFLOW(0xc00000fd)。改用 vec!
        //   在堆上分配。CI 与本机 Windows 均命中此坑。
        let mut buf = vec![0_u8; 1024 * 1024];
        loop {
            match file.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => hasher.update(&buf[..n]),
                Err(_) => return String::new(),
            }
        }
        hasher
            .finalize()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>()
    }

    let manifest_dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
    let tarball = manifest_dir.join("sidecar.tar.gz");
    let target_os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    // 当前生产配置与 build-sidecar 均为全平台 tar。Windows 不能再注入空哈希，否则安装包
    // 虽携带 tar，运行时却会把正式构建误判成 dev 并跳过完整性校验。
    let hash = sha256_file(&tarball);
    if !debug_build && hash.is_empty() { panic!("T-1273: release必须固化既有SHA缓存戳，不允许空hash降级"); }
    println!("cargo:rustc-env=CREATOROS_SIDECAR_SHA256={hash}");
    println!("cargo:rerun-if-changed=sidecar.tar.gz");

    // Windows 安装期物化目录的快速入口校验。只读 server.js，不再每次启动读大 tar；
    // 这是入口硬校验，另有完整性清单抽样，不假装逐一验签全部运行时文件。
    let entry = manifest_dir
        .join("sidecar")
        .join("frontend")
        .join("server.js");
    let entry_hash = sha256_file(&entry);
    println!("cargo:rustc-env=CREATOROS_SIDECAR_ENTRY_SHA256={entry_hash}");
    println!("cargo:rerun-if-changed=sidecar/frontend/server.js");

    // Windows 安装器从归档内的 CLI 恢复同一份 Node。锚点仍是原 externalBin 构建输入，
    // 正式、渠道和已签胶囊均在编译前准备 CLI；不能用缺失的文件或客户端缓存自证。
    if target_os == "windows" && !debug_build {
        let binary = package_text("binaryName", "CreatorOS");
        assert!(
            !binary.eq_ignore_ascii_case("creatoros-server")
                && !binary.eq_ignore_ascii_case("creatoros-server.exe"),
            "应用名与 Windows 服务进程冲突"
        );
        let target = std::env::var("TARGET").expect("缺少 Windows 构建目标");
        let host = manifest_dir.join("binaries").join(format!("creatoros-server-{target}.exe"));
        let cli = manifest_dir.join("sidecar/cli/node.exe");
        println!("cargo:rerun-if-changed={}", host.display());
        println!("cargo:rerun-if-changed={}", cli.display());
        let expected = sha256_file(&host);
        assert!(
            !expected.is_empty() && host.symlink_metadata().is_ok_and(|m| m.is_file() && m.len() > 0),
            "Windows 宿主输入必须是可读取的非空普通文件"
        );
        assert!(
            cli.symlink_metadata().is_ok_and(|m| m.is_file() && m.len() > 0),
            "Windows CLI 输入必须是可读取的非空普通文件"
        );
        assert_eq!(sha256_file(&cli), expected, "Windows 服务和 CLI 的 Node 不一致");
        println!("cargo:rustc-env=CREATOROS_WINDOWS_NODE_SHA256={expected}");
    }

    // [T-450] 完整性抽样清单：把 sidecar/ 下关键文件(.jsc + stub .js + app 路由 + native
    // dylib/dll/.node + instrumentation.js)的 SHA-256 打包成 blob,写到 $OUT_DIR/
    // integrity-manifest.bin。运行时 lib.rs 根据 machine_id+hour 派生 seed 抽 N=12 项校验。
    //   · 目标:攻击者 patch 任意 .jsc 或 native binding 后被抽样命中 → 拒 spawn。
    //   · 诚实边界:攻击者仍可 patch 本 build.rs 生成逻辑或 lib.rs 校验逻辑本身(SPEC ladder
    //     §9 认可);抽样 + 秘密 seed 只把静态盘点门槛从「grep 一个 verify_file_sha256 调用」
    //     抬到「运行时动态派生一组不可预测索引」。
    //   · 构建时序:package.mjs 已经跑完 build-sidecar → obfuscate → bytecode → decoy →
    //     legal-stamp,然后 tauri build 触发 cargo → 本文件；故 build.rs 看到的 sidecar/
    //     是**最终态**(混淆+字节码后)。
    //   · dev / cargo check:sidecar/ 不存在 → 生成空 manifest;lib.rs 见空 manifest 诚实
    //     Err(与 CREATOROS_SIDECAR_SHA256 空串同款语义,不静默通过)。
    let sidecar_root = manifest_dir.join("sidecar");
    generate_integrity_manifest(&sidecar_root, &target_os);
    println!("cargo:rerun-if-changed=sidecar");

    // [T-408] 主窗口是 sidecar 远程 http origin(WebviewUrl::External),Tauri v2 ACL 对远程
    // origin 的 app 自定义命令**默认全拒**("Command license_activate not allowed by ACL",
    // 2026-07-18 真机实锤)。app 命令的权限不会自动存在——必须在此声明,tauri-build 才会
    // 自动生成 `allow-<command>` / `deny-<command>` 权限,供 capabilities/remote-sidecar.json
    // 显式引用放行。此处命令集必须与 generate_handler 的远程页可调用子集保持一致。
    if debug_build {
        // 裸cargo check/test也不要求release签名文件；保留其它资源与调用方配置。
        let mut overrides: serde_json::Value = std::env::var("TAURI_CONFIG")
            .map(|json| serde_json::from_str(&json).expect("TAURI_CONFIG必须是合法JSON"))
            .unwrap_or_else(|_| serde_json::json!({}));
        let base: serde_json::Value = serde_json::from_str(include_str!("tauri.conf.json"))
            .expect("Tauri基础配置必须是合法JSON");
        let mut resources = overrides.pointer("/bundle/resources").cloned()
            .unwrap_or_else(|| base["bundle"]["resources"].clone());
        if let Some(paths) = resources.as_array_mut() {
            paths.retain(|path| path.as_str() != Some("sidecar.tar.gz.sig"));
            if overrides.get("bundle").is_none() || overrides["bundle"].is_null() {
                overrides["bundle"] = serde_json::json!({});
            }
            overrides["bundle"]["resources"] = resources;
            std::env::set_var("TAURI_CONFIG", overrides.to_string());
        }
    }
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "desktop_update",
            "license_activate",
            "license_restore_saved",
            "license_check",
            // [T-748] 设置页在 remote sidecar origin 调用的本地激活重置。
            "license_reset_local",
            "entitlement_claim_start",
            "entitlement_claim_poll",
            "entitlement_claim_resume",
            "license_last_decision",
            // [T-396c] 版本检查(渠道化更新流:检查 + 跳渠道链接,替代 updater 插件 check)。
            "license_latest_version",
        ]),
    ))
    .expect("tauri_build 失败");
}

// [T-450] 生成完整性清单 blob。格式:
//   [magic:4B = "CIm1"] [record_count:u32 LE] { [path_len:u16 LE][utf8 path][hash:32B] }*
// 除 magic 4B 外,整个 blob 用 XOR-mask(以 obfstr 保护的 16B 密钥循环 XOR)——lib.rs 读时
// 反 XOR 再 parse。XOR 不是加密,只是让 `strings` 一眼看不到 manifest 里的路径列表(抬 recon
// 门槛)。obfstr 编译期混淆密钥常量,静态 grep 不到明文。
//
// walk 范围($3.1):
//   · frontend/server.js
//   · frontend/.next/server/**/*.{js,jsc}
//   · sidecar/lib/**/*.{dylib,so,dll}(mac dylib + win dll)
//   · frontend/node_modules/.pnpm/**/onnxruntime*.{dylib,dll,so}
//   · frontend/node_modules/.pnpm/**/build/Release/*.node
//   · frontend/instrumentation.js(如存在)
// 明确排除:Chromium 浏览器二进制 + ffmpeg 静态(数百 MB,冷启动 hash 破 UX)。
fn generate_integrity_manifest(sidecar_root: &std::path::Path, target_os: &str) {
    use sha2::{Digest, Sha256};
    use std::io::{Read as _, Write as _};

    let out_dir = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
    let manifest_path = out_dir.join("integrity-manifest.bin");

    // 若 sidecar/ 不存在(dev / cargo check)→ 写空 manifest。lib.rs 见 record_count=0 诚实
    // Err(与既有 CREATOROS_SIDECAR_SHA256 空串同款语义,不静默通过)。
    if !sidecar_root.is_dir() {
        write_empty_manifest(&manifest_path);
        return;
    }

    let mut records: Vec<(String, [u8; 32])> = Vec::new();

    let include_extensions: &[&str] = &["js", "jsc"];
    let native_extensions: &[&str] = if target_os == "windows" {
        &["dll"]
    } else if target_os == "macos" {
        &["dylib"]
    } else {
        &["so"]
    };

    // 1) frontend/server.js + frontend/.next/server/**/*.{js,jsc}
    let js_root = sidecar_root.join("frontend").join(".next").join("server");
    if js_root.is_dir() {
        walk_files(&js_root, sidecar_root, include_extensions, &mut records);
    }
    let server_js = sidecar_root.join("frontend").join("server.js");
    if server_js.is_file() {
        add_file(&server_js, sidecar_root, &mut records);
    }
    let instrumentation = sidecar_root.join("frontend").join("instrumentation.js");
    if instrumentation.is_file() {
        add_file(&instrumentation, sidecar_root, &mut records);
    }

    // 2) sidecar/lib/*.{dylib|dll|so}(co-ship 的 native runtime + 依赖 dylib)
    let lib_dir = sidecar_root.join("lib");
    if lib_dir.is_dir() {
        walk_files(&lib_dir, sidecar_root, native_extensions, &mut records);
    }

    // 3) legacy .pnpm/** native binding；新 Windows 分层 runtime 则直接从
    //    layers/local-ai/vendor 扫 `.node` / DLL。两种布局只会命中其一。
    let pnpm_root = sidecar_root
        .join("frontend")
        .join("node_modules")
        .join(".pnpm");
    if pnpm_root.is_dir() {
        walk_pnpm_natives(&pnpm_root, sidecar_root, native_extensions, &mut records);
    }
    let layered_native_root = sidecar_root.join("layers").join("local-ai").join("vendor");
    if layered_native_root.is_dir() {
        walk_native_leaf(
            &layered_native_root,
            sidecar_root,
            native_extensions,
            &mut records,
        );
    }

    // hash 计算辅助闭包:sha256 一个文件。跟 sha256_file 语义同,单独维护是因为这里返回原始
    // 32B 而非 hex 字符串(manifest 直接存二进制,更紧凑)。
    fn sha256_bytes(path: &std::path::Path) -> Option<[u8; 32]> {
        let mut file = std::fs::File::open(path).ok()?;
        let mut hasher = Sha256::new();
        // [T-446] 同 sha256_file:堆分配,防 Windows 1MB 线程栈爆栈。
        let mut buf = vec![0_u8; 1024 * 1024];
        loop {
            let n = file.read(&mut buf).ok()?;
            if n == 0 {
                break;
            }
            hasher.update(&buf[..n]);
        }
        Some(hasher.finalize().into())
    }
    fn add_file(
        abs: &std::path::Path,
        root: &std::path::Path,
        records: &mut Vec<(String, [u8; 32])>,
    ) {
        if !abs.is_file() {
            return;
        }
        let Ok(rel) = abs.strip_prefix(root) else {
            return;
        };
        // 统一用 posix `/` 分隔;运行时 lib.rs join 时按平台还原。
        let rel_posix = rel
            .components()
            .map(|c| c.as_os_str().to_string_lossy().into_owned())
            .collect::<Vec<_>>()
            .join("/");
        if let Some(hash) = sha256_bytes(abs) {
            records.push((rel_posix, hash));
        }
    }
    fn walk_files(
        dir: &std::path::Path,
        root: &std::path::Path,
        exts: &[&str],
        records: &mut Vec<(String, [u8; 32])>,
    ) {
        let Ok(rd) = std::fs::read_dir(dir) else {
            return;
        };
        for entry in rd.flatten() {
            let p = entry.path();
            let Ok(ft) = entry.file_type() else { continue };
            if ft.is_symlink() {
                continue; // 不跟随 pnpm symlink,防污染
            }
            if ft.is_dir() {
                walk_files(&p, root, exts, records);
                continue;
            }
            if !ft.is_file() {
                continue;
            }
            let matches = p
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| exts.iter().any(|x| e.eq_ignore_ascii_case(x)))
                .unwrap_or(false);
            if matches {
                add_file(&p, root, records);
            }
        }
    }
    fn walk_pnpm_natives(
        pnpm_root: &std::path::Path,
        root: &std::path::Path,
        native_exts: &[&str],
        records: &mut Vec<(String, [u8; 32])>,
    ) {
        // .pnpm 下每个 <name>@<ver>/node_modules/<pkg>/(build/Release/*.node | *.dylib|dll|so)
        let Ok(rd) = std::fs::read_dir(pnpm_root) else {
            return;
        };
        for entry in rd.flatten() {
            let entry_dir = entry.path();
            let name = entry.file_name();
            let name_str = name.to_string_lossy();
            let is_onnx = name_str.starts_with("onnxruntime-");
            if !is_onnx && !name_str.contains("sharp") && !name_str.contains("photon") {
                // 只挑最关键的几家 native binding(onnxruntime/sharp/photon-node),避免全 .pnpm
                // walk 让 manifest 撑大。是否放行由包名前缀判断,不覆盖不受信任的三方 .node。
                continue;
            }
            walk_native_leaf(&entry_dir, root, native_exts, records);
        }
    }
    fn walk_native_leaf(
        dir: &std::path::Path,
        root: &std::path::Path,
        native_exts: &[&str],
        records: &mut Vec<(String, [u8; 32])>,
    ) {
        let Ok(rd) = std::fs::read_dir(dir) else {
            return;
        };
        for entry in rd.flatten() {
            let p = entry.path();
            let Ok(ft) = entry.file_type() else { continue };
            if ft.is_symlink() {
                continue;
            }
            if ft.is_dir() {
                walk_native_leaf(&p, root, native_exts, records);
                continue;
            }
            if !ft.is_file() {
                continue;
            }
            let matches = p
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| {
                    e.eq_ignore_ascii_case("node")
                        || native_exts.iter().any(|x| e.eq_ignore_ascii_case(x))
                })
                .unwrap_or(false);
            if matches {
                add_file(&p, root, records);
            }
        }
    }

    // 稳定排序:build 之间字节等价(路径排序)——避免 CI 上因 readdir 顺序差异导致 manifest
    // hash 变;也让抽样索引跨 CI 可复现。
    records.sort_by(|a, b| a.0.cmp(&b.0));

    // 序列化(未 XOR):magic(4) + count(4) + records
    let mut plain: Vec<u8> = Vec::with_capacity(4 + 4 + records.len() * (2 + 60 + 32));
    plain.extend_from_slice(b"CIm1");
    plain.extend_from_slice(&(records.len() as u32).to_le_bytes());
    for (rel, hash) in &records {
        let bytes = rel.as_bytes();
        plain.extend_from_slice(&(bytes.len() as u16).to_le_bytes());
        plain.extend_from_slice(bytes);
        plain.extend_from_slice(hash);
    }

    // XOR-mask(magic 4B 明,后续全 XOR)。XOR 密钥用一段稳定的静态 pattern(build 期字面
    // 常量;运行时 lib.rs 会同款 obfstr 藏这 16B 密钥,不出现在二进制静态段)。
    //   注意:这里 build.rs 里**不能**用 obfstr(build-dep,不引 obfstr);build 期就用明文
    //   常量。攻击者要 unmask 得先在 Rust 壳里找到那 16B 密钥的 obfstr 藏点——那正是运行
    //   时的活。
    const XOR_KEY: [u8; 16] = [
        0x3a, 0x9f, 0x21, 0x7c, 0x55, 0xe0, 0x0b, 0x8d, 0x46, 0x12, 0xa8, 0xd3, 0x67, 0xbe, 0x1e,
        0x94,
    ];
    let mut masked = plain.clone();
    for (i, byte) in masked.iter_mut().enumerate().skip(4) {
        *byte ^= XOR_KEY[(i - 4) % 16];
    }

    let mut f = match std::fs::File::create(&manifest_path) {
        Ok(f) => f,
        Err(e) => {
            eprintln!("[build.rs][T-450] 写 integrity-manifest.bin 失败: {e}");
            return;
        }
    };
    if let Err(e) = f.write_all(&masked) {
        eprintln!("[build.rs][T-450] 写 integrity-manifest.bin 失败: {e}");
        return;
    }
    eprintln!(
        "[build.rs][T-450] integrity-manifest.bin 生成: {} 条,{} bytes",
        records.len(),
        masked.len()
    );
}

fn write_empty_manifest(path: &std::path::Path) {
    use std::io::Write as _;
    // magic + count=0(无 records)。XOR 一段空的没意义,直接写明文;lib.rs 见 count=0 即
    // 返回 Err（dev 场景诚实降级）。
    let mut buf = Vec::with_capacity(8);
    buf.extend_from_slice(b"CIm1");
    buf.extend_from_slice(&0u32.to_le_bytes());
    if let Ok(mut f) = std::fs::File::create(path) {
        let _ = f.write_all(&buf);
    }
}

// 复用同一个严验协议；这里只读公开根，签名私钥不进入Cargo或OUT_DIR。
fn write_release_integrity(out_dir: &std::path::Path, debug_build: bool) {
    for name in ["CREATOROS_LOCAL_PACKAGE", "CREATOROS_LOCAL_SIDECAR_PUBLIC_KEY_B64", "CREATOROS_RELEASE", "GITHUB_ACTIONS", "CREATOROS_CHANNEL_PACKAGE_MODE"] {
        println!("cargo:rerun-if-env-changed={name}");
    }
    let local = std::env::var("CREATOROS_LOCAL_PACKAGE").as_deref() == Ok("1");
    let local_public = std::env::var("CREATOROS_LOCAL_SIDECAR_PUBLIC_KEY_B64").unwrap_or_default();
    let formal = std::env::var("CREATOROS_RELEASE").as_deref() == Ok("1")
        || std::env::var("GITHUB_ACTIONS").as_deref() == Ok("true")
        || std::env::var("CREATOROS_CHANNEL_PACKAGE_MODE").as_deref() == Ok("release");
    assert!(!(formal && (local || !local_public.is_empty())), "本地开发根不能用于正式release或GitHub Actions");
    assert!(local || local_public.is_empty(), "本地公钥必须由本地打包入口启用");
    if debug_build { return; }
    let manifest = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
    let public_path = manifest.join("../branding/trust/creatoros-update-root-20260805.pub.pem");
    let encoded: String = if local {
        local_public
    } else {
        let pem = std::fs::read_to_string(&public_path).expect("T-1273: 缺少既有更新根公钥");
        pem.lines().filter(|line| !line.starts_with("-----")).collect()
    };
    if !local {
        assert_eq!(encoded, "MCowBQYDK2VwAyEAf5OQaYD+psAbLRmrIsgibo9mWng0b+3qTdQQhIlJNh4=", "正式更新根不能被替换");
    }
    let der = base64::engine::general_purpose::STANDARD.decode(encoded).expect("T-1273: 更新根公钥base64无效");
    const ED25519_SPKI_PREFIX: &[u8] = &[0x30,0x2a,0x30,0x05,0x06,0x03,0x2b,0x65,0x70,0x03,0x21,0x00];
    assert!(der.len() == 44 && der.starts_with(ED25519_SPKI_PREFIX), "T-1273: 更新根必须为canonical Ed25519 SPKI");
    let root: [u8; 32] = der[12..].try_into().unwrap();
    let tarball = manifest.join("sidecar.tar.gz");
    let signature = manifest.join("sidecar.tar.gz.sig");
    let digest = release_integrity::hash_file(&tarball, &std::sync::atomic::AtomicBool::new(false))
        .expect("T-1273: 无法计算最终sidecar BLAKE3")
        .expect("T-1273: 构建摘要不允许取消");
    release_integrity::verify_signature_file(&signature, &digest, &root, "creatoros-update-root-20260805-01")
        .expect("T-1273: 最终sidecar签名无效");
    let generated = format!("const RELEASE_SIDECAR_BLAKE3: [u8; 32] = {digest:?};\nconst RELEASE_SIDECAR_ROOT: [u8; 32] = {root:?};\n");
    std::fs::write(out_dir.join("release-integrity.generated.rs"), generated)
        .expect("T-1273: 无法固化已验签资源摘要");
    println!("cargo:rerun-if-changed={}", public_path.display());
    println!("cargo:rerun-if-changed=sidecar.tar.gz");
    println!("cargo:rerun-if-changed=sidecar.tar.gz.sig");
    println!("cargo:rerun-if-changed=src/release_integrity.rs");
}
