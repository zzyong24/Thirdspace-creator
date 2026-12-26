import {expect, it, vi} from "vitest";
import {POST} from "./route";

const ports = vi.hoisted(() => ({
  ctx: {userId:"verified-owner", requestId:"req", source:"user"},
  confirmSession: vi.fn(async (domain:string) => ({domain, loggedIn:true})),
  cancelSession: vi.fn(async (domain:string) => ({domain, cancelled:true})),
}));
vi.mock("@/server/persistence-client", () => ({getWebSessionRuntime:async () => ports}));
vi.mock("../v1/auth/_session", () => ({readSessionCookie:() => null}));
vi.mock("@/lib/request-context.server", () => ({resolveRequestContext:async () => ports.ctx}));
vi.mock("@/lib/loopback-guard.server", () => ({isTrustedLocalRequest:() => true}));

it.each([["loginConfirm","confirmSession"],["loginCancel","cancelSession"]] as const)(
  "%s 使用服务端核验的用户归属，忽略请求体声明的用户", async (action, method) => {
    const domain = "example.org";
    const response = await POST(new Request("http://localhost/api/web-session", {
      method:"POST", body:JSON.stringify({domain, action, userId:"not-owner"}),
    }));
    expect(response.status).toBe(200);
    expect(ports[method]).toHaveBeenCalledExactlyOnceWith(domain, ports.ctx);
  },
);
