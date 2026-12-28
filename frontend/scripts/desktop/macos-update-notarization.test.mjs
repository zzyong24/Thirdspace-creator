import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { macCodesignArgs } from "./codesign.mjs";
import { packFinal } from "./desktop-update-release.mjs";
import { officialIdentity } from "./desktop-update.mjs";

const spawnSync = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async (original) => {
  const actual = await original();
  return { ...actual, default: { ...actual.default, spawnSync }, spawnSync };
});

const signer = "Developer ID Application: Example (TEAM123)";
const command = (bin, args) => [bin, ...args].join(" ");
const calls = () => spawnSync.mock.calls.map(([bin, args]) => command(bin, args));
beforeEach(() => {
  spawnSync.mockReset();
});

test("Tauri 封盘后只核对原签名和身份，独立签名命令仍能签入", () => {
  const app = "CreatorOS.app";
  const args = macCodesignArgs(app, signer, true);
  expect(args).toEqual(expect.arrayContaining(["--verify", "--deep", "--strict", app]));
  expect(args.join(" ")).toContain(signer);
  expect(args).not.toContain("--sign");
  expect(args).not.toContain("--force");
  expect(macCodesignArgs(app, signer, false)).toEqual([
    "--deep", "--force", "--options", "runtime", "--sign", signer, app,
  ]);
  const pipeline = readFileSync(join(process.cwd(), "scripts/desktop/package.mjs"), "utf8");
  expect(pipeline).toContain("--verify-tauri");
});

function fixture(displayName = "CreatorOS") {
  const bundle = mkdtempSync(join(tmpdir(), "creatoros-update-"));
  onTestFinished(() => rmSync(bundle, { recursive: true, force: true }));
  const folder = join(bundle, "out");
  const app = join(bundle, "macos", displayName + ".app");
  mkdirSync(folder);
  mkdirSync(join(app, "Contents"), { recursive: true });
  const identity = displayName === "CreatorOS" ? officialIdentity : { appIdentifier: "example.channel" };
  const options = {
    bundle, folder, displayName, identity, target: "darwin-aarch64",
    version: "1.2.0", binaryName: "CreatorOS",
  };
  const fields = {
    CFBundleIdentifier: identity.appIdentifier,
    CFBundleShortVersionString: options.version,
    CFBundleExecutable: options.binaryName,
  };
  const simulate = (failure) => spawnSync.mockImplementation((bin, args) => ({
    status: failure && command(bin, args).includes(failure) ? 1 : 0,
    stdout: bin.endsWith("PlistBuddy") ? fields[args[1].split(":")[1]] : "",
  }));
  return { app, options, simulate };
}

test.each(["CreatorOS", "测试 渠道"])("Mac 更新 %s 附加并核验票据，通过系统评估才压缩", (displayName) => {
  const { app, options, simulate } = fixture(displayName);
  simulate();
  packFinal(options);
  const steps = calls();
  expect(steps).toContain("/usr/bin/codesign --verify --deep --strict " + app);
  expect(steps).toContain("/usr/bin/lipo " + join(app, "Contents/MacOS/CreatorOS") + " -verify_arch arm64");
  expect(steps.slice(-4, -1)).toEqual([
    "/usr/bin/xcrun stapler staple " + app,
    "/usr/bin/xcrun stapler validate " + app,
    "/usr/sbin/spctl -a -t exec " + app,
  ]);
  expect(steps.at(-1)).toMatch(/^\/usr\/bin\/tar -czf /);
  expect(spawnSync.mock.calls.at(-1)[2].env.COPYFILE_DISABLE).toBe("1");
  for (const [, , options] of spawnSync.mock.calls) {
    expect(options.env).toBeDefined();
    expect(options.env).not.toHaveProperty("TAURI_SIGNING_PRIVATE_KEY");
    expect(options.env).not.toHaveProperty("CREATOROS_UPDATE_ROOT_PRIVATE_KEY_PEM");
  }
});

test.each(["codesign", "stapler staple", "stapler validate", "spctl"])(
  "系统拒绝 %s 时不产生 Mac 更新归档", (failure) => {
    const { options, simulate } = fixture();
    simulate(failure);
    expect(() => packFinal(options)).toThrow(failure);
    expect(calls().some((s) => s.startsWith("/usr/bin/tar "))).toBe(false);
  },
);

test("官方 Mac 有运行库时，公证和系统评估通过后再把最终应用交给分块归档进程", () => {
  const { app, options, simulate } = fixture();
  mkdirSync(join(app, "Contents/Resources"));
  writeFileSync(join(app, "Contents/Resources/sidecar.tar.gz"), "fixture");
  simulate();
  const output = packFinal(options);
  expect(calls().at(-2)).toBe("/usr/sbin/spctl -a -t exec " + app);
  const [bin, args, config] = spawnSync.mock.calls.at(-1);
  expect(bin).toBe(process.execPath);
  expect(args).toEqual([
    join(process.cwd(), "scripts/desktop/desktop-update-mac.mjs"),
    join(options.bundle, "macos"), "CreatorOS.app", output,
  ]);
  expect(config.env).toEqual({ PATH: "/usr/bin:/bin" });
});

test("Mac 旧格式无法分块时仍用原版系统 tar，渠道保持原归档路径", () => {
  for (const name of ["CreatorOS", "测试 渠道"]) {
    const { app, options, simulate } = fixture(name);
    mkdirSync(join(app, "Contents/Resources"));
    writeFileSync(join(app, "Contents/Resources/sidecar.tar.gz"), "fixture");
    simulate("desktop-update-mac.mjs");
    packFinal(options);
    expect(calls().at(-1)).toMatch(/^\/usr\/bin\/tar -czf /);
    expect(spawnSync.mock.calls.at(-1)[2].env.COPYFILE_DISABLE).toBe("1");
    expect(calls().some((s) => s.includes("desktop-update-mac.mjs"))).toBe(name === "CreatorOS");
    spawnSync.mockClear();
  }
});

test("Windows 更新仍使用同一份安装器，不运行 Mac 工具", () => {
  const { options } = fixture();
  const dir = join(options.bundle, "nsis");
  mkdirSync(dir);
  writeFileSync(join(dir, "CreatorOS_1.2.0_x64-setup.exe"), "windows fixture");
  const file = packFinal({ ...options, target: "windows-x86_64" });
  expect(readFileSync(file, "utf8")).toBe("windows fixture");
  expect(spawnSync).not.toHaveBeenCalled();
});
