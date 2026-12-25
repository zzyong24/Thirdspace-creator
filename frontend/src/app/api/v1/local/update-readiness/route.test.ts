import { afterEach, beforeEach, expect, it, vi } from "vitest";
const busy = vi.hoisted(() => vi.fn());
vi.mock("@/server/persistence-client", () => ({ hasUpdateBlockingTasks: busy }));
vi.mock("server-only", () => ({}));
import { POST } from "./route";

const request = (host = "127.0.0.1:8123", token = "local-test") =>
  new Request("http://" + host + "/api/v1/local/update-readiness", {
    method: "POST",
    headers: { host, "x-creatoros-handshake": token },
  });

beforeEach(() => {
  busy.mockReset();
  vi.stubEnv("CREATOROS_DESKTOP", "1");
  vi.stubEnv("CREATOROS_SIDECAR_HANDSHAKE_TOKEN", "local-test");
});
afterEach(() => vi.unstubAllEnvs());

it("网页、外部来源或缺失握手均不读取任何任务", async () => {
  expect((await POST(request("outside.invalid"))).status).toBe(403);
  expect((await POST(request(undefined, "other"))).status).toBe(403);
  vi.stubEnv("CREATOROS_DESKTOP", "0");
  expect((await POST(request())).status).toBe(403);
  vi.stubEnv("CREATOROS_DESKTOP", "1");
  vi.stubEnv("CREATOROS_SIDECAR_HANDSHAKE_TOKEN", "");
  expect((await POST(request())).status).toBe(403);
  expect(busy).not.toHaveBeenCalled();
});
it("只在确认空闲时允许重启，不暴露工作区的任务或异常详情", async () => {
  busy
    .mockResolvedValueOnce(true)
    .mockRejectedValueOnce(new Error("private"))
    .mockResolvedValueOnce(false);
  for (const code of [409, 503, 204]) {
    const result = await POST(request());
    expect(result.status).toBe(code);
    expect(await result.text()).toBe("");
  }
});
