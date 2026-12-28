import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const workflow = readFileSync(
  join(process.cwd(), "..", ".github", "workflows", "desktop-release.yml"),
  "utf8",
);

// 仅豁免已批准的独立中转 job 声明；保留其余整份 workflow 的原禁超时规则。
function withoutApprovedRelayTimeout(source) {
  const jobsStart = source.search(/^jobs:[ \t]*$/m);
  if (jobsStart < 0) throw new Error("缺少 jobs block");
  const jobs = [...source.slice(jobsStart).matchAll(/^  ([A-Za-z0-9_-]+):[ \t]*(?:#.*)?$/gm)];
  const relays = jobs.filter(job => job[1] === "t247-private-asset-relay");
  if (relays.length !== 1) throw new Error("必须有唯一独立中转 job");
  const relay = relays[0];
  const index = jobs.indexOf(relay);
  const start = jobsStart + relay.index;
  const end = index + 1 < jobs.length ? jobsStart + jobs[index + 1].index : source.length;
  const block = source.slice(start, end);
  const declarations = [...block.matchAll(/^    timeout-minutes:[^\r\n]*$/gm)];
  if (declarations.length !== 1 || declarations[0][0] !== "    timeout-minutes: 150") {
    throw new Error("独立中转只能有唯一已批准的150分钟job声明");
  }
  const offset = start + declarations[0].index;
  return source.slice(0, offset) + source.slice(offset + declarations[0][0].length);
}

function expectUnapprovedTimeoutRejected(source) {
  expect(() => {
    expect(withoutApprovedRelayTimeout(source)).not.toMatch(/^\s+timeout-minutes:/m);
  }).toThrow();
}

describe("桌面正式构建的 Runtime Image 缓存契约", () => {
  it("T-1063 两端出包无项目超时，额外验收显式选择且不阻断上传", () => {
    expect(withoutApprovedRelayTimeout(workflow)).not.toMatch(/^\s+timeout-minutes:/m);
    expect(workflow).toContain('cancel-in-progress: false');
    expect(workflow).toContain('CREATOROS_PACKAGE_BUILD_ONLY: "1"');
    expect(workflow).toContain('build-production-closure.mjs --prepare-package --build-only');
    expect(workflow).toMatch(/validate_installers:[\s\S]*?default: false/);
    const build = workflow.slice(workflow.indexOf("  build:"), workflow.indexOf("  windows-runtime-rat:"));
    const steps = build.split(/(?=^      - name:)/m);
    const upload = steps.find(step => step.startsWith("      - name: 上传已生成的安装包"));
    expect(upload).toContain("if-no-files-found: error");
    expect(upload).not.toContain("continue-on-error");
    for (const name of ["校验 Windows 安装包", "校验 Chromium", "Windows 安装期", "校验 updater", "macOS Developer ID、公证", "macOS sidecar", "macOS 真启动", "Windows 安装后真启动", "Windows 主动卸载"]) {
      const step = steps.find(item => item.startsWith(`      - name: ${name}`));
      expect(step, name).toContain("inputs.validate_installers == true");
      expect(step, name).toContain("continue-on-error: true");
      expect(build.indexOf(upload)).toBeLessThan(build.indexOf(step));
    }
  });

  it.each(["plan", "build", "windows-runtime-rat", "windows-closure-rat", "draft-release"])(
    "T1377 非relay job %s 新增超时仍拒绝",
    job => {
      const marker = `  ${job}:\n`;
      expect(workflow).toContain(marker);
      expectUnapprovedTimeoutRejected(workflow.replace(marker, `${marker}    timeout-minutes: 150\n`));
    },
  );

  it.each(["build", "t247-private-asset-relay"])("T1377 %s 子step新增超时仍拒绝", job => {
    const start = workflow.indexOf(`  ${job}:\n`);
    const steps = workflow.indexOf("    steps:\n", start);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(steps).toBeGreaterThan(start);
    const offset = steps + "    steps:\n".length;
    const injected = "      - name: T1377 negative fixture\n        run: true\n        timeout-minutes: 150\n";
    expectUnapprovedTimeoutRejected(workflow.slice(0, offset) + injected + workflow.slice(offset));
  });

  it.each([
    ["缺失", ""],
    ["变149", "    timeout-minutes: 149\n"],
    ["变120", "    timeout-minutes: 120\n"],
    ["重复", "    timeout-minutes: 150\n    timeout-minutes: 150\n"],
  ])("T1377 relay批准声明%s不放行", (_name, replacement) => {
    const approved = "    timeout-minutes: 150\n";
    expect(workflow.split(approved)).toHaveLength(2);
    expectUnapprovedTimeoutRejected(workflow.replace(approved, replacement));
  });

  it("T1377 relay声明移到build或近似job名不放行", () => {
    const approved = "    timeout-minutes: 150\n";
    expectUnapprovedTimeoutRejected(workflow.replace(approved, "").replace("  build:\n", `  build:\n${approved}`));
    expectUnapprovedTimeoutRejected(workflow.replace("  t247-private-asset-relay:\n", "  t247-private-asset-relay-copy:\n"));
  });

  it("T1377 relay之后新增job的超时仍拒绝", () => {
    expectUnapprovedTimeoutRejected(`${workflow}\n  t1377-unapproved-job:\n    runs-on: ubuntu-latest\n    timeout-minutes: 150\n    steps:\n      - run: true\n`);
  });

  it("桌面版本权威统一为 1.3.1，且不直接覆盖公共更新清单", () => {
    const frontendPackage = JSON.parse(
      readFileSync(join(process.cwd(), "package.json"), "utf8"),
    );
    const tauriConfig = JSON.parse(
      readFileSync(join(process.cwd(), "src-tauri", "tauri.conf.json"), "utf8"),
    );
    const cargoToml = readFileSync(
      join(process.cwd(), "src-tauri", "Cargo.toml"),
      "utf8",
    );
    const cargoLock = readFileSync(
      join(process.cwd(), "src-tauri", "Cargo.lock"),
      "utf8",
    );
    expect(frontendPackage.version).toBe("1.3.1");
    expect(tauriConfig.version).toBe("1.3.1");
    expect(cargoToml).toMatch(
      /^\[package\]\r?\nname = "creatoros-desktop"\r?\nversion = "1\.3\.1"$/m,
    );
    expect(cargoLock).toMatch(
      /^name = "creatoros-desktop"\r?\nversion = "1\.3\.1"$/m,
    );
    expect(workflow).not.toContain("sites/creatoros/updates/latest.json");
  });

  it("草稿 Release 在无需 checkout 的 job 中显式绑定当前仓库", () => {
    const releaseJob=workflow.slice(workflow.indexOf("  draft-release:"));
    expect(releaseJob).toContain("pattern: desktop-*");
    expect(workflow).toContain(
      'gh release view "$tag" --repo "$GITHUB_REPOSITORY"',
    );
    expect(workflow).toContain(
      'gh release create "$tag" --repo "$GITHUB_REPOSITORY"',
    );
    expect(workflow).toContain(
      'gh release upload "$tag" artifacts/* --repo "$GITHUB_REPOSITORY" --clobber',
    );
  });

  it("tag 测试发行默认只构建 macOS，Windows 必须手动显式选择", () => {
    expect(workflow).toContain('options: ["macos", "windows", "all"]');
    expect(workflow).toContain('default: "macos"');
    expect(workflow).toContain('if [ "$ONLY" = "all" ]');
    expect(workflow).toContain('elif [ "$ONLY" = "windows" ]');
    expect(workflow).toContain(
      `jq -c '[.[]|select(.os|contains("macos"))]'`,
    );
  });

  it("T-575 remote sidecar ACL 放行领取命令，并与 invoke handler 同名", () => {
    const buildRs = readFileSync(
      join(process.cwd(), "src-tauri", "build.rs"),
      "utf8",
    );
    const capability = JSON.parse(
      readFileSync(
        join(
          process.cwd(),
          "src-tauri",
          "capabilities",
          "remote-sidecar.json",
        ),
        "utf8",
      ),
    );
    for (const command of [
      "entitlement_claim_start",
      "entitlement_claim_poll",
      "entitlement_claim_resume",
    ]) {
      expect(buildRs).toContain(`"${command}"`);
      expect(capability.permissions).toContain(
        `allow-${command.replaceAll("_", "-")}`,
      );
    }
  });

  it("T-748 本地激活重置的 invoke、handler 与 remote sidecar ACL 同步", () => {
    const command = "license_reset_local";
    const buildRs = readFileSync(
      join(process.cwd(), "src-tauri", "build.rs"),
      "utf8",
    );
    const shellSource = readFileSync(
      join(process.cwd(), "src-tauri", "src", "lib.rs"),
      "utf8",
    );
    const controlSource = readFileSync(
      join(
        process.cwd(),
        "src",
        "features",
        "settings",
        "activation-reset-control.tsx",
      ),
      "utf8",
    );
    const capability = JSON.parse(
      readFileSync(
        join(
          process.cwd(),
          "src-tauri",
          "capabilities",
          "remote-sidecar.json",
        ),
        "utf8",
      ),
    );
    const generatedPermission = readFileSync(
      join(
        process.cwd(),
        "src-tauri",
        "permissions",
        "autogenerated",
        `${command}.toml`,
      ),
      "utf8",
    );

    expect(controlSource).toContain(`invoke("${command}")`);
    expect(shellSource).toMatch(
      new RegExp(`generate_handler!\\[[\\s\\S]*?\\b${command}\\b`),
    );
    expect(buildRs).toContain(`"${command}"`);
    expect(capability.permissions).toContain(
      `allow-${command.replaceAll("_", "-")}`,
    );
    expect(generatedPermission).toContain(
      `commands.allow = ["${command}"]`,
    );
  });

  it("T-635 可分发包固定关闭领取，反馈仍由受控双门开启", () => {
    const nextConfig = readFileSync(
      join(process.cwd(), "next.config.ts"),
      "utf8",
    );
    expect(workflow).toMatch(
      /name:\s*构建 clean Runtime Image[\s\S]*?GROWTH_ENTITLEMENT_API_ORIGIN:\s*"https:\/\/growth\.aitongban\.cloud"[\s\S]*?CREATOROS_ENTITLEMENT_CLAIM_ENABLED:\s*"0"[\s\S]*?CREATOROS_PRODUCT_FEEDBACK_SUBMIT_ENABLED:\s*"1"/,
    );
    expect(workflow).toMatch(
      /name:\s*打包\(release\.mjs 全链\)[\s\S]*?GROWTH_ENTITLEMENT_API_ORIGIN:\s*"https:\/\/growth\.aitongban\.cloud"[\s\S]*?CREATOROS_ENTITLEMENT_CLAIM_ENABLED:\s*"0"[\s\S]*?CREATOROS_PRODUCT_FEEDBACK_SUBMIT_ENABLED:\s*"1"/,
    );
    expect(workflow).toContain("steps.runtime-inputs.outputs.config");
    expect(nextConfig).toContain(
      'return value?.trim() === "1" ? "1" : "0"',
    );
    expect(nextConfig).toContain(
      "NEXT_PUBLIC_CREATOROS_PRODUCT_FEEDBACK_SUBMIT_ENABLED:",
    );
    expect(nextConfig).toContain("desktopFeedbackSubmitEnabled");
  });

  it("T-575 config.pull 只把构建期 origin、公钥与开关注入 server-only sidecar", () => {
    const buildRs = readFileSync(
      join(process.cwd(), "src-tauri", "build.rs"),
      "utf8",
    );
    const shellSource = readFileSync(
      join(process.cwd(), "src-tauri", "src", "lib.rs"),
      "utf8",
    );
    for (const name of [
      "CREATOROS_CLIENT_CONFIG_PULL_ENABLED",
      "CREATOROS_GROWTH_CLIENT_CONFIG_ORIGIN",
      "CREATOROS_GROWTH_CONFIG_PUBLIC_KEY_B64",
      "CREATOROS_GROWTH_CONFIG_KEY_ID",
    ]) {
      expect(buildRs).toContain(`"${name}"`);
      expect(shellSource).toContain(`"${name}"`);
      expect(shellSource.match(new RegExp(`"${name}"`, "g"))?.length).toBeGreaterThanOrEqual(
        3,
      );
    }
    expect(shellSource).not.toContain(
      "NEXT_PUBLIC_CREATOROS_GROWTH_CONFIG_PUBLIC_KEY_B64",
    );
    expect(workflow).toMatch(
      /name:\s*打包\(release\.mjs 全链\)[\s\S]*?CREATOROS_CLIENT_CONFIG_PULL_ENABLED:\s*"1"[\s\S]*?CREATOROS_GROWTH_CLIENT_CONFIG_ORIGIN:\s*"https:\/\/growth\.aitongban\.cloud"[\s\S]*?CREATOROS_GROWTH_CONFIG_PUBLIC_KEY_B64:\s*\$\{\{ secrets\.CREATOROS_GROWTH_CONFIG_PUBLIC_KEY_B64 \}\}[\s\S]*?CREATOROS_GROWTH_CONFIG_KEY_ID:\s*\$\{\{ vars\.CREATOROS_GROWTH_CONFIG_KEY_ID \}\}/,
    );
    expect(workflow).toMatch(
      /name:\s*构建真实 NSIS 候选包（不发布）[\s\S]*?CREATOROS_CLIENT_CONFIG_PULL_ENABLED:\s*"1"[\s\S]*?CREATOROS_GROWTH_CLIENT_CONFIG_ORIGIN:\s*"https:\/\/growth\.aitongban\.cloud"[\s\S]*?CREATOROS_GROWTH_CONFIG_PUBLIC_KEY_B64:\s*\$\{\{ secrets\.CREATOROS_GROWTH_CONFIG_PUBLIC_KEY_B64 \}\}[\s\S]*?CREATOROS_GROWTH_CONFIG_KEY_ID:\s*\$\{\{ vars\.CREATOROS_GROWTH_CONFIG_KEY_ID \}\}/,
    );
  });

  it("T-635 release 与 release-fast 候选包均注入 exact CreatorOS projectKey", () => {
    const entry = readFileSync(join(process.cwd(), "scripts/desktop/release-ci.mjs"), "utf8");
    expect(entry).toContain("join(here, 'release.mjs')");
    expect(workflow).toContain("secrets.CREATOROS_UPDATE_ROOT_PRIVATE_KEY_PEM");
    expect(workflow).toContain("release-ci.mjs --cleanup");
    expect(workflow).toMatch(
      /name:\s*打包\(release\.mjs 全链\)[\s\S]*?CREATOROS_LICENSE_PROJECT_KEY:\s*"creatoros"[\s\S]*?run:\s*node scripts\/desktop\/release-ci\.mjs/,
    );
    expect(workflow).toMatch(
      /name:\s*构建真实 NSIS 候选包（不发布）[\s\S]*?CREATOROS_LICENSE_PROJECT_KEY:\s*"creatoros"[\s\S]*?--profile release-fast/,
    );
    expect(workflow).not.toMatch(/CREATOROS_LICENSE_PROJECT_KEY:\s*"test"/);
  });

  it("T-635 将 canonical identity 固化进统一安装包，release runtime 不接受覆盖", () => {
    const packageSource = readFileSync(
      join(process.cwd(), "scripts", "desktop", "package.mjs"),
      "utf8",
    );
    const buildRs = readFileSync(
      join(process.cwd(), "src-tauri", "build.rs"),
      "utf8",
    );
    const productIdentityRs = readFileSync(
      join(
        process.cwd(),
        "src-tauri",
        "src",
        "product_identity.rs",
      ),
      "utf8",
    );
    expect(packageSource).toContain("assertLicenseProjectKey()");
    expect(buildRs).toContain(
      "cargo:rerun-if-env-changed=CREATOROS_LICENSE_PROJECT_KEY",
    );
    expect(buildRs).toContain(
      "cargo:rustc-env=CREATOROS_BUILTIN_LICENSE_PROJECT_KEY",
    );
    expect(buildRs).toContain("CARGO_CFG_DEBUG_ASSERTIONS");
    expect(buildRs).toContain("thirdspace-product-manifest/v1");
    expect(productIdentityRs).toContain(
      'option_env!("CREATOROS_BUILTIN_LICENSE_PROJECT_KEY")',
    );
    expect(productIdentityRs).toContain("resolve_project_key");
    expect(productIdentityRs).toContain(
      "cfg!(debug_assertions)",
    );
    expect(packageSource).toContain(
      "writeProductReleaseAttestation",
    );
    expect(workflow).toContain(
      "product-identity-attest.mjs release-fast",
    );
  });

  it("所有可安装包在重活前校验 verdict 密钥对，Rust 壳只嵌入构建期拆分材料", () => {
    const packageSource = readFileSync(
      join(process.cwd(), "scripts", "desktop", "package.mjs"),
      "utf8",
    );
    const releaseSource = readFileSync(
      join(process.cwd(), "scripts", "desktop", "release.mjs"),
      "utf8",
    );
    const buildRs = readFileSync(
      join(process.cwd(), "src-tauri", "build.rs"),
      "utf8",
    );
    const licenseRs = readFileSync(
      join(process.cwd(), "src-tauri", "src", "license.rs"),
      "utf8",
    );
    const sidecarSource = readFileSync(
      join(process.cwd(), "scripts", "desktop", "build-sidecar.mjs"),
      "utf8",
    );
    expect(packageSource).toContain("assertVerdictKeyMaterial()");
    expect(packageSource).toContain(
      'delete childEnv.CREATOROS_VERDICT_SIGNING_KEY_B64',
    );
    expect(packageSource).toContain(
      'CREATOROS_ALLOW_VERDICT_SIGNING_KEY: "1"',
    );
    expect(releaseSource).toContain("assertVerdictKeyMaterial()");
    expect(sidecarSource).toContain("assertVerdictPublicKey()");
    expect(sidecarSource).not.toContain("assertVerdictKeyMaterial()");
    expect(buildRs).toContain(
      "cargo:rerun-if-env-changed=CREATOROS_VERDICT_SIGNING_KEY_B64",
    );
    expect(buildRs).toContain("write_verdict_key_blob");
    expect(buildRs).toContain("URL_SAFE_NO_PAD");
    expect(licenseRs).toContain("verdict-signing-key.bin");
    expect(licenseRs).toContain("reconstruct_verdict_signing_seed");
    expect(licenseRs).not.toContain(
      'option_env!("CREATOROS_VERDICT_SIGNING_KEY_B64")',
    );
    expect(licenseRs).not.toContain("T451-BOUND");
    expect(packageSource).toContain("verifyPackagedVerdictHardening");
    expect(packageSource).not.toContain("CREATOROS_SKIP_SMOKE");
    expect(workflow.match(/--scan-installed-runtime/g)).toHaveLength(2);
  });

  it("正式 runner 先精确恢复/构建并立即保存 clean runtime", () => {
    expect(workflow).toContain("actions/cache/restore@v4");
    expect(workflow).toContain("actions/cache/save@v4");
    expect(workflow).toContain("id: runtime-cache");
    expect(workflow).toContain("steps.runtime-cache.outputs.cache-hit != 'true'");
    expect(workflow).toContain("steps.runtime-cache.outputs.cache-primary-key");
    const runtimeRestore = workflow.slice(workflow.indexOf("id: runtime-cache"), workflow.indexOf("CACHE_HIT:"));
    expect(runtimeRestore).not.toContain("restore-keys:");
    expect(workflow).toContain("path: frontend/.next/cache");
  });

  it("缓存键隔离平台、架构、Node ABI 和所有 runtime 输入", () => {
    expect(workflow).toContain("${{ runner.os }}");
    expect(workflow).toContain("${{ runner.arch }}");
    expect(workflow).toContain("creatoros-runtime-v3-");
    expect(workflow).toContain("steps.runtime-inputs.outputs.fingerprint");
    expect(workflow).toContain("steps.runtime-inputs.outputs.pubkey");
    expect(workflow).toContain("steps.mac-signing.outputs.certificate_fingerprint");
    expect(workflow).toContain("process.versions.v8");
    expect(workflow).toContain("process.versions.modules");
    expect(workflow).not.toContain("CREATOROS_VERDICT_KEY_VERSION");
    for (const input of [
      "pnpm-lock.yaml",
      "frontend/src/**",
      "frontend/public/**",
      "ai-worker/**",
      "backend/**",
      "contract/**",
      "frontend/next.config.ts",
      "frontend/scripts/desktop/build-sidecar.mjs",
    ]) {
      expect(workflow).toContain(input);
    }
  });

  it("cache hit 后用缓存 Node 和已烘焙 verdict 公钥做二次硬校验", () => {
    expect(workflow).toContain("校验命中缓存的 Node/V8 ABI 与 verdict 公钥(T-487)");
    expect(workflow).toContain("EXPECTED_RUNTIME_FINGERPRINT");
    expect(workflow).toContain("creatoros-server-");
    expect(workflow).toContain("verdict-verify-key.json");
    expect(workflow).toContain("强制重建");
    expect(workflow).toContain(
      "steps.runtime-cache.outputs.cache-hit != 'true' || steps.runtime-abi.outputs.valid != 'true'",
    );
  });

  it("macOS 即使命中 clean runtime 缓存也会在冒烟前安装 host Chromium", () => {
    const installStep = workflow.match(
      /- name: 安装 macOS host Playwright Chromium\(T-749\)[\s\S]*?(?=\n\s*- name:)/,
    )?.[0];
    expect(installStep).toBeDefined();
    expect(installStep).toContain("if: runner.os != 'Windows'");
    expect(installStep).toContain(
      "run: pnpm -C frontend exec playwright install chromium",
    );
    expect(installStep).not.toContain("runtime-cache.outputs.cache-hit");
    expect(installStep).not.toContain("runtime-abi.outputs.valid");
    expect(workflow.indexOf(installStep)).toBeLessThan(
      workflow.indexOf("name: 打包(release.mjs 全链)"),
    );
  });

  it("release 复用已恢复的 clean sidecar，不再重复跑 Next/闭包组装", () => {
    expect(workflow).toMatch(
      /name:\s*打包\(release\.mjs 全链\)[\s\S]*CREATOROS_SKIP_SIDECAR_REBUILD:\s*"1"/,
    );
  });

  it("clean runtime 阶段不提前压大tar，正式链在Cargo前完成最终签名且beforeBuild不重压", () => {
    expect(workflow).toMatch(
      /name:\s*构建 clean Runtime Image[\s\S]*CREATOROS_SKIP_TARBALL:\s*"1"/,
    );
    const packageSource = readFileSync(
      join(process.cwd(), "scripts", "desktop", "package.mjs"),
      "utf8",
    );
    const buildSource = readFileSync(
      join(process.cwd(), "scripts", "desktop", "build-sidecar.mjs"),
      "utf8",
    );
    const firstRuntimeStep = packageSource.slice(
      packageSource.indexOf('"sidecar 二进制化"'),
      packageSource.indexOf('// T-1273 官方链'),
    );
    expect(firstRuntimeStep).toContain('CREATOROS_SKIP_TARBALL: "1"');
    expect(firstRuntimeStep).toContain('CREATOROS_SIDECAR_SIGNING_REQUIRED: "1"');
    expect(packageSource).toContain('step("最终sidecar tar与既有root签名"');
    const tauriStep = packageSource.slice(packageSource.indexOf('step("tauri build(含 updater 签名/占位)"'));
    expect(tauriStep).toContain('CREATOROS_SKIP_TARBALL: "1"');
    expect(buildSource).toContain('process.env.CREATOROS_SKIP_TARBALL !== "1"');
  });

  it("本地 release-fast 与正式 release 的最终产物自检读取各自 profile", () => {
    const packageSource = readFileSync(
      join(process.cwd(), "scripts", "desktop", "package.mjs"),
      "utf8",
    );
    expect(packageSource).toContain(
      'process.env.CREATOROS_RELEASE === "1" ? "release" : "release-fast"',
    );
    expect(packageSource).toMatch(
      /const app = join\([\s\S]*CARGO_PROFILE_DIR,[\s\S]*"bundle",[\s\S]*"macos"/,
    );
    expect(packageSource).not.toContain(
      'join(FRONTEND, "src-tauri", "target", "release", "bundle", "macos", "CreatorOS.app")',
    );
  });

  it("本地无 updater 私钥时只跳过更新制品，不阻断可安装包", () => {
    const packageSource = readFileSync(
      join(process.cwd(), "scripts", "desktop", "package.mjs"),
      "utf8",
    );
    expect(packageSource).toContain("TAURI_SIGNING_PRIVATE_KEY");
    expect(packageSource).toContain('"createUpdaterArtifacts":false');
    expect(packageSource).toContain("本次不生成 updater 制品");
  });

  it("Windows 安装包先上传，安装与卸载为可选验收", () => {
    expect(workflow).toContain("Windows 安装期 runtime 原生冒烟(T-487)");
    expect(workflow).toContain('Start-Process -FilePath $setup.FullName');
    expect(workflow).toContain("runtime-current.txt");
    expect(workflow).toContain("creatoros-runtime-install-error.log");
    expect(workflow).toContain("Windows runtime 安装错误");
    expect(workflow).toContain("runtime-images/$runtimeId/sidecar/frontend/server.js");
    expect(workflow).toContain("runtime-images/$runtimeId/sidecar/frontend/cli/creatoros.cjs");
    expect(workflow).toContain("runtime-images/$runtimeId/sidecar/cli/node.exe");
    expect(workflow).toContain("CreatorOS/bin/creatoros.cmd");
    expect(workflow).toContain("CreatorOS CLI --help 随包冒烟通过");
    expect(workflow).toContain("cliHelpVerified");
    expect(workflow).toContain("$cliHelpPayload = $cliHelp | ConvertFrom-Json");
    expect(workflow).toContain("$cliHelpPayload.ok -ne $true");
    expect(workflow).toContain("$cliHelpPayload.usage -notmatch '^creatoros '");
    expect(workflow).not.toContain("$cliHelp -notmatch '用法: creatoros'");
    expect(workflow).toContain('Test-Path (Join-Path $installDir "sidecar.tar.gz")');
    expect(workflow).toContain("CreatorOS 中文 RAT02 Space");
    expect(workflow).toContain("Windows 主动卸载清理冒烟(T-557)");
    expect(workflow).toContain('$uninstaller = Join-Path $installDir "uninstall.exe"');
    expect(workflow).toContain("主动卸载后仍残留 runtime-images");
    expect(workflow.indexOf("Windows 安装期 runtime 原生冒烟(T-487)")).toBeGreaterThan(
      workflow.indexOf("actions/upload-artifact@v4"),
    );
    expect(workflow.indexOf("actions/upload-artifact@v4")).toBeLessThan(
      workflow.indexOf("Windows 主动卸载清理冒烟(T-557)"),
    );
  });

  it("Windows 上传后真启动 GUI，并等待 WebView 主页面完成加载", () => {
    expect(workflow).toContain("Windows 安装后真启动与主页面加载冒烟(T-562)");
    expect(workflow).toContain('$appExe = Join-Path $installDir "CreatorOS.exe"');
    expect(workflow).toContain("MAIN_PAGE_LOAD_FINISHED");
    expect(workflow).toContain("-RedirectStandardError");
    expect(workflow).toContain("CloseMainWindow()");
    expect(workflow.indexOf("actions/upload-artifact@v4")).toBeLessThan(
      workflow.indexOf("Windows 安装后真启动与主页面加载冒烟(T-562)"),
    );
  });

  it("Windows 首启冒烟覆盖旧 appData runtime 与新安装 runtime 并存的升级机器", () => {
    expect(
      workflow.match(/creatoros-stale-runtime-for-upgrade/g)?.length,
    ).toBeGreaterThanOrEqual(2);
    expect(workflow).toContain("升级机旧 runtime 已被当前安装 runtime 替换");
    expect(workflow).toContain("runtime-current.txt 仍指向旧 runtime");
  });

  it("macOS 安装包先上传，可单独选择归档回放和真启动验收", () => {
    const archiveGate = workflow.indexOf(
      "macOS sidecar 可搬运归档与解压后签名门(T-705)",
    );
    const startupGate = workflow.indexOf(
      "macOS 真启动与主页面加载冒烟(T-663)",
    );
    const uploadGate = workflow.indexOf(
      "上传已生成的安装包（额外验收不阻断）",
    );
    expect(archiveGate).toBeGreaterThan(-1);
    expect(startupGate).toBeGreaterThan(archiveGate);
    expect(uploadGate).toBeGreaterThan(-1);
    expect(uploadGate).toBeLessThan(archiveGate);
    expect(workflow).toContain("COPYFILE_DISABLE=1 tar -tzf");
    expect(workflow).toContain("COPYFILE_DISABLE=1 tar -xzf");
    expect(workflow).toContain(
      'codesign --verify --deep --strict --verbose=2 "$replay/server.app"',
    );
    expect(workflow).toContain(
      'runtime_root="$HOME/Library/Application Support/cloud.aitongban.creatoros/runtime"',
    );
    expect(workflow).toContain(
      'codesign --verify --deep --strict --verbose=2 "$extracted_app"',
    );
    expect(workflow).toContain("inputs.validate_installers == true && runner.os == 'macOS'");
  });

  it("macOS 正式 job 从 Secrets 建一次性钥匙串，签名公证验收后清理", () => {
    const credentialStep = workflow.indexOf(
      "导入 macOS Developer ID 与公证凭据(T-709)",
    );
    const releaseStep = workflow.indexOf("打包(release.mjs 全链)");
    const trustGate = workflow.indexOf(
      "macOS Developer ID、公证与 Gatekeeper 门(T-709)",
    );
    const uploadGate = workflow.indexOf(
      "上传已生成的安装包（额外验收不阻断）",
    );
    const cleanupStep = workflow.indexOf(
      "清理 macOS 一次性签名钥匙串(T-709)",
    );
    expect(credentialStep).toBeGreaterThan(-1);
    expect(releaseStep).toBeGreaterThan(credentialStep);
    expect(trustGate).toBeGreaterThan(releaseStep);
    expect(uploadGate).toBeGreaterThan(releaseStep);
    expect(uploadGate).toBeLessThan(trustGate);
    expect(cleanupStep).toBeGreaterThan(uploadGate);
    for (const secret of [
      "secrets.APPLE_CERTIFICATE_P12_B64",
      "secrets.APPLE_CERTIFICATE_PASSWORD",
      "secrets.APPLE_ID",
      "secrets.APPLE_APP_PASSWORD",
    ]) {
      expect(workflow).toContain(secret);
    }
    expect(workflow).toContain("vars.APPLE_TEAM_ID");
    expect(workflow).toContain("vars.APPLE_SIGNING_IDENTITY");
    expect(workflow).toContain("security import");
    expect(workflow).toContain("security set-key-partition-list");
    expect(workflow).toContain("notarytool store-credentials");
    expect(workflow).toContain("APPLE_NOTARY_KEYCHAIN_PATH");
    expect(workflow).toContain(".codesign.signed == true");
    expect(workflow).toContain(".notarize.notarized == true");
    expect(workflow).toContain('xcrun stapler validate "$dmg"');
    expect(workflow).toContain("spctl -a -vv -t open");
    expect(workflow).toContain("spctl -a -vv -t exec");
    expect(workflow).toContain("security delete-keychain");
    expect(workflow).not.toContain("must-not-leak");
  });

  it("T-565 候选制品先上传，可单独选择真安装与 WebView DOM 验收", () => {
    const shellSource = readFileSync(
      join(process.cwd(), "src-tauri", "src", "lib.rs"),
      "utf8",
    );
    const packageRat = workflow.slice(
      workflow.indexOf("windows-closure-rat:"),
      workflow.indexOf("draft-release:"),
    );
    expect(packageRat).toContain("windows_package_rat");
    expect(packageRat).toContain("prepare-packaged-runtime.mjs");
    expect(packageRat).toContain("构建真实 NSIS 候选包（不发布）");
    expect(packageRat).toContain("New-NetFirewallRule");
    expect(packageRat).toContain("MAIN_PAGE_LOAD_FINISHED");
    expect(packageRat).toContain("inspect-installed-webview.mjs");
    expect(packageRat).toContain("runtimeFilesChangedOnFirstLaunch");
    expect(packageRat).toContain("runtimeFilesChangedSample");
    expect(packageRat).toContain("[Net.Sockets.TcpListener]::new");
    expect(packageRat).toContain("webviewDebugArgumentProcesses");
    expect(packageRat).toContain(
      "WebView2 子进程未收到 remote-debugging-port",
    );
    expect(packageRat).toContain('"node_modules"');
    expect(shellSource).toContain(
      'std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS")',
    );
    expect(shellSource).toContain(".additional_browser_args(&browser_args)");
    const nextConfigSource = readFileSync(
      join(process.cwd(), "next.config.ts"),
      "utf8",
    );
    expect(nextConfigSource).toContain("isrFlushToDisk: false");
    expect(packageRat).not.toContain("dist-upload");
    expect(packageRat).toContain(
      "上传已生成的 Windows 候选包",
    );
    expect(packageRat).toContain(
      "if: ${{ success() && inputs.windows_package_rat == true }}",
    );
    expect(packageRat).toContain(
      "path: frontend/src-tauri/target/release-fast/bundle/nsis/*-setup.exe",
    );
    expect(
      packageRat.indexOf("真安装、断网首启与 WebView 非白屏验证"),
    ).toBeGreaterThan(
      packageRat.indexOf("上传已生成的 Windows 候选包"),
    );
  });

  it("T-565 Windows 候选包与 macOS 正式 build 可在同一提交并行验证", () => {
    expect(workflow).toContain(
      "测试发行平台（默认 macOS；Windows/双端必须手动显式选择；RAT job 不受此项影响）",
    );
    const combinedRunCondition =
      "(inputs.windows_package_rat == true && inputs.only == 'macos')";
    expect(workflow.split(combinedRunCondition)).toHaveLength(3);
    expect(workflow).toContain(
      'select(.os|contains(\\"$ONLY\\"))',
    );
  });
});

it("更新签名独立于安装包，合并任务只拿公钥，不能替代或发布普通安装包", () => {
  expect(workflow).toMatch(/generate_updates:[\s\S]*?default: false/);
  const first=workflow.indexOf("name: desktop-${{ matrix.updater_target }}");
  const part=workflow.indexOf("CREATOROS_GENERATE_UPDATE_ONLY:");
  expect(first).toBeGreaterThan(0);
  expect(part).toBeGreaterThan(first);
  const step=workflow.slice(workflow.indexOf("      - name: 以最终应用生成"),workflow.indexOf("name: update-input-${{ matrix.updater_target }}"));
  expect(step).toContain("inputs.generate_updates == true && inputs.windows_capsule_mode == 'none'");
  expect(step).toContain("node scripts/desktop/release-ci.mjs");
  const merge=workflow.slice(workflow.indexOf("  assemble-updates:"),workflow.indexOf("  draft-release:"));
  expect(merge).toContain("needs: [plan, build]");
  expect(merge).toContain("pattern: update-input-*");
  expect(merge).toContain("map(.updater_target)");
  expect(merge).toContain("node frontend/scripts/desktop/desktop-update-release.mjs");
  expect(merge).toContain("name: signed-auto-update");
  expect(merge).not.toMatch(/secrets\.|PRIVATE_KEY|gh release|contents: write/);
});
