import {expect,it,vi} from "vitest";
const f = vi.hoisted(() => ({
  session: null as null | { ctx: { userId: string; accountId: string; requestId: string; source: "user" } },
  readPageRevision: vi.fn(async () => "revision-1"),
  request: vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => ({
    data: [], meta: { requestId: "real", total: 0, page: 1, pageSize: 20 },
  })),
}));
vi.mock("@/server/persistence-client", () => ({
  compositeTransport: { request: f.request },
  readPageRevision: f.readPageRevision,
}));
vi.mock("@/lib/session.server",()=>({resolveSession:async()=>f.session}));
import {client, createServerClient, createCachedPageClient} from "./contract-client.server";
import { ENDPOINTS } from "@creatoros/contract";
it("兼容client每次使用实际请求身份与账号，不固定在默认用户",async()=>{
 f.session={ctx:{userId:"user-a",accountId:"account-a",requestId:"a",source:"user"}};
 await client.listProjects({params:undefined,query:{page:1,pageSize:20},body:undefined});
 expect(f.request.mock.calls.at(-1)?.[2]).toEqual(f.session.ctx);
 f.session={ctx:{userId:"user-b",accountId:"account-b",requestId:"b",source:"user"}};
 await client.listProjects({params:undefined,query:{page:1,pageSize:20},body:undefined});
 expect(f.request.mock.calls.at(-1)?.[2]).toEqual(f.session.ctx);
 f.session=null;const before=f.request.mock.calls.length;
 await expect(client.listProjects({params:undefined,query:{page:1,pageSize:20},body:undefined})).rejects.toMatchObject({name:"AuthenticationError"});
 expect(f.request).toHaveBeenCalledTimes(before);
});

it("项目元数据与普通读取共用当前组的展示缓存，实时读和切组不会误用该缓存", async () => {
  f.request.mockClear();
  const input = { params: undefined, query: { page: 1, pageSize: 100 }, body: undefined };
  const ctx = { userId: "project-owner", requestId: "project-list", groupId: "group-a", source: "user" as const };
  const cached = createCachedPageClient(ctx);
  const fresh = createServerClient(ctx);
  expect(f.request).not.toHaveBeenCalled();
  await cached.listProjects(input);
  const page = await cached.listProjectsWithMeta(input);
  expect(page).toEqual({ data: [], meta: { requestId: "real", total: 0, page: 1, pageSize: 20 } });
  expect(f.request).toHaveBeenCalledExactlyOnceWith(ENDPOINTS.listProjects, input, ctx);
  expect(f.readPageRevision).toHaveBeenCalled();
  await fresh.listProjectsWithMeta(input);
  expect(f.request).toHaveBeenCalledTimes(2);
  const other = { ...ctx, groupId: "group-b" };
  await createCachedPageClient(other).listProjectsWithMeta(input);
  expect(f.request).toHaveBeenCalledTimes(3);
  expect(f.request).toHaveBeenLastCalledWith(ENDPOINTS.listProjects, input, other);
});

it("项目元数据端口仍校验真实列表信封，拒绝非法总数，不重试或回退", async () => {
  f.request.mockClear().mockResolvedValueOnce({ data: [], meta: { requestId: "bad", total: -1, page: 1, pageSize: 50 } });
  const api = createServerClient({ userId: "owner", groupId: "g", requestId: "bad", source: "user" });
  await expect(api.listProjectsWithMeta({ params: undefined, query: { page: 1, pageSize: 100 }, body: undefined }))
    .rejects.toMatchObject({ name: "ZodError" });
  expect(f.request).toHaveBeenCalledOnce();
});
