import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {HANDSHAKE_HEADER} from "@/lib/loopback-core";
import {POST} from "./route";

const idle = vi.hoisted(() => vi.fn());
vi.mock("@/server/desktop-update-readiness", () => ({isDesktopUpdateIdle:idle}));

const probe = (token = "test-only", host = "127.0.0.1:42390") => POST(new Request(
  "http://127.0.0.1:42390/api/v1/local/update-ready",
  {method: "POST", headers: {host, [HANDSHAKE_HEADER]:token}},
));

describe("更新前的任务检查", () => {
  beforeEach(() => {
    vi.stubEnv("CREATOROS_DESKTOP", "1");
    vi.stubEnv("CREATOROS_SIDECAR_HANDSHAKE_TOKEN", "test-only");
    idle.mockReset();
  });
  afterEach(() => vi.unstubAllEnvs());
  it("拒绝普通网页、空握手、过期请求及非本机来源，不打开数据库", async () => {
    expect((await probe("wrong")).status).toBe(403);
    expect((await probe("test-only", "remote.invalid")).status).toBe(403);
    vi.stubEnv("CREATOROS_DESKTOP", "");
    expect((await probe()).status).toBe(403);
    vi.stubEnv("CREATOROS_DESKTOP", "1");
    vi.stubEnv("CREATOROS_SIDECAR_HANDSHAKE_TOKEN", "");
    expect((await probe("")).status).toBe(403);
    expect(idle).not.toHaveBeenCalled();
  });
  it("每次只返回当次忙闲，不暴露任务或账号", async () => {
    idle.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const busy = await probe();
    expect(await busy.json()).toEqual({ready:false});
    expect(busy.headers.get("cache-control")).toContain("no-store");
    expect(await (await probe()).json()).toEqual({ready:true});
  });
  it("无法核实时阻止安装且隐藏内部异常", async () => {
    idle.mockRejectedValue(new Error("private material"));
    const failure = await probe();
    expect(failure.status).toBe(503);
    expect(await failure.json()).toEqual({ready:false});
  });
});
