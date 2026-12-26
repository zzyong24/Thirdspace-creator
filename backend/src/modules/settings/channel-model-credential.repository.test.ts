import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { createDb, type Db, type RequestContext } from "@creatoros/backend";
import { isEncrypted } from "@creatoros/backend";

import { channelModelCredentials } from "./settings.db-schema";
import { createSettingsRepository, SECRET_DECRYPT_FAIL_SENTINEL } from "./settings.repository";

const ctxA: RequestContext = { userId: "user-a", requestId: "req-a", source: "user" };
const ctxB: RequestContext = { userId: "user-b", requestId: "req-b", source: "user" };
const KEY = Buffer.alloc(32, 9);

describe("T-1507 官方模型路由按已验签范围批量读取", () => {
  const scope = "scope-a";
  const deps = {now: () => "2026-08-02T00:00:00.000Z", nextId: (prefix: string) => prefix, masterKey: KEY};
  let store: Awaited<ReturnType<typeof createDb>>;
  let repo: ReturnType<typeof createSettingsRepository>;
  beforeAll(async () => {
    store = await createDb();
    repo = createSettingsRepository(store.db, deps);
    for (const [service, value] of Object.entries({
      "__model_selection__:default": '{"id":" selected "}',
      "__model_selection__:legacy": "legacy-option",
      "__model_selection__:invalid": '{"id":12}',
      "__model_selection__:empty": "null",
      "available": "fixture-a",
      "sentinel": SECRET_DECRYPT_FAIL_SENTINEL,
      "unrelated": "fixture-b",
    })) await repo.putChannelModelCredential(ctxA, scope, service, value);
    const other = createSettingsRepository(store.db, {...deps, masterKey: Buffer.alloc(32, 7)});
    for (const name of ["__model_selection__:broken", "broken"]) {
      await other.putChannelModelCredential(ctxA, scope, name, "other-key-fixture");
    }
    for (const name of ["__model_selection__:missing", "missing"]) {
      await repo.putChannelModelCredential(ctxB, scope, name, "other-user");
      await repo.putChannelModelCredential(ctxA, "scope-b", name, "other-scope");
    }
  });
  afterAll(async () => store?.client.close());

  it("只查指定选择和服务各一次，单行损坏不影响其余选择，结果没有服务密钥", async () => {
    const capabilities = ["default", "legacy", "invalid", "empty", "broken", "missing"];
    const services = ["available", "sentinel", "broken", "missing"];
    const query = vi.spyOn(store.client, "query");
    try {
      const selected = await repo.getChannelModelSelections(ctxA, scope, [...capabilities, "default"]);
      const availability = await repo.getChannelModelCredentialAvailability(ctxA, scope, [...services, "available"]);
      expect(selected).toStrictEqual({
        selections: {default:"selected", legacy:"legacy-option", invalid:null, empty:null, broken:null, missing:null},
        selectionErrors: {broken:true},
      });
      expect(availability).toStrictEqual({available:true, sentinel:false, broken:false, missing:false});
      expect(query).toHaveBeenCalledTimes(2);
      expect(query.mock.calls.map(call => call[1])).toEqual([
        [ctxA.userId, scope, ...capabilities.map(c => `__model_selection__:${c}`)],
        [ctxA.userId, scope, ...services],
      ]);
      expect(await repo.getChannelModelSelections(ctxA, scope, [])).toEqual({selections:{}, selectionErrors:{}});
      expect(await repo.getChannelModelCredentialAvailability(ctxA, scope, [])).toEqual({});
      expect(query).toHaveBeenCalledTimes(2);
    } finally { query.mockRestore(); }
  });

  it("主密钥缺失时区分未配置与读取出错，批量查询失败只回到原逐项读取", async () => {
    const noKey = createSettingsRepository(store.db, {...deps, masterKey: undefined});
    expect(await noKey.getChannelModelSelections(ctxA, scope, ["default", "missing"])).toEqual({
      selections:{default:null, missing:null}, selectionErrors:{default:true},
    });
    expect(await noKey.getChannelModelCredentialAvailability(ctxA, scope, ["available", "missing"])).toEqual({available:false, missing:false});
    const query = vi.spyOn(store.client, "query").mockRejectedValueOnce(new Error("批量读取失败"));
    try {
      expect(await repo.getChannelModelSelections(ctxA, scope, ["default", "broken", "missing"])).toEqual({
        selections:{default:"selected", broken:null, missing:null}, selectionErrors:{broken:true},
      });
      expect(query).toHaveBeenCalledTimes(4);
      query.mockRejectedValueOnce(new Error("单项读取失败"));
      expect(await repo.getChannelModelCredentialAvailability(ctxA, scope, ["available"])).toEqual({available:false});
      expect(query).toHaveBeenCalledTimes(5);
    } finally { query.mockRestore(); }
  });

  it("读取走提交事务，回滚后不沿用上次选择和服务状态", async () => {
    await expect(store.db.transaction(async tx => {
      const local = createSettingsRepository(tx as unknown as Db, deps);
      await local.putChannelModelCredential(ctxA, scope, "__model_selection__:default", "changed");
      await local.putChannelModelCredential(ctxA, scope, "missing", "fixture-tx");
      expect((await local.getChannelModelSelections(ctxA, scope, ["default"])).selections).toEqual({default:"changed"});
      expect(await local.getChannelModelCredentialAvailability(ctxA, scope, ["missing"])).toEqual({missing:true});
      throw new Error("测试回滚");
    })).rejects.toThrow("测试回滚");
    expect((await repo.getChannelModelSelections(ctxA, scope, ["default"])).selections).toEqual({default:"selected"});
    expect(await repo.getChannelModelCredentialAvailability(ctxA, scope, ["missing"])).toEqual({missing:false});
  });
});

describe("T-645 渠道 service Key 本地隔离存储", () => {
  async function openTestDb() {
    const {db, client} = await createDb();
    onTestFinished(() => client.close());
    return db;
  }

  it("按 user + scope + service 加密保存并可供 resolver 读取", async () => {
    const db = await openTestDb();
    const repo = createSettingsRepository(db, {
      now: () => "2026-08-02T00:00:00.000Z",
      nextId: (prefix) => `${prefix}-1`,
      masterKey: KEY,
    });

    await repo.putChannelModelCredential(ctxA, "scope-a", "service-text", "sk-secret");
    const raw = await db
      .select()
      .from(channelModelCredentials)
      .where(
        and(
          eq(channelModelCredentials.userId, ctxA.userId),
          eq(channelModelCredentials.scopeId, "scope-a"),
          eq(channelModelCredentials.serviceId, "service-text"),
        ),
      );
    expect(raw).toHaveLength(1);
    expect(isEncrypted(raw[0]!.encryptedSecret)).toBe(true);
    expect(raw[0]!.encryptedSecret).not.toContain("sk-secret");
    await expect(
      repo.getChannelModelCredential(ctxA, "scope-a", "service-text"),
    ).resolves.toBe("sk-secret");
  });

  it("同 service 在不同用户或不同 scope 不可见，切回原 scope 可读", async () => {
    const db = await openTestDb();
    const repo = createSettingsRepository(db, {
      now: () => "2026-08-02T00:00:00.000Z",
      nextId: (prefix) => `${prefix}-1`,
      masterKey: KEY,
    });
    await repo.putChannelModelCredential(ctxA, "scope-a", "service-asr", "sk-asr");

    await expect(
      repo.getChannelModelCredential(ctxA, "scope-b", "service-asr"),
    ).resolves.toBeNull();
    await expect(
      repo.getChannelModelCredential(ctxB, "scope-a", "service-asr"),
    ).resolves.toBeNull();
    await expect(
      repo.getChannelModelCredential(ctxA, "scope-a", "service-asr"),
    ).resolves.toBe("sk-asr");
  });

  it("没有 desktop master key 时拒绝保存，不降级成明文", async () => {
    const db = await openTestDb();
    const repo = createSettingsRepository(db, {
      now: () => "2026-08-02T00:00:00.000Z",
      nextId: (prefix) => `${prefix}-1`,
    });

    await expect(
      repo.putChannelModelCredential(ctxA, "scope-a", "service-text", "sk-plain"),
    ).rejects.toThrow(/master key/);
  });
});
