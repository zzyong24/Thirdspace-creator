import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import { launchWithBrowser } from "./browser-launch";

const executable = "Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing";
const intel = `chrome-mac-x64/${executable}`;
const arm = `chrome-mac-arm64/${executable}`;
const legacy = `chrome-mac/${executable}`;
const windows = "chrome-win/chrome.exe";

vi.mock("@playwright/test", () => ({
  chromium: { executablePath: () => process.env.CREATOROS_TEST_CHROMIUM_FALLBACK },
}));

it.each([
  { platform: "darwin", arch: "x64", files: [arm, intel], expected: intel },
  { platform: "darwin", arch: "x64", files: [arm, legacy], expected: legacy },
  { platform: "darwin", arch: "x64", files: [arm], expected: undefined },
  { platform: "darwin", arch: "arm64", files: [arm, intel], expected: arm },
  { platform: "win32", arch: "x64", files: [intel, windows], expected: windows },
])("$platform/$arch 采集保留系统 Chrome 优先并选择匹配的内置路径 $expected", async ({ platform, arch, files, expected }) => {
  const root = await mkdtemp(join(tmpdir(), "creatoros-browser-launch-"));
  const bundled = join(root, "chromium-1223");
  const fallback = join(root, "playwright-fallback");
  try {
    for (const relative of files) {
      const candidate = join(bundled, relative);
      await mkdir(dirname(candidate), { recursive: true });
      await writeFile(candidate, "fixture");
    }
    await writeFile(fallback, "fixture");
    vi.stubEnv("PLAYWRIGHT_BROWSERS_PATH", root);
    vi.stubEnv("CREATOROS_TEST_CHROMIUM_FALLBACK", fallback);
    vi.stubGlobal("process", Object.create(process, { platform: { value: platform }, arch: { value: arch } }));
    const launch = vi.fn(async (selection: { channel?: string; executablePath?: string }) => {
      if (selection.channel) throw new Error("no system Chrome");
      return selection.executablePath;
    });
    const selected = expected === undefined ? fallback : join(bundled, expected);
    await expect(launchWithBrowser(launch, { desktop: true })).resolves.toBe(selected);
    expect(launch.mock.calls).toEqual([[{ channel: "chrome" }], [{ executablePath: selected }]]);
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});
