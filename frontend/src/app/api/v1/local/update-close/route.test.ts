// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { HANDSHAKE_HEADER } from "@/lib/loopback-core";
import { POST } from "./route";

const close = vi.hoisted(() => vi.fn());
vi.mock("@/server/desktop-update-readiness", () => ({ closeForDesktopUpdate: close }));

const local = "127.0.0.1:42179";
const stopHeader = "x-creatoros-update-stop";
const request = (headers: Record<string, string> = {}) =>
  POST(
    new Request("http://" + local + "/api/v1/local/update-close", {
      method: "POST",
      headers: { host: local, [HANDSHAKE_HEADER]: "window-test", [stopHeader]: "shell-test", ...headers },
    }),
  );

beforeEach(() => {
  close.mockReset();
  vi.stubEnv("CREATOROS_DESKTOP", "1");
  vi.stubEnv("CREATOROS_SIDECAR_HANDSHAKE_TOKEN", "window-test");
  vi.stubEnv("CREATOROS_UPDATE_STOP_TOKEN", "shell-test");
});
afterEach(() => vi.unstubAllEnvs());

it("仅桌面本机壳同时出示两个独立握手值才能停机", async () => {
  const denied: Record<string, string>[] = [
    { host: "remote.invalid" },
    { origin: "https://remote.invalid" },
    { [HANDSHAKE_HEADER]: "" },
    { [HANDSHAKE_HEADER]: "wrong" },
    { [stopHeader]: "" },
    { [stopHeader]: "window-test" },
    { [stopHeader]: "wrong" },
  ];
  for (const headers of denied) expect((await request(headers)).status).toBe(403);
  for (const name of [
    "CREATOROS_DESKTOP",
    "CREATOROS_SIDECAR_HANDSHAKE_TOKEN",
    "CREATOROS_UPDATE_STOP_TOKEN",
  ]) {
    const saved = process.env[name];
    vi.stubEnv(name, "");
    expect((await request()).status).toBe(403);
    vi.stubEnv(name, saved);
  }
  vi.stubEnv("CREATOROS_UPDATE_STOP_TOKEN", "window-test");
  expect((await request({ [stopHeader]: "window-test" })).status).toBe(403);
  expect(close).not.toHaveBeenCalled();
});

it("仅成功落盘回执为 200，忙碌可恢复，异常不得泄露原因", async () => {
  close
    .mockResolvedValueOnce(false)
    .mockRejectedValueOnce(Error("private detail"))
    .mockResolvedValueOnce(true);
  for (const status of [409, 503, 200]) {
    const response = await request();
    expect(response.status).toBe(status);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toEqual({ closed: status === 200 });
  }
});
