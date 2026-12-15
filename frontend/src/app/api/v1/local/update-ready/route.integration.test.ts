// @vitest-environment node
import {expect, it, vi} from "vitest";
import {randomUUID} from "node:crypto";
import {HANDSHAKE_HEADER} from "@/lib/loopback-core";
import {trackWorkbenchRender} from "@/server/desktop-update-readiness";
import {__resetPersistenceForTests, getIdentityService} from "@/server/persistence-client";
import {POST} from "./route";

it("真实本地服务共享内存数据库，后台导出开始和结束都能在下一次安装预检看到", async () => {
  const token = randomUUID();
  vi.stubEnv("DATABASE_URL",undefined);
  vi.stubEnv("PGLITE_DATA_DIR",undefined);
  vi.stubEnv("CREATOROS_DESKTOP","1");
  vi.stubEnv("CREATOROS_DISABLE_SCHEDULER","1");
  vi.stubEnv("CREATOROS_SIDECAR_HANDSHAKE_TOKEN",token);
  const check = async (pass: string) => {
    const response = await POST(new Request("http://127.0.0.1:47891/api/v1/local/update-ready", {
      method:"POST", headers:{[HANDSHAKE_HEADER]:pass},
    }));
    return [response.status,await response.json()];
  };
  try {
    expect((await check("invalid"))[0]).toBe(403);
    // 只观察既有的持久层。启动尚未完成时，预检不能顺带建库或唤起任务队列。
    expect(await check(token)).toEqual([503,{ready:false}]);
    expect(Reflect.get(globalThis, "__creatorosPersistence")).toBeUndefined();
    await getIdentityService();
    expect(await check(token)).toEqual([200,{ready:true}]);
    const release = trackWorkbenchRender();
    try {
      expect(await check(token)).toEqual([200,{ready:false}]);
    } finally { release(); }
    expect(await check(token)).toEqual([200,{ready:true}]);
  } finally {
    __resetPersistenceForTests();
    vi.unstubAllEnvs();
  }
},120_000);
