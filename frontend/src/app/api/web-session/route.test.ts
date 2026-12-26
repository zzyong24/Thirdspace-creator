import {beforeEach, expect, it, vi} from "vitest";
import {POST} from "./route";

const ports = vi.hoisted(() => ({
  ctx: {userId:"verified-owner", requestId:"req", source:"user"},
  listSessions: vi.fn(async () => [{domain:"example.org",lastLoginAt:null}]),
  loginSession: vi.fn(async () => ({domain:"example.org",pending:true})),
  sessionStatus: vi.fn(async () => ({domain:"example.org",loggedIn:true})),
  removeSession: vi.fn(async () => ({removed:true})),
  confirmSession: vi.fn(async (domain:string) => ({domain, loggedIn:true})),
  cancelSession: vi.fn(async (domain:string) => ({domain, cancelled:true})),
}));
vi.mock("@/server/persistence-client", () => ({getWebSessionRuntime:async () => ports}));
vi.mock("../v1/auth/_session", () => ({readSessionCookie:() => null}));
vi.mock("@/lib/request-context.server", () => ({resolveRequestContext:async () => ports.ctx}));
vi.mock("@/lib/loopback-guard.server", () => ({isTrustedLocalRequest:() => true}));

const scopeHeader="X-CreatorOS-Vault-Scope";
beforeEach(()=>{vi.clearAllMocks();});
const request=(action:string, scope?:string)=>POST(new Request("http://localhost/api/web-session",{
  method:"POST",headers:scope!==undefined?{[scopeHeader]:scope}:{},
  body:JSON.stringify({action,domain:"example.org",url:"https://example.org",userId:"unverified-owner"}),
}));

it("列表使用已核验用户隔离缓存，不依赖请求编号或请求体，JSON 不新增身份信息",async()=>{
  const initial={...ports.ctx};
  try{
    const list=await request("list");
    const a=list.headers.get(scopeHeader);
    expect(a).toMatch(/^[a-f0-9]{64}$/);
    expect(await list.json()).toEqual({sessions:[{domain:"example.org",lastLoginAt:null}]});
    ports.ctx.requestId="another";
    expect((await request("status",a!)).headers.get(scopeHeader)).toBe(a);
    ports.ctx.userId="second-owner";
    const b=(await request("list")).headers.get(scopeHeader);
    expect(b).toMatch(/^[a-f0-9]{64}$/);
    expect(b).not.toBe(a);
    expect((await request("remove",b!)).headers.get(scopeHeader)).toBe(b);
    expect(ports.removeSession).toHaveBeenLastCalledWith(ports.ctx,"example.org");
  }finally{Object.assign(ports.ctx,initial);}
});
it.each(["","malformed"])("已提供的分区即使为空或格式不对也不能被当作旧客户端 %s",async header=>{
  expect((await request("remove",header)).status).toBe(409);
  expect(ports.removeSession).not.toHaveBeenCalled();
});
it.each([["login","loginSession"],["status","sessionStatus"],["loginConfirm","confirmSession"],["loginCancel","cancelSession"],["remove","removeSession"]] as const)(
  "%s 不能在身份刚变更时继续使用旧页面的操作",async(action,method)=>{
    const calls=ports[method].mock.calls.length;
    const response=await request(action,"f".repeat(64));
    expect(response.status).toBe(409);
    expect(ports[method]).toHaveBeenCalledTimes(calls);
    expect(JSON.stringify(await response.json())).not.toContain(ports.ctx.userId);
  },
);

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
