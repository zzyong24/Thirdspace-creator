import { describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/pglite";

import {
  benchmarkSources,
  benchmarkWorks,
  createDb,
  executionTasks,
  favoritesFolders,
  favoritesItems,
  intelligenceItems,
  intelligenceTransforms,
  intelligenceSources,
  intelligenceSourceCollectionMemberships,
  intelligenceSyncRunEvents,
  intelligenceSyncRuns,
  intelligenceMigrationLedgers,
  intelligenceCollections,
  itemSourceObservations,
  itemMetricSnapshots,
  itemTranscripts,
  projectIntelligenceReferences,
  sourceSnapshots,
  trendSources,
  eq,
} from "@creatoros/backend";
import type { RequestContext } from "@creatoros/contract";
import { createPersistentTaskService } from "../execution";
import { createAccountGroupService } from "../platform-account/account-group.service";
import { createIntelligenceService } from "./intelligence.service";

const ctx: RequestContext = {
  userId: "user-1",
  accountId: "account-1",
  requestId: "request-1",
  source: "user",
};
const ctxAccount2: RequestContext = {
  ...ctx,
  accountId: "account-2",
  requestId: "request-account-2",
};

function deps() {
  let serial = 0;
  const clock = { value: "2026-07-23T12:00:00.000Z" };
  const accounts = new Map<
    string,
    {
      accountId: string;
      accountHandle: string;
      platform: string;
      status: "active" | "archived";
    }
  >([
    [
      "account-1",
      {
        accountId: "account-1",
        accountHandle: "@创作号",
        platform: "douyin",
        status: "active" as const,
      },
    ],
    [
      "account-2",
      {
        accountId: "account-2",
        accountHandle: "@观察号",
        platform: "douyin",
        status: "active" as const,
      },
    ],
  ]);
  return {
    clock,
    accounts,
    now: () => clock.value,
    nextId: (prefix: string) => `${prefix}-${++serial}`,
    collectorAccounts: {
      listCollectorAccounts: async () => [...accounts.values()],
      getCollectorAccount: async (
        _ctx: RequestContext,
        accountId: string,
      ) => accounts.get(accountId) ?? null,
    },
  };
}

describe("T-482 内容雷达领域主链", () => {
  it("T1074 读取父分类不初始化/恢复任务，锁读必须同事务，归档/跨用户/跨工作区拒绝", async () => {
    const {db,client}=await createDb(),d=deps();
    const tasks=createPersistentTaskService(db,d),service=createIntelligenceService(db,{...d,tasks});
    try {
      const parent=await service.createCollection(ctx,{name:"纯读父分类",parentId:null,idempotencyKey:"parent"});
      const before=await db.select().from(intelligenceCollections),taskBefore=await db.select().from(executionTasks);
      expect(await service.readCollection(ctx,parent.id)).toEqual(parent);
      expect(await db.select().from(intelligenceCollections)).toEqual(before);
      expect(await db.select().from(executionTasks)).toEqual(taskBefore);
      await expect(service.readCollection({...ctx,userId:"other"},parent.id)).rejects.toThrow();
      await expect(service.readCollection(ctxAccount2,parent.id)).rejects.toThrow();
      await expect(service.readCollection(ctx,parent.id,{forUpdate:true})).rejects.toThrow(/事务/);
      await db.transaction(async tx=>{
        const owner=createIntelligenceService(tx as any,{...d,tasks});
        expect(await owner.readCollection(ctx,parent.id,{forUpdate:true})).toEqual(parent);
      });
      await db.update(intelligenceCollections).set({archivedAt:d.now()}).where(eq(intelligenceCollections.id,parent.id));
      await expect(service.readCollection(ctx,parent.id)).rejects.toThrow();
      await expect(service.createCollection(ctx,{name:"不得挂在归档父项",parentId:parent.id,idempotencyKey:"child"})).rejects.toThrow();
      expect(await db.select().from(intelligenceCollections)).toHaveLength(1);
    } finally {await client.close();}
  });
  it("[T-546] 旧收藏来源缺 collectorAccountId 时从受控 browserSessionRef 恢复并可手动同步", async () => {
    const { db, client } = await createDb();
    const d = deps();
    const tasks = createPersistentTaskService(db, d);
    const service = createIntelligenceService(db, { ...d, tasks });
    try {
      await db.insert(intelligenceSources).values({
        id: "legacy-favorites-without-collector",
        userId: ctx.userId,
        accountId: ctx.accountId!,
        collectionId: null,
        type: "favorites_folder",
        platform: "douyin",
        displayName: "选题",
        canonicalUrl: null,
        canonicalUrlHash: null,
        externalKey: "选题",
        browserSessionRef: `douyin-profile:${ctx.accountId}`,
        adapterConfig: {
          type: "favorites_folder",
          folderId: "选题",
        },
        monitorEnabled: false,
        syncPolicy: { mode: "manual" },
        extractionInstruction: null,
        status: "active",
        version: 1,
        lastRunAt: null,
        nextRunAt: null,
        createdAt: d.clock.value,
        updatedAt: d.clock.value,
      });

      const started = await service.startRun(
        ctx,
        "legacy-favorites-without-collector",
        {
          trigger: "manual",
          idempotencyKey: "legacy-favorites-manual",
        },
      );
      expect(started.run.status).toBe("queued");
      await expect(
        service.getSourceExecutionInput(
          ctx,
          "legacy-favorites-without-collector",
        ),
      ).resolves.toMatchObject({
        config: {
          type: "favorites_folder",
          collectorAccountId: "account-1",
          folderId: "选题",
        },
      });
    } finally {
      await client.close();
    }
  });

  it("[T-1409] 未登录抖音可先保存博主主页，同步前关联采集账号", async () => {
    const { db, client } = await createDb();
    const d = deps();
    const tasks = createPersistentTaskService(db, d);
    const service = createIntelligenceService(db, { ...d, tasks });
    try {
      const config = {
        type: "creator_profile" as const,
        canonicalUrl: "https://www.douyin.com/user/MS4wLjABAAAA-unbound",
        externalAccountId: "MS4wLjABAAAA-unbound",
      };
      const created = await service.createSource(ctx, {
        collectionId: null,
        type: "creator_profile",
        config,
        displayName: "未登录添加的博主",
        monitorEnabled: true,
        runInitial: true,
        idempotencyKey: "unbound-profile",
      });
      expect(created.run).toBeNull();
      expect(created.source).toMatchObject({ collector: null, browserSessionRef: null, displayName: "未登录添加的博主" });
      const again = await service.createSource(ctx, {
        collectionId: null, type: "creator_profile", config, monitorEnabled: true, runInitial: false, idempotencyKey: "unbound-profile-again",
      });
      expect(again.source.id).toBe(created.source.id);

      await expect(service.startRun(ctx, created.source.id, { trigger: "manual", idempotencyKey: "unbound-manual" }))
        .rejects.toThrow(/关联抖音采集账号/);
      await expect(service.getSourceExecutionInput(ctx, created.source.id)).rejects.toThrow(/关联抖音采集账号/);
      d.clock.value = "2026-07-25T12:00:00.000Z";
      await expect(service.enqueueDueSourceRuns(ctx)).resolves.toBe(0);
      await expect(service.listSources(ctx, { limit: 10 })).resolves.toMatchObject({
        rows: [expect.objectContaining({ id: created.source.id, nextRunAt: "2026-07-26T12:00:00.000Z" })],
      });

      await expect(service.updateSource(ctx, created.source.id, { collectorAccountId: "account-missing", expectedVersion: created.source.version }))
        .rejects.toThrow();
      const attached = await service.updateSource(ctx, created.source.id, { collectorAccountId: "account-1", expectedVersion: created.source.version });
      expect(attached.collector).toMatchObject({ accountId: "account-1", availability: "active" });
      expect(attached.externalKey).toBe("profile:account-1:MS4wLjABAAAA-unbound");
      await expect(service.updateSource(ctx, created.source.id, { collectorAccountId: "account-2", expectedVersion: attached.version }))
        .rejects.toThrow(/已关联其他采集账号/);
      const started = await service.startRun(ctx, created.source.id, { trigger: "manual", idempotencyKey: "bound-manual" });
      expect(started.run.status).toBe("queued");
    } finally {
      await client.close();
    }
  });

  it("[T-1409] 补关联时同账号已有同一主页 → 冲突，不制造重复来源", async () => {
    const { db, client } = await createDb();
    const d = deps();
    const tasks = createPersistentTaskService(db, d);
    const service = createIntelligenceService(db, { ...d, tasks });
    try {
      const base = { canonicalUrl: "https://www.douyin.com/user/MS4wLjABAAAA-dup", externalAccountId: "MS4wLjABAAAA-dup" };
      await service.createSource(ctx, {
        collectionId: null, type: "creator_profile", config: { type: "creator_profile", collectorAccountId: "account-1", ...base },
        monitorEnabled: false, runInitial: false, idempotencyKey: "bound-dup",
      });
      const unbound = await service.createSource(ctx, {
        collectionId: null, type: "creator_profile", config: { type: "creator_profile", ...base },
        monitorEnabled: false, runInitial: false, idempotencyKey: "unbound-dup",
      });
      await expect(service.updateSource(ctx, unbound.source.id, { collectorAccountId: "account-1", expectedVersion: unbound.source.version }))
        .rejects.toThrow(/已有这个博主主页/);
    } finally {
      await client.close();
    }
  });

  it("[T-1409] 到期的未关联主页让出每日名额，不挡住已关联来源", async () => {
    const { db, client } = await createDb();
    const d = deps();
    const tasks = createPersistentTaskService(db, d);
    const service = createIntelligenceService(db, { ...d, tasks });
    try {
      const unbound = await service.createSource(ctx, {
        collectionId: null,
        type: "creator_profile",
        config: {
          type: "creator_profile",
          canonicalUrl: "https://www.douyin.com/user/MS4wLjABAAAA-defer",
          externalAccountId: "MS4wLjABAAAA-defer",
        },
        monitorEnabled: true,
        runInitial: false,
        idempotencyKey: "unbound-defer",
      });
      d.clock.value = "2026-07-23T12:00:01.000Z";
      const bound = await service.createSource(ctx, {
        collectionId: null,
        type: "creator_profile",
        config: {
          type: "creator_profile",
          collectorAccountId: "account-1",
          canonicalUrl: "https://www.douyin.com/user/MS4wLjABAAAA-bound",
          externalAccountId: "MS4wLjABAAAA-bound",
        },
        monitorEnabled: true,
        runInitial: false,
        idempotencyKey: "bound-defer",
      });
      d.clock.value = "2026-07-24T12:00:02.000Z";

      await expect(service.enqueueDueSourceRuns(ctx, 1)).resolves.toBe(1);
      await expect(service.listRuns(ctx, bound.source.id)).resolves.toMatchObject({ total: 1 });
      await expect(service.listRuns(ctx, unbound.source.id)).resolves.toMatchObject({ total: 0 });
      const listed = await service.listSources(ctx, { limit: 10 });
      expect(listed.rows.find((row) => row.id === unbound.source.id)?.nextRunAt).toBe("2026-07-25T12:00:02.000Z");
    } finally {
      await client.close();
    }
  });

  it("[T-546] 进程重启后的过期来源租约会恢复并复用原 run，不再永久占用同步按钮", async () => {
    const { db, client } = await createDb();
    const d = deps();
    const tasks = createPersistentTaskService(db, d);
    const service = createIntelligenceService(db, { ...d, tasks });
    try {
      const created = await service.createSource(ctx, {
        collectionId: null,
        type: "darkhorse_query",
        config: {
          type: "darkhorse_query",
          collectorAccountId: "account-1",
          keyword: "AI 工具",
          board: "low_follower_breakout",
        },
        monitorEnabled: false,
        runInitial: true,
        idempotencyKey: "stale-darkhorse-source",
      });
      if (!created.run) throw new Error("expected initial run");
      const claim = await tasks.claimNext({
        workerId: "worker-before-restart",
        kinds: ["source_sync"],
        leaseSeconds: 30,
      });
      expect(claim?.task.status).toBe("running");

      d.clock.value = "2026-07-23T12:01:00.000Z";
      const resumed = await service.startRun(ctx, created.source.id, {
        trigger: "manual",
        idempotencyKey: "resume-stale-darkhorse",
      });

      expect(resumed.run.id).toBe(created.run.id);
      expect(resumed.task.status).toBe("queued");
      const runs = await service.listRuns(ctx, created.source.id);
      expect(runs.rows).toHaveLength(1);
    } finally {
      await client.close();
    }
  });

  it("[T-570] 打开工作台会对账过期租约，不把历史黑马 run 永久显示为同步中", async () => {
    const { db, client } = await createDb();
    const d = deps();
    const tasks = createPersistentTaskService(db, d);
    const service = createIntelligenceService(db, { ...d, tasks });
    try {
      const created = await service.createSource(ctx, {
        collectionId: null,
        type: "darkhorse_query",
        config: {
          type: "darkhorse_query",
          collectorAccountId: "account-1",
          keyword: "AI 工具",
          board: "low_follower_breakout",
        },
        monitorEnabled: false,
        runInitial: true,
        idempotencyKey: "workspace-stale-darkhorse",
      });
      if (!created.run || !created.task) throw new Error("expected initial run");
      const claim = await tasks.claimTask({
        taskId: created.task.id,
        workerId: "worker-before-close",
        leaseSeconds: 30,
      });
      expect(claim?.task.status).toBe("running");
      await db
        .update(intelligenceSyncRuns)
        .set({ status: "running", startedAt: d.clock.value })
        .where(eq(intelligenceSyncRuns.id, created.run.id));

      d.clock.value = "2026-07-23T12:01:00.000Z";
      const workspace = await service.getWorkspace(ctx);

      expect(
        workspace.health.find(
          (health) => health.sourceId === created.source.id,
        )?.lastRunStatus,
      ).toBe("queued");
      await expect(service.getRun(ctx, created.run.id)).resolves.toMatchObject({
        run: { status: "queued" },
      });
    } finally {
      await client.close();
    }
  });

  it("[T-546] active run 遇到 failed/cancelled/blocked 终态任务会先收敛，再允许新同步", async () => {
    const { db, client } = await createDb();
    const d = deps();
    const tasks = createPersistentTaskService(db, d);
    const service = createIntelligenceService(db, { ...d, tasks });
    try {
      const cases = [
        { taskStatus: "failed", runStatus: "failed" },
        { taskStatus: "cancelled", runStatus: "failed" },
        { taskStatus: "blocked", runStatus: "blocked" },
      ] as const;
      for (const [index, testCase] of cases.entries()) {
        const created = await service.createSource(ctx, {
          collectionId: null,
          type: "rss",
          config: {
            type: "rss",
            url: `https://example.com/terminal-${testCase.taskStatus}.xml`,
          },
          monitorEnabled: false,
          runInitial: true,
          idempotencyKey: `terminal-${testCase.taskStatus}`,
        });
        if (!created.run || !created.task) {
          throw new Error("expected initial run");
        }
        if (testCase.taskStatus === "cancelled") {
          await tasks.command(ctx, {
            taskIds: [created.task.id],
            command: "cancel",
            idempotencyKey: `cancel-${index}`,
          });
        } else {
          if (testCase.taskStatus === "failed") {
            await db
              .update(executionTasks)
              .set({ maxAttempts: 1 })
              .where(eq(executionTasks.id, created.task.id));
          }
          const claim = await tasks.claimTask({
            taskId: created.task.id,
            workerId: `terminal-worker-${index}`,
            leaseSeconds: 30,
          });
          if (!claim) throw new Error("expected task claim");
          if (testCase.taskStatus === "blocked") {
            await tasks.finish({
              taskId: created.task.id,
              workerId: claim.lease.workerId,
              attempt: claim.lease.attempt,
              status: "blocked",
              errorCode: "LOGIN_REQUIRED",
              errorMessage: "LOGIN_REQUIRED",
            });
          } else {
            d.clock.value = new Date(
              Date.parse(d.clock.value) + 60_000,
            ).toISOString();
          }
        }

        const restarted = await service.startRun(ctx, created.source.id, {
          trigger: "manual",
          idempotencyKey: `restart-${testCase.taskStatus}`,
        });
        expect(restarted.run.id).not.toBe(created.run.id);
        const runs = await service.listRuns(ctx, created.source.id);
        expect(
          runs.rows.find((row) => row.id === created.run!.id)?.status,
        ).toBe(testCase.runStatus);
        expect(
          runs.rows.find((row) => row.id === restarted.run.id)?.status,
        ).toBe("queued");
      }
    } finally {
      await client.close();
    }
  });

  it("[T-546] manual/schedule 并发同一来源只复用一个 active task/run", async () => {
    const { db, client } = await createDb();
    const d = deps();
    const tasks = createPersistentTaskService(db, d);
    const service = createIntelligenceService(db, { ...d, tasks });
    try {
      const created = await service.createSource(ctx, {
        collectionId: null,
        type: "rss",
        config: {
          type: "rss",
          url: "https://example.com/concurrent-source.xml",
        },
        monitorEnabled: false,
        runInitial: false,
        idempotencyKey: "concurrent-source",
      });
      const [manual, schedule] = await Promise.all([
        service.startRun(ctx, created.source.id, {
          trigger: "manual",
          idempotencyKey: "concurrent-manual",
        }),
        service.startRun(ctx, created.source.id, {
          trigger: "schedule",
          idempotencyKey: "concurrent-schedule",
        }),
      ]);

      expect(schedule.task.id).toBe(manual.task.id);
      expect(schedule.run.id).toBe(manual.run.id);
      expect(
        (
          await tasks.list(ctx, {
            kind: "source_sync",
            ownerId: created.source.id,
          })
        ).rows,
      ).toHaveLength(1);
      expect(await service.listRuns(ctx, created.source.id)).toMatchObject({
        total: 1,
      });
    } finally {
      await client.close();
    }
  });

  it("[T-537] owner 与 collector 分离固化，换 collector 不碰撞且 claim 前重新验资格", async () => {
    const { db, client } = await createDb();
    const d = deps();
    const tasks = createPersistentTaskService(db, d);
    const service = createIntelligenceService(db, { ...d, tasks });
    try {
      const first = await service.createSource(ctx, {
        collectionId: null,
        type: "creator_profile",
        config: {
          type: "creator_profile",
          collectorAccountId: "account-2",
          canonicalUrl: "https://www.douyin.com/user/sec-target",
          externalAccountId: "sec-target",
        },
        monitorEnabled: true,
        runInitial: false,
        idempotencyKey: "source-account-2",
      });
      expect(first.source).toMatchObject({
        accountId: "account-1",
        externalKey: "profile:account-2:sec-target",
        browserSessionRef: null,
        collector: {
          accountId: "account-2",
          accountHandle: "@观察号",
          availability: "active",
        },
      });

      const ownerCollector = await service.createSource(ctx, {
        collectionId: null,
        type: "creator_profile",
        config: {
          type: "creator_profile",
          collectorAccountId: "account-1",
          canonicalUrl: "https://www.douyin.com/user/sec-target",
          externalAccountId: "sec-target",
        },
        monitorEnabled: false,
        runInitial: false,
        idempotencyKey: "source-account-1",
      });
      expect(ownerCollector.source.id).not.toBe(first.source.id);

      d.accounts.set("account-2", {
        ...d.accounts.get("account-2")!,
        status: "archived",
      });
      await expect(
        service.getSourceExecutionInput(ctx, first.source.id),
      ).rejects.toMatchObject({ name: "IntelligenceValidationError" });
    } finally {
      await client.close();
    }
  });

  it("首次打开内容雷达会幂等迁移旧信号源，并留下数量校验账本", async () => {
    const { db, client } = await createDb();
    const d = deps();
    const tasks = createPersistentTaskService(db, d);
    const service = createIntelligenceService(db, { ...d, tasks });
    try {
      await db.insert(benchmarkSources).values({
        id: "legacy-benchmark-source",
        userId: ctx.userId,
        accountId: ctx.accountId!,
        platform: "douyin",
        externalAccountId: "sec-legacy",
        nickname: "旧对标博主",
        homeUrl: "https://www.douyin.com/user/sec-legacy",
        note: null,
        enabled: true,
        createdAt: d.clock.value,
        updatedAt: d.clock.value,
      });
      await db.insert(benchmarkWorks).values({
        id: "legacy-benchmark-work",
        userId: ctx.userId,
        accountId: ctx.accountId!,
        sourceId: "legacy-benchmark-source",
        sourceExternalAccountId: "sec-legacy",
        platform: "douyin",
        awemeId: "7300000000000000001",
        description: "旧对标作品",
        diggCount: 99,
        commentCount: 8,
        collectCount: 7,
        shareCount: 6,
        duration: 12_000,
        createTime: d.clock.value,
        isViral: true,
        viralMultiple: 3,
        discovery: "benchmark",
        authorFollowerCount: null,
        discoveryKeyword: null,
        teardownStatus: "pending",
        transcript: "旧对标逐字稿",
        transcriptStatus: "done",
        capturedAt: d.clock.value,
        createdAt: d.clock.value,
        updatedAt: d.clock.value,
      });
      await db.insert(trendSources).values({
        id: "legacy-web-source",
        userId: ctx.userId,
        accountId: ctx.accountId!,
        name: "旧网页",
        url: "https://example.com/hot",
        sourceType: "web",
        domain: "example.com",
        note: null,
        enabled: true,
        createdAt: d.clock.value,
        updatedAt: d.clock.value,
      });
      await db.insert(favoritesFolders).values({
        id: "legacy-favorite-folder",
        userId: ctx.userId,
        accountId: ctx.accountId!,
        name: "选题收藏",
        collectsId: "collects-1",
        note: null,
        enabled: true,
        lastSyncedAt: d.clock.value,
        createdAt: d.clock.value,
        updatedAt: d.clock.value,
      });
      await db.insert(favoritesItems).values({
        id: "legacy-favorite-item",
        userId: ctx.userId,
        accountId: ctx.accountId!,
        folderId: "legacy-favorite-folder",
        awemeId: "7300000000000000002",
        title: "旧收藏作品",
        authorNickname: "收藏博主",
        url: "https://www.douyin.com/video/7300000000000000002",
        status: "pending",
        candidateId: null,
        transcript: null,
        distillStatus: null,
        distillResult: {},
        createdAt: d.clock.value,
        updatedAt: d.clock.value,
      });

      expect(await service.isLegacySignalSourceWriteFenced(ctx)).toBe(false);
      const first = await service.getWorkspace(ctx);
      expect(first.sources.map((source) => source.displayName)).toEqual(
        expect.arrayContaining(["旧对标博主", "旧网页", "选题收藏"]),
      );
      const items = await service.listItems(ctx, {
        limit: 100,
        offset: 0,
        sort: "newest",
      });
      expect(items.rows.map((row) => row.item.canonicalUrl)).toEqual(
        expect.arrayContaining([
          "https://www.douyin.com/video/7300000000000000001",
          "https://www.douyin.com/video/7300000000000000002",
        ]),
      );
      const migrated = items.rows.find(
        (row) => row.item.externalId === "7300000000000000001",
      );
      expect(migrated?.latestMetric).toMatchObject({
        likeCount: 99,
        commentCount: 8,
        collectCount: 7,
        shareCount: 6,
      });
      expect(
        (await service.getItem(ctx, migrated!.item.id)).transcript,
      ).toMatchObject({ status: "done", text: "旧对标逐字稿" });

      const second = await service.getWorkspace(ctx);
      expect(second.sources).toHaveLength(first.sources.length);
      expect(
        (await service.listItems(ctx, { limit: 100, offset: 0 })).rows,
      ).toHaveLength(2);
      const ledgers = await db.select().from(intelligenceMigrationLedgers);
      expect(ledgers).toHaveLength(1);
      expect(ledgers[0]).toMatchObject({
        stage: "retired",
        writeFenceEnabled: true,
      });
      expect(await service.isLegacySignalSourceWriteFenced(ctx)).toBe(true);
      expect(ledgers[0]?.counts).toMatchObject({
        legacyBenchmarkSources: 1,
        legacyBenchmarkWorks: 1,
        legacyTrendSources: 1,
        legacyFavoritesFolders: 1,
        legacyFavoritesItems: 1,
        migratedSources: 3,
        migratedItems: 2,
        orphanCount: 0,
      });
    } finally {
      await client.close();
    }
  });

  it("旧网页信源包含分享文案时提取有效 URL，无有效 URL 时登记 orphan 而不拖垮工作区", async () => {
    const { db, client } = await createDb();
    const d = deps();
    const tasks = createPersistentTaskService(db, d);
    const service = createIntelligenceService(db, { ...d, tasks });
    try {
      await db.insert(trendSources).values([
        {
          id: "legacy-share-text-source",
          userId: ctx.userId,
          accountId: ctx.accountId!,
          name: "旧抖音分享信源",
          url: "4- 长按复制此条消息，打开抖音搜索。 https://v.douyin.com/gSImUxElK4Q/ 0@0.com :1pm",
          sourceType: "web",
          domain: "v.douyin.com",
          note: null,
          enabled: true,
          createdAt: d.clock.value,
          updatedAt: d.clock.value,
        },
        {
          id: "legacy-invalid-text-source",
          userId: ctx.userId,
          accountId: ctx.accountId!,
          name: "无效旧信源",
          url: "这里只剩下无法解析的历史分享口令",
          sourceType: "web",
          domain: "unknown",
          note: null,
          enabled: true,
          createdAt: d.clock.value,
          updatedAt: d.clock.value,
        },
      ]);

      const workspace = await service.getWorkspace(ctx);
      expect(
        workspace.sources.find((source) => source.displayName === "旧抖音分享信源"),
      ).toMatchObject({ canonicalUrl: "https://v.douyin.com/gSImUxElK4Q/" });
      expect(
        workspace.sources.some((source) => source.displayName === "无效旧信源"),
      ).toBe(false);

      const ledgers = await db.select().from(intelligenceMigrationLedgers);
      expect(ledgers[0]?.counts).toMatchObject({
        legacyTrendSources: 2,
        migratedSources: 1,
        orphanCount: 1,
      });
      expect(ledgers[0]?.orphanReport).toMatchObject({
        count: 1,
        samples: ["trend_source:legacy-invalid-text-source:invalid_url"],
      });
    } finally {
      await client.close();
    }
  });

  it("首次打开按账号创建“我的收藏”和“黑马发现”系统分类", async () => {
    const { db, client } = await createDb();
    const d = deps();
    const tasks = createPersistentTaskService(db, d);
    const service = createIntelligenceService(db, { ...d, tasks });
    try {
      const first = await service.getWorkspace(ctx);
      expect(first.collections.map((row) => [row.name, row.kind])).toEqual([
        ["我的收藏", "system"],
        ["黑马发现", "system"],
      ]);
      const again = await service.getWorkspace(ctx);
      expect(again.collections).toHaveLength(2);
    } finally {
      await client.close();
    }
  });

  it("自定义分类支持版本校验，重名与循环父子关系会拒绝", async () => {
    const { db, client } = await createDb();
    const d = deps();
    const tasks = createPersistentTaskService(db, d);
    const service = createIntelligenceService(db, { ...d, tasks });
    try {
      const parent = await service.createCollection(ctx, {
        name: "AI 工具",
        parentId: null,
        idempotencyKey: "collection-ai",
      });
      const child = await service.createCollection(ctx, {
        name: "模型评测",
        parentId: parent.id,
        idempotencyKey: "collection-model",
      });
      await expect(
        service.createCollection(ctx, {
          name: " AI   工具 ",
          parentId: null,
          idempotencyKey: "collection-ai-duplicate",
        }),
      ).rejects.toMatchObject({ name: "ConflictError" });

      const renamed = await service.updateCollection(ctx, parent.id, {
        name: "AI 产品",
        expectedVersion: parent.version,
      });
      expect(renamed.version).toBe(2);
      await expect(
        service.updateCollection(ctx, parent.id, {
          sortOrder: 2,
          expectedVersion: parent.version,
        }),
      ).rejects.toMatchObject({ name: "ConflictError" });
      await expect(
        service.updateCollection(ctx, parent.id, {
          parentId: child.id,
          expectedVersion: renamed.version,
        }),
      ).rejects.toMatchObject({ name: "ConflictError" });
    } finally {
      await client.close();
    }
  });

  it("创建来源可生成首次 run/task，但不会自动创建转写任务", async () => {
    const { db, client } = await createDb();
    const d = deps();
    const tasks = createPersistentTaskService(db, d);
    const service = createIntelligenceService(db, { ...d, tasks });
    try {
      const created = await service.createSource(ctx, {
        collectionId: null,
        type: "creator_profile",
        config: {
          type: "creator_profile",
          collectorAccountId: "account-1",
          canonicalUrl: "https://www.douyin.com/user/example",
          externalAccountId: "sec-example",
        },
        displayName: "示例博主",
        monitorEnabled: true,
        runInitial: true,
        idempotencyKey: "source-example",
      });
      expect(created.source.status).toBe("active");
      expect(created.run?.status).toBe("queued");
      expect(created.task?.kind).toBe("source_sync");

      const rows = await db.select().from(executionTasks);
      expect(rows.map((row) => row.kind)).toEqual(["source_sync"]);
    } finally {
      await client.close();
    }
  });

  it("[T-514] 重复添加同一来源时复用正在运行的首次同步，不排第二条重复任务", async () => {
    const { db, client } = await createDb();
    const d = deps();
    const tasks = createPersistentTaskService(db, d);
    const service = createIntelligenceService(db, { ...d, tasks });
    const input = {
      collectionId: null,
      type: "creator_profile" as const,
      config: {
        type: "creator_profile" as const,
        collectorAccountId: "account-1",
        canonicalUrl: "https://www.douyin.com/user/reused",
        externalAccountId: "sec-reused",
      },
      monitorEnabled: true,
      runInitial: true,
    };
    try {
      const first = await service.createSource(ctx, {
        ...input,
        idempotencyKey: "source-reused-1",
      });
      const second = await service.createSource(ctx, {
        ...input,
        idempotencyKey: "source-reused-2",
      });
      expect(second.source.id).toBe(first.source.id);
      expect(second.run?.id).toBe(first.run?.id);
      const runs = await service.listRuns(ctx, first.source.id);
      expect(runs.rows).toHaveLength(1);
    } finally {
      await client.close();
    }
  });

  it("[T-514] 每日监控写入真实下次时间，到期后会排队 schedule run", async () => {
    const { db, client } = await createDb();
    const d = deps();
    const tasks = createPersistentTaskService(db, d);
    const service = createIntelligenceService(db, { ...d, tasks });
    try {
      const created = await service.createSource(ctx, {
        collectionId: null,
        type: "darkhorse_query",
        config: {
          type: "darkhorse_query",
          collectorAccountId: "account-1",
          keyword: "AI 工具",
          board: "low_follower_breakout",
        },
        monitorEnabled: true,
        runInitial: false,
        idempotencyKey: "source-daily",
      });
      expect(created.source.nextRunAt).toBe("2026-07-24T12:00:00.000Z");

      d.clock.value = "2026-07-24T12:00:01.000Z";
      await expect(service.enqueueDueSourceRuns(ctx)).resolves.toBe(1);
      const runs = await service.listRuns(ctx, created.source.id);
      expect(runs.rows).toHaveLength(1);
      expect(runs.rows[0]).toMatchObject({
        trigger: "schedule",
        status: "queued",
      });

      const refreshed = await service.listSources(ctx, {
        limit: 10,
        offset: 0,
      });
      expect(refreshed.rows[0]?.nextRunAt).toBe(
        "2026-07-25T12:00:01.000Z",
      );
    } finally {
      await client.close();
    }
  });

  it("[T-598] 聚合调度只扫描 job 所属账号，不跨账号排队来源", async () => {
    const { db, client } = await createDb();
    const d = deps();
    const tasks = createPersistentTaskService(db, d);
    const service = createIntelligenceService(db, { ...d, tasks });
    try {
      const first = await service.createSource(ctx, {
        collectionId: null,
        type: "darkhorse_query",
        config: {
          type: "darkhorse_query",
          collectorAccountId: "account-1",
          keyword: "账号一",
          board: "low_follower_breakout",
        },
        monitorEnabled: true,
        runInitial: false,
        idempotencyKey: "source-account-1",
      });
      const second = await service.createSource(ctxAccount2, {
        collectionId: null,
        type: "darkhorse_query",
        config: {
          type: "darkhorse_query",
          collectorAccountId: "account-2",
          keyword: "账号二",
          board: "low_follower_breakout",
        },
        monitorEnabled: true,
        runInitial: false,
        idempotencyKey: "source-account-2",
      });
      d.clock.value = "2026-07-24T12:00:01.000Z";

      await expect(service.enqueueDueSourceRuns(ctx)).resolves.toBe(1);
      await expect(service.listRuns(ctx, first.source.id)).resolves.toMatchObject({
        total: 1,
      });
      await expect(
        service.listRuns(ctxAccount2, second.source.id),
      ).resolves.toMatchObject({ total: 0 });
    } finally {
      await client.close();
    }
  });

  it("adapter 批次幂等入库作品/指标/来源证据，评论缺失保持 null", async () => {
    const { db, client } = await createDb();
    const d = deps();
    const tasks = createPersistentTaskService(db, d);
    const service = createIntelligenceService(db, { ...d, tasks });
    try {
      const created = await service.createSource(ctx, {
        collectionId: null,
        type: "web",
        config: { type: "web", url: "https://example.com/feed" },
        displayName: "示例网页",
        monitorEnabled: false,
        runInitial: true,
        idempotencyKey: "source-web",
      });
      if (!created.run || !created.task) throw new Error("expected run");
      const claim = await tasks.claimNext({
        workerId: "worker-web",
        kinds: ["source_sync"],
      });
      if (!claim) throw new Error("expected claim");

      const envelope = {
        adapterStatus: "succeeded_with_items" as const,
        upstreamEvidence: {
          adapter: "web" as const,
          responseShape: "readability-v1",
          capturedAt: d.clock.value,
          finalUrl: "https://example.com/feed",
          listValid: true,
        },
        items: [
          {
            type: "article" as const,
            platform: "web",
            externalId: null,
            canonicalUrl: "https://example.com/posts/1",
            authorId: null,
            authorName: "示例作者",
            title: "第一篇文章",
            summary: "摘要",
            coverUrl: null,
            publishedAt: d.clock.value,
            durationMs: null,
            metrics: {
              likeCount: 12,
              commentCount: null,
              collectCount: null,
              shareCount: null,
              followerCount: null,
              metricSource: "web",
              qualityFlags: ["comment_count_missing"],
            },
            snapshot: {
              finalUrl: "https://example.com/posts/1",
              title: "第一篇文章",
              contentHash: "sha256:article-1",
              safeExtract: "公开摘要",
              storageRef: null,
              retentionUntil: null,
              privacyClass: "public" as const,
            },
          },
        ],
        checkpoint: { cursor: "done" },
        errorCode: null,
        safeDiagnostics: { fetched: 1 },
      };
      const first = await service.applyAdapterBatch(ctx, {
        runId: created.run.id,
        lease: claim.lease,
        envelope,
        terminal: true,
      });
      expect(first.run.status).toBe("succeeded_with_items");
      expect(first.counts).toEqual({
        scanned: 1,
        created: 1,
        updated: 0,
        skipped: 0,
      });

      const details = await service.getItem(ctx, first.itemIds[0]!);
      expect(details.metrics[0]?.commentCount).toBeNull();
      expect(details.observations).toHaveLength(1);
      expect(details.snapshots).toHaveLength(1);
      expect(details.transcript.status).toBe("not_requested");

      // 同一个 run/checkpoint 重放不会重复作品、指标、来源观察或快照。
      const replay = await service.applyAdapterBatch(ctx, {
        runId: created.run.id,
        lease: claim.lease,
        envelope,
        terminal: true,
      });
      expect(replay.itemIds).toEqual(first.itemIds);
      const afterReplay = await service.getItem(ctx, first.itemIds[0]!);
      expect(afterReplay.metrics).toHaveLength(1);
      expect(afterReplay.observations).toHaveLength(1);
      expect(afterReplay.snapshots).toHaveLength(1);
    } finally {
      await client.close();
    }
  });

  it("逐字稿只在用户显式发起后排队，并按 item 幂等跳过已排队项", async () => {
    const { db, client } = await createDb();
    const d = deps();
    const tasks = createPersistentTaskService(db, d);
    const service = createIntelligenceService(db, { ...d, tasks });
    try {
      const itemId = await service.seedItemForTest(ctx, {
        canonicalUrl: "https://www.douyin.com/video/123",
        externalId: "123",
        title: "视频 123",
      });
      const first = await service.enqueueTranscripts(ctx, {
        itemIds: [itemId],
        idempotencyKey: "manual-transcribe-1",
      });
      expect(first.tasks).toHaveLength(1);
      expect(first.tasks[0]?.kind).toBe("transcribe");
      expect(
        (await service.getItem(ctx, itemId)).transcript.status,
      ).toBe("queued");

      const second = await service.enqueueTranscripts(ctx, {
        itemIds: [itemId],
        idempotencyKey: "manual-transcribe-2",
      });
      expect(second.tasks).toHaveLength(0);
      expect(second.skipped).toEqual([
        { itemId, reason: "TRANSCRIPT_ALREADY_QUEUED" },
      ]);

      const [task] = await db
        .select()
        .from(executionTasks)
        .where(eq(executionTasks.kind, "transcribe"));
      expect(task?.payload).toMatchObject({ requestedBy: "user" });
    } finally {
      await client.close();
    }
  });

  it.each(["unknown_result", "failed", "cancelled"] as const)("[T-942] 已停止的 %s 不得留下假转写中并阻止补稿，原任务状态保留", async (status) => {
    const { db, client } = await createDb();
    const d = deps();
    const tasks = createPersistentTaskService(db, d);
    const service = createIntelligenceService(db, { ...d, tasks });
    try {
      const itemId = await service.seedItemForTest(ctx, { canonicalUrl: "https://www.douyin.com/video/stopped", externalId: "stopped", title: "转写恢复" });
      const { tasks: queued } = await service.enqueueTranscripts(ctx, { itemIds: [itemId], idempotencyKey: "stopped-asr" });
      const taskId = queued[0]!.id;
      await db.update(executionTasks).set({ status, lastErrorCode: "BOUND_ASR_RESULT_UNKNOWN" }).where(eq(executionTasks.id, taskId));
      await db.update(itemTranscripts).set({ status: "running" }).where(eq(itemTranscripts.itemId, itemId));
      expect((await service.getItem(ctx, itemId)).transcript).toMatchObject({ status: status === "unknown_result" ? "blocked" : "failed", text: null, executionTaskId: taskId });
      await expect(service.uploadManualTranscript(ctx, { itemId, inputMode: "paste", text: "从原音频本地识别得到的真实正文" })).resolves.toMatchObject({ status: "done", text: "从原音频本地识别得到的真实正文" });
      expect((await db.select().from(executionTasks).where(eq(executionTasks.id, taskId)))[0]!.status).toBe(status);
    } finally { await client.close(); }
  });

  it("[T-942] 校准停止态后原任务重新排队，仍禁止上传覆盖", async () => {
    const { db, client } = await createDb(); const d = deps();
    const tasks = createPersistentTaskService(db, d); const service = createIntelligenceService(db, { ...d, tasks });
    try {
      const itemId = await service.seedItemForTest(ctx, { canonicalUrl: "https://www.douyin.com/video/retry-race", externalId: "retry-race", title: "恢复竞争" });
      const result = await service.enqueueTranscripts(ctx, { itemIds: [itemId], idempotencyKey: "retry-race" }); const taskId = result.tasks[0]!.id;
      await db.update(executionTasks).set({ status: "failed" }).where(eq(executionTasks.id, taskId));
      expect((await service.getItem(ctx, itemId)).transcript.status).toBe("failed");
      await tasks.command(ctx, { taskIds: [taskId], command: "retry", idempotencyKey: "retry-before-upload" });
      await expect(service.uploadManualTranscript(ctx, { itemId, inputMode: "paste", text: "不能覆盖正在恢复的任务" })).rejects.toThrow("TRANSCRIPT_BUSY");
    } finally { await client.close(); }
  });

  it.each(["running", "done"] as const)("[T-942] 旧 worker 延迟 %s 回调不能覆盖已补入的正文", async (stage) => {
    const { db, client } = await createDb(); const d = deps();
    const tasks = createPersistentTaskService(db, d); const service = createIntelligenceService(db, { ...d, tasks });
    try {
      const itemId = await service.seedItemForTest(ctx, { canonicalUrl: "https://www.douyin.com/video/late-worker", externalId: "late-worker", title: "旧回调" });
      const result = await service.enqueueTranscripts(ctx, { itemIds: [itemId], idempotencyKey: "late-worker" }); const taskId = result.tasks[0]!.id;
      await db.update(executionTasks).set({ status: "unknown_result" }).where(eq(executionTasks.id, taskId));
      const original = service.getTranscriptTaskForExecution.bind(service);
      vi.spyOn(service, "getTranscriptTaskForExecution").mockImplementationOnce(async (...args) => {
        const target = await original(...args);
        await service.uploadManualTranscript(ctx, { itemId, inputMode: "paste", text: "已恢复的真实正文" });
        return target;
      });
      if (stage === "running") await service.markTranscriptRunning(ctx, taskId);
      else await service.finishTranscript(ctx, { taskId, status: "done", text: "迟到结果" });
      expect((await service.getItem(ctx, itemId)).transcript).toMatchObject({ status: "done", text: "已恢复的真实正文", executionTaskId: null });
    } finally { vi.restoreAllMocks(); await client.close(); }
  });

  it("[T-603] 人工逐字稿写入既有 item 真相且不创建转写任务", async () => {
    const { db, client } = await createDb();
    const d = deps();
    const tasks = createPersistentTaskService(db, d);
    const service = createIntelligenceService(db, { ...d, tasks });
    try {
      const itemId = await service.seedItemForTest(ctx, {
        canonicalUrl: "https://www.douyin.com/video/manual-upload",
        externalId: "manual-upload",
        title: "已有人工字幕的作品",
      });

      const transcript = await service.uploadManualTranscript(ctx, {
        itemId,
        format: "srt",
        fileName: "访谈.srt",
        text: "第一句\n第二句",
      });

      expect(transcript).toMatchObject({
        itemId,
        status: "done",
        text: "第一句\n第二句",
        source: "manual",
        provider: null,
        model: null,
        executionTaskId: null,
        errorCode: null,
      });
      expect((await service.getItem(ctx, itemId)).transcript).toEqual(
        transcript,
      );
      expect(
        await db
          .select()
          .from(executionTasks)
          .where(eq(executionTasks.kind, "transcribe")),
      ).toHaveLength(0);
    } finally {
      await client.close();
    }
  });

  it("[T-603] 人工逐字稿相同正文幂等，生成候选前可替换、生成后拒绝覆盖", async () => {
    const { db, client } = await createDb();
    const d = deps();
    const tasks = createPersistentTaskService(db, d);
    const service = createIntelligenceService(db, { ...d, tasks });
    try {
      const itemId = await service.seedItemForTest(ctx, {
        canonicalUrl: "https://www.douyin.com/video/manual-idempotent",
        externalId: "manual-idempotent",
        title: "幂等人工稿",
      });
      const input = {
        itemId,
        format: "txt" as const,
        fileName: "逐字稿.txt",
        text: "不会被重复写入的正文",
      };
      const first = await service.uploadManualTranscript(ctx, input);
      expect(await service.uploadManualTranscript(ctx, input)).toEqual(first);
      await expect(
        service.uploadManualTranscript(ctx, {
          ...input,
          text: "生成选题前允许纠错的正文",
        }),
      ).resolves.toMatchObject({
        status: "done",
        text: "生成选题前允许纠错的正文",
      });

      await db.insert(intelligenceTransforms).values({
        id: "transform-lock-manual",
        userId: ctx.userId,
        accountId: ctx.accountId!,
        itemId,
        sourceSnapshotId: "snapshot-lock-manual",
        kind: "topic",
        positioningVersionId: "positioning-lock-manual",
        aiTaskId: null,
        idempotencyKey: "transform-lock-manual",
        status: "candidate",
        outputSnapshot: {
          title: "已生成候选",
          transcriptHash: "sha256:locked",
        },
        targetTopicId: null,
        createdAt: d.clock.value,
        updatedAt: d.clock.value,
      });
      await expect(
        service.uploadManualTranscript(ctx, {
          ...input,
          text: "候选生成后不可再改",
        }),
      ).rejects.toThrow("TRANSCRIPT_LOCKED");

      const queuedItemId = await service.seedItemForTest(ctx, {
        canonicalUrl: "https://www.douyin.com/video/manual-busy",
        externalId: "manual-busy",
        title: "正在转写",
      });
      await service.enqueueTranscripts(ctx, {
        itemIds: [queuedItemId],
        idempotencyKey: "manual-busy",
      });
      await expect(
        service.uploadManualTranscript(ctx, {
          itemId: queuedItemId,
          format: "md",
          fileName: "逐字稿.md",
          text: "不能覆盖活动任务",
        }),
      ).rejects.toThrow("TRANSCRIPT_BUSY");
    } finally {
      await client.close();
    }
  });

  it("[T-622] 已完成逐字稿可重新转写，失败保留旧稿；成功候选后永久拒绝", async () => {
    const { db, client } = await createDb();
    const d = deps();
    const tasks = createPersistentTaskService(db, d);
    const service = createIntelligenceService(db, { ...d, tasks });
    try {
      const itemId = await service.seedItemForTest(ctx, {
        canonicalUrl: "https://www.douyin.com/video/retranscribe",
        externalId: "retranscribe",
        title: "需要纠错的作品",
      });
      await service.uploadManualTranscript(ctx, {
        itemId,
        format: "txt",
        fileName: "旧稿.txt",
        text: "应当保留的旧稿",
      });
      const queued = await service.enqueueTranscripts(ctx, {
        itemIds: [itemId],
        idempotencyKey: "retranscribe-before-topic",
      });
      expect(queued.tasks).toHaveLength(1);
      expect((await service.getItem(ctx, itemId)).transcript).toMatchObject({
        status: "queued",
        text: "应当保留的旧稿",
      });
      await service.finishTranscript(ctx, {
        taskId: queued.tasks[0]!.id,
        status: "failed",
        errorCode: "TRANSCRIBE_FAILED",
      });
      expect((await service.getItem(ctx, itemId)).transcript).toMatchObject({
        status: "done",
        text: "应当保留的旧稿",
        errorCode: "TRANSCRIBE_FAILED",
      });

      await db.insert(intelligenceTransforms).values({
        id: "transform-lock-retranscribe",
        userId: ctx.userId,
        accountId: ctx.accountId!,
        itemId,
        sourceSnapshotId: "snapshot-lock-retranscribe",
        kind: "topic",
        positioningVersionId: "positioning-lock-retranscribe",
        aiTaskId: null,
        idempotencyKey: "transform-lock-retranscribe",
        status: "cancelled",
        outputSnapshot: {
          title: "生成过但取消的候选",
          transcriptHash: "sha256:locked",
        },
        targetTopicId: null,
        createdAt: d.clock.value,
        updatedAt: d.clock.value,
      });
      const locked = await service.enqueueTranscripts(ctx, {
        itemIds: [itemId],
        idempotencyKey: "retranscribe-after-topic",
      });
      expect(locked.tasks).toHaveLength(0);
      expect(locked.skipped).toEqual([
        { itemId, reason: "TRANSCRIPT_LOCKED" },
      ]);
    } finally {
      await client.close();
    }
  });

  it("[T-1424] 来源计数按作品去重，来源/分类筛选和分页保留全来源计数且不串组", async () => {
    const { db, client } = await createDb();
    const d = deps();
    const tasks = createPersistentTaskService(db, d);
    const service = createIntelligenceService(db, { ...d, tasks });
    const groups = createAccountGroupService({ db, now: d.now, nextId: d.nextId });
    try {
      const groupA = await groups.create(ctx, { name: "来源甲组", idempotencyKey: "count-group-a" });
      const groupB = await groups.create(ctx, { name: "来源乙组", idempotencyKey: "count-group-b" });
      const a = { ...ctx, accountId: null, groupId: groupA.id };
      const b = { ...ctx, accountId: null, groupId: groupB.id };
      const collection = await service.createCollection(a, { name: "来源分类", parentId: null, idempotencyKey: "count-collection" });
      const createSource = (scope: RequestContext, key: string, collectionId: string | null = null) => service.createSource(scope, {
        collectionId, type: "rss", config: { type: "rss", url: `https://example.test/${key}.xml` },
        monitorEnabled: false, runInitial: true, idempotencyKey: key,
      });
      const first = await createSource(a, "count-source-a", collection.id);
      const second = await createSource(a, "count-source-b");
      const foreign = await createSource(b, "count-source-foreign");
      const seed = (scope: RequestContext, key: string) => service.seedItemForTest(scope, {
        canonicalUrl: `https://example.test/video/${key}`, externalId: key, title: key,
      });
      const older = await seed(a, "单来源作品");
      d.clock.value = "2026-07-24T12:00:00.000Z";
      const shared = await seed(a, "跨来源作品");
      const withoutObservation = await seed(a, "未关联来源作品");
      const otherGroupItem = await seed(b, "其他组作品");
      const observation = (id: string, scope: RequestContext, itemId: string, source: typeof first) => ({
        id, userId: scope.userId, accountId: scope.accountId ?? null, groupId: scope.groupId,
        itemId, sourceId: source.source.id, runId: source.run!.id, externalRef: itemId,
        firstSeenAt: d.now(), lastSeenAt: d.now(), discoveryContext: {},
      });
      await db.insert(itemSourceObservations).values([
        observation("count-z", a, shared, first),
        observation("count-a", a, shared, first),
        observation("count-b", a, shared, second),
        observation("count-older", a, older, first),
        observation("count-foreign", b, otherGroupItem, foreign),
        // 错组关联仍有真实 source/run 父实体，必须由现有工作区守卫排除。
        observation("count-cross-group", b, shared, foreign),
        { ...observation("count-cross-user", a, shared, first), userId: "foreign-user" },
      ]);

      const page = await service.listItems(a, { sourceId: first.source.id, sort: "newest", limit: 1, offset: 0 });
      expect(page.total).toBe(2);
      expect(page.rows).toHaveLength(1);
      expect(page.rows[0]).toMatchObject({ item: { id: shared }, sourceCount: 2 });
      const nextPage = await service.listItems(a, { sourceId: first.source.id, sort: "newest", limit: 1, offset: 1 });
      expect(nextPage.total).toBe(2);
      expect(nextPage.rows[0]).toMatchObject({ item: { id: older }, sourceCount: 1 });
      const byCollection = await service.listItems(a, { collectionId: collection.id, query: "跨来源" });
      expect(byCollection.total).toBe(1);
      expect(byCollection.rows[0]).toMatchObject({ item: { id: shared }, sourceCount: 2 });
      const all = await service.listItems(a);
      expect(all.total).toBe(3);
      expect(all.rows.find(row => row.item.id === withoutObservation)?.sourceCount).toBe(1);
      expect((await service.listItems(b)).rows).toMatchObject([{ item: { id: otherGroupItem }, sourceCount: 1 }]);
      await expect(service.listItems(b, { sourceId: first.source.id })).rejects.toThrow();
      expect((await service.listItems(ctxAccount2)).total).toBe(0);
      // 仅通过附加分类加入的停用来源仍有历史内容。仅保留溯源的隐藏来源不能继续参与筛选和计数。
      const extra = await service.createCollection(a, { name: "附加分类", parentId: null, idempotencyKey: "extra" });
      await db.insert(intelligenceSourceCollectionMemberships).values({
        id: "extra-link", userId: a.userId, groupId: a.groupId, sourceId: second.source.id,
        collectionId: extra.id, createdAt: d.now(),
      });
      await db.update(intelligenceSources).set({ monitorEnabled: false, status: "paused" })
        .where(eq(intelligenceSources.id, second.source.id));
      expect((await service.listItems(a, { collectionId: extra.id, sourceId: second.source.id })).rows)
        .toMatchObject([{ item: { id: shared }, sourceCount: 2 }]);
      expect((await service.listItems(a, { collectionId: extra.id, sourceId: first.source.id })).total).toBe(0);
      await db.update(intelligenceSources).set({
        status: "archived", adapterConfig: { __creatorosProvenanceOnly: 1, originalExternalKey: "historical" },
      }).where(eq(intelligenceSources.id, second.source.id));
      await expect(service.listItems(a, { sourceId: second.source.id })).rejects.toThrow();
      expect((await service.listItems(a, { collectionId: extra.id })).total).toBe(0);
      expect((await service.listItems(a)).rows.find((row) => row.item.id === shared)?.sourceCount).toBe(1);
    } finally {
      await client.close();
    }
  });

  it("[T-1504] 取候选后同步改名，筛选与当页正文来自同一只读快照", async () => {
    const { db, client } = await createDb();
    const d = deps();
    try {
      const statements: string[] = [];
      let itemReads = 0;
      let update: Promise<unknown> | undefined;
      // 在第二次读作品行前给同一个 PGlite 排入独立写入。不能在读事务里 await 该写入。
      const reader = drizzle(client, { schema: db._.fullSchema, logger: { logQuery(statement) {
        statements.push(statement);
        if (statement.startsWith("select") && statement.includes('from "intelligence_items"') && ++itemReads === 2) {
          update = db.update(intelligenceItems).set({ title: "同步更新" })
            .where(eq(intelligenceItems.id, "during-read")).execute();
        }
      } } });
      const service = createIntelligenceService(reader, { ...d, tasks: createPersistentTaskService(reader, d) });
      await db.insert(intelligenceItems).values({
        id: "during-read", userId: ctx.userId, accountId: ctx.accountId!, type: "video",
        canonicalUrl: "https://example.test/during-read", canonicalUrlHash: "during-read",
        title: "初始标题", platform: "douyin", capturedAt: d.now(), createdAt: d.now(), updatedAt: d.now(),
      });
      const page = await service.listItems(ctx, { query: "初始" });
      expect(update).toBeDefined();
      await update;
      expect(page.total).toBe(1);
      expect(page.rows.map(row => row.item.title)).toEqual(["初始标题"]);
      expect(statements.join("\n")).toMatch(/set transaction isolation level repeatable read read only/i);
      expect(await service.listItems(ctx, { query: "初始" })).toEqual({ rows: [], total: 0 });
    } finally {
      await client.close();
    }
  });

  it("[T-1504] 先过滤再排序分页，迟到发布、缺指标、同时间及旧快照的列表和详情一致", async () => {
    const { db, client } = await createDb();
    const d = deps();
    const queries: string[] = [];
    const reader = drizzle(client, { schema: db._.fullSchema, logger: { logQuery(sql) { queries.push(sql); } } });
    const service = createIntelligenceService(reader, { ...d, tasks: createPersistentTaskService(reader, d) });
    const stamp = d.now();
    const owner = { userId: ctx.userId, accountId: ctx.accountId! };
    const ids = Array.from({ length: 104 }, (_, i) => "radar-" + String(i).padStart(3, "0"));
    try {
      await db.insert(intelligenceItems).values(ids.map((id, index) => ({
        ...owner, id, externalId: id, type: "video", platform: "douyin",
        canonicalUrl: "https://example.test/" + id, canonicalUrlHash: id,
        title: index === 0 ? "测试 %_全称" : "同一标题", summary: index === 0 ? "正文" : null,
        authorName: index === 1 ? "HELLO" : null,
        capturedAt: stamp, createdAt: stamp, updatedAt: stamp,
        publishedAt: index < 2 ? null : stamp, availability: index === 103 ? "archived" : "available",
      })));
      await db.insert(itemTranscripts).values(ids.map((itemId, index) => ({
        ...owner, itemId, status: "done", text: index < 2 ? "真实正文" : "　 ", updatedAt: stamp,
      })));
      const metric = (id: string, itemId: string, likeCount: number, capturedAt = stamp) => ({
        ...owner, id, itemId, capturedAt, likeCount, collectCount: likeCount, metricSource: id === "tie-z" ? "secondary" : "test",
      });
      await db.insert(itemMetricSnapshots).values([
        metric("tie-a", ids[0]!, 1), metric("tie-z", ids[0]!, 7),
        metric("latest", ids[1]!, 4), metric("history", ids[1]!, 80, "2026-01-01T00:00:00.000Z"),
        metric("archived", ids[103]!, 998), metric("zero", ids[2]!, 0),
      ]);

      const none = await service.listItems(ctx, { query: "完全不存在", sort: "like_desc", topicState: "attention" });
      expect(none).toEqual({ rows: [], total: 0 });
      // 直接观察真实 PGlite 查询，不依赖机器速度。无命中时不再读取其他业务表。
      const statements = queries.join("\n");
      expect(statements).toContain("intelligence_items");
      expect(statements).not.toMatch(/intelligence_(item_(metric_snapshots|transcripts|source_observations)|transforms|sources)/);

      const published = await service.listItems(ctx, { sort: "published_desc", limit: 100 });
      const tail = await service.listItems(ctx, { sort: "published_desc", offset: 100, limit: 100 });
      expect(published.total).toBe(103);
      expect([...published.rows, ...tail.rows].map((row) => row.item.id)).toEqual(ids.slice(0, 103).reverse());
      expect((await service.listItems(ctx, { sort: "published_desc", offset: 103 }))).toEqual({ rows: [], total: 103 });
      for (const sort of ["like_desc", "collect_desc", "engagement_desc"] as const) {
        const ranked = await service.listItems(ctx, { sort, limit: 2 });
        expect(ranked.total).toBe(103);
        expect(ranked.rows.map((row) => row.item.id)).toEqual([ids[0], ids[1]]);
        expect(ranked.rows[0]?.latestMetric?.id).toBe("tie-z");
      }
      const next = await service.listItems(ctx, { sort: "like_desc", offset: 2, limit: 2 });
      expect(next.rows.map((row) => row.item.id)).toEqual([ids[2], ids[102]]);
      expect((await service.getItem(ctx, ids[0]!)).metrics[0]?.id).toBe("tie-z");
      const filtered = await service.listItems(ctx, { transcriptStatus: "done", transcriptState: "extracted", limit: 1 });
      expect(filtered.total).toBe(2);
      expect(filtered.rows[0]?.item.id).toBe(ids[1]);
      expect((await service.listItems(ctx, { query: "%_" })).rows.map((row) => row.item.id)).toEqual([ids[0]]);
      expect((await service.listItems(ctx, { query: " hello " })).rows.map((row) => row.item.id)).toEqual([ids[1]]);
      expect((await service.listItems(ctx, { query: "全称正文" })).total).toBe(0);
    } finally {
      await client.close();
    }
  });

  it("[T-1424] 来源计数读取 observation 字段保持线性预算", async () => {
    const { db, client } = await createDb();
    const d = deps();
    const tasks = createPersistentTaskService(db, d);
    const service = createIntelligenceService(db, { ...d, tasks });
    let transactionSpy: ReturnType<typeof vi.spyOn> | undefined;
    try {
      const source = await service.createSource(ctx, {
        collectionId: null, type: "rss", config: { type: "rss", url: "https://example.test/linear-count.xml" },
        monitorEnabled: false, runInitial: true, idempotencyKey: "linear-count-source",
      });
      const count = 64;
      const itemIds: string[] = [];
      for (let index = 0; index < count; index++) {
        itemIds.push(await service.seedItemForTest(ctx, {
          canonicalUrl: `https://example.test/linear-count/${index}`, externalId: `linear-${index}`, title: `线性计数 ${index}`,
        }));
      }
      await db.insert(itemSourceObservations).values(itemIds.map((itemId, index) => ({
        id: `linear-observation-${index}`, userId: ctx.userId, accountId: ctx.accountId!,
        itemId, sourceId: source.source.id, runId: source.run!.id, externalRef: itemId,
        firstSeenAt: d.now(), lastSeenAt: d.now(), discoveryContext: {},
      })));
      let sourceReads = 0;
      let observedRows = 0;
      const observeReads = (reader: typeof db) => {
        const select = reader.select.bind(reader);
        return vi.spyOn(reader, "select").mockImplementation((...args: Parameters<typeof reader.select>) => {
          const builder = select(...args);
          const from = builder.from.bind(builder);
          vi.spyOn(builder, "from").mockImplementation((table: any) => {
            const query = from(table);
            if (table === itemSourceObservations) {
              const then = query.then.bind(query);
              // 保留真实 SQL 及其工作区过滤，只在返回的 observation 上观测访问量。
              vi.spyOn(query, "then").mockImplementation(((resolve: any, reject: any) => then((rows: any[]) => {
                observedRows += rows.length;
                for (const row of rows) {
                  const sourceId = row.sourceId;
                  Object.defineProperty(row, "sourceId", { enumerable: true, get: () => { sourceReads++; return sourceId; } });
                }
                return resolve?.(rows);
              }, reject)) as typeof query.then);
            }
            return query;
          });
          return builder;
        });
      };
      // Drizzle 在事务里使用独立的查询对象。只观察本次事务执行的真实查询。
      const transaction = db.transaction.bind(db);
      transactionSpy = vi.spyOn(db, "transaction").mockImplementation((read, config) =>
        transaction(async tx => {
          const observer = observeReads(tx);
          try {
            return await read(tx);
          } finally {
            observer.mockRestore();
          }
        }, config));
      const result = await service.listItems(ctx);
      expect(result.total).toBe(count);
      expect(result.rows).toHaveLength(20);
      expect(result.rows.every(row => row.sourceCount === 1)).toBe(true);
      // 首屏只读本页；请求完整列表时继续独立验证全部 64 条的原预算。
      expect(observedRows).toBe(result.rows.length);
      expect(sourceReads).toBeGreaterThanOrEqual(result.rows.length);
      expect(sourceReads).toBeLessThanOrEqual(result.rows.length * 8);
      observedRows = sourceReads = 0;
      const full = await service.listItems(ctx, { limit: count });
      expect(full.rows).toHaveLength(count);
      expect(full.rows.every((row) => row.sourceCount === 1)).toBe(true);
      expect(observedRows).toBe(count);
      // 宽松的每行预算允许常数倍遍历，但会抓住逐行重扫全部 observation 的回归。
      expect(sourceReads).toBeGreaterThanOrEqual(count);
      expect(sourceReads).toBeLessThanOrEqual(count * 8);
    } finally {
      transactionSpy?.mockRestore();
      await client.close();
    }
  });

  it("[T-622] 列表由服务端组合筛选、投影进度并稳定按真实互动排序", async () => {
    const { db, client } = await createDb();
    const d = deps();
    const tasks = createPersistentTaskService(db, d);
    const service = createIntelligenceService(db, { ...d, tasks });
    try {
      const untranscribed = await service.seedItemForTest(ctx, {
        canonicalUrl: "https://www.douyin.com/video/untranscribed",
        externalId: "untranscribed",
        title: "待转写",
      });
      const pendingTopic = await service.seedItemForTest(ctx, {
        canonicalUrl: "https://www.douyin.com/video/pending-topic",
        externalId: "pending-topic",
        title: "待生成选题",
      });
      const candidate = await service.seedItemForTest(ctx, {
        canonicalUrl: "https://www.douyin.com/video/candidate",
        externalId: "candidate",
        title: "待确认选题",
      });
      await db
        .update(intelligenceItems)
        .set({ publishedAt: "2026-07-20T08:00:00.000Z" })
        .where(eq(intelligenceItems.id, pendingTopic));
      await db
        .update(intelligenceItems)
        .set({ publishedAt: "2026-07-22T08:00:00.000Z" })
        .where(eq(intelligenceItems.id, candidate));
      await service.uploadManualTranscript(ctx, {
        itemId: pendingTopic,
        format: "txt",
        fileName: "待生成.txt",
        text: "待生成选题逐字稿",
      });
      await service.uploadManualTranscript(ctx, {
        itemId: candidate,
        format: "txt",
        fileName: "候选.txt",
        text: "候选逐字稿",
      });
      await db.insert(intelligenceTransforms).values({
        id: "transform-candidate-list",
        userId: ctx.userId,
        accountId: ctx.accountId!,
        itemId: candidate,
        sourceSnapshotId: "snapshot-candidate-list",
        kind: "topic",
        positioningVersionId: "positioning-candidate-list",
        aiTaskId: null,
        idempotencyKey: "transform-candidate-list",
        status: "candidate",
        outputSnapshot: {
          title: "候选",
          transcriptHash: "sha256:candidate",
        },
        targetTopicId: null,
        createdAt: d.clock.value,
        updatedAt: d.clock.value,
      });
      await db.insert(itemMetricSnapshots).values([
        {
          id: "metric-untranscribed",
          userId: ctx.userId,
          accountId: ctx.accountId!,
          itemId: untranscribed,
          capturedAt: d.clock.value,
          likeCount: 100,
          commentCount: null,
          collectCount: null,
          shareCount: null,
          followerCount: null,
          metricSource: "test",
          qualityFlags: [],
        },
        {
          id: "metric-pending-topic",
          userId: ctx.userId,
          accountId: ctx.accountId!,
          itemId: pendingTopic,
          capturedAt: d.clock.value,
          likeCount: 300,
          commentCount: null,
          collectCount: 80,
          shareCount: null,
          followerCount: null,
          metricSource: "test",
          qualityFlags: [],
        },
        {
          id: "metric-candidate",
          userId: ctx.userId,
          accountId: ctx.accountId!,
          itemId: candidate,
          capturedAt: d.clock.value,
          likeCount: 200,
          commentCount: null,
          collectCount: 120,
          shareCount: null,
          followerCount: null,
          metricSource: "test",
          qualityFlags: [],
        },
      ]);

      const pending = await service.listItems(ctx, {
        transcriptState: "extracted",
        topicState: "not_generated",
        sort: "collect_desc",
        limit: 100,
      });
      expect(pending.rows).toHaveLength(1);
      expect(pending.rows[0]).toMatchObject({
        item: { id: pendingTopic },
        transcriptState: "extracted",
        topicState: "not_generated",
        progressState: "pending_topic",
      });

      const byLikes = await service.listItems(ctx, {
        sort: "like_desc",
        limit: 100,
      });
      expect(byLikes.rows.map((row) => row.item.id)).toEqual([
        pendingTopic,
        candidate,
        untranscribed,
      ]);
      expect(
        byLikes.rows.find((row) => row.item.id === candidate),
      ).toMatchObject({
        topicState: "awaiting_confirmation",
        progressState: "awaiting_confirmation",
      });

      const byPublishedAt = await service.listItems(ctx, {
        sort: "published_desc",
        limit: 100,
      });
      expect(byPublishedAt.rows.map((row) => row.item.id)).toEqual([
        candidate,
        pendingTopic,
        untranscribed,
      ]);
    } finally {
      await client.close();
    }
  });

  it("[T-603] backend 在写入前拒绝空白、乱码替代符与 UTF-8 超限正文", async () => {
    const { db, client } = await createDb();
    const d = deps();
    const tasks = createPersistentTaskService(db, d);
    const service = createIntelligenceService(db, { ...d, tasks });
    try {
      const itemId = await service.seedItemForTest(ctx, {
        canonicalUrl: "https://www.douyin.com/video/manual-invalid",
        externalId: "manual-invalid",
        title: "无效人工稿",
      });
      const base = {
        itemId,
        format: "txt" as const,
        fileName: "逐字稿.txt",
      };
      await expect(
        service.uploadManualTranscript(ctx, { ...base, text: " \n " }),
      ).rejects.toThrow("TRANSCRIPT_FILE_EMPTY");
      await expect(
        service.uploadManualTranscript(ctx, {
          ...base,
          text: "损坏字符\ufffd",
        }),
      ).rejects.toThrow("TRANSCRIPT_FILE_INVALID_ENCODING");
      await expect(
        service.uploadManualTranscript(ctx, {
          ...base,
          text: "字".repeat(700_000),
        }),
      ).rejects.toThrow("TRANSCRIPT_FILE_TOO_LARGE");
      expect(
        (await service.getItem(ctx, itemId)).transcript.status,
      ).toBe("not_requested");
    } finally {
      await client.close();
    }
  });

  it("[T-665] 永久删除信源时级联清理独占内容，并保护共享内容、已转选题和正式项目证据", async () => {
    const { db, client } = await createDb();
    const d = deps();
    const tasks = createPersistentTaskService(db, d);
    const service = createIntelligenceService(db, { ...d, tasks });
    const stamp = d.clock.value;
    const sourceBase = {
      userId: ctx.userId,
      accountId: ctx.accountId!,
      collectionId: null,
      type: "web",
      platform: "web",
      canonicalUrl: null,
      canonicalUrlHash: null,
      browserSessionRef: null,
      adapterConfig: { type: "web" },
      monitorEnabled: false,
      syncPolicy: { mode: "manual" },
      extractionInstruction: null,
      status: "active",
      version: 1,
      lastRunAt: stamp,
      nextRunAt: null,
      createdAt: stamp,
      updatedAt: stamp,
    };
    const itemBase = {
      userId: ctx.userId,
      accountId: ctx.accountId!,
      type: "video",
      platform: "douyin",
      externalId: null,
      authorId: null,
      authorName: "作者",
      summary: null,
      coverUrl: null,
      coverAssetId: null,
      publishedAt: stamp,
      durationMs: null,
      capturedAt: stamp,
      availability: "available",
      createdAt: stamp,
      updatedAt: stamp,
    };
    try {
      await db.insert(intelligenceSources).values([
        {
          ...sourceBase,
          id: "source-delete",
          displayName: "待删除来源",
          externalKey: "delete",
        },
        {
          ...sourceBase,
          id: "source-keep",
          displayName: "保留来源",
          externalKey: "keep",
        },
      ]);
      await db.insert(intelligenceSourceCollectionMemberships).values({
        id: "membership-delete",
        userId: ctx.userId,
        accountId: ctx.accountId!,
        sourceId: "source-delete",
        collectionId: "collection-1",
        createdAt: stamp,
      });
      await db.insert(executionTasks).values([
        {
          id: "task-delete-run",
          userId: ctx.userId,
          accountId: ctx.accountId!,
          kind: "source_sync",
          ownerType: "source",
          ownerId: "source-delete",
          status: "succeeded",
          priority: 0,
          idempotencyKey: "delete-run",
          payload: {},
          checkpoint: null,
          leaseOwner: null,
          leaseExpiresAt: null,
          heartbeatAt: null,
          attempt: 1,
          maxAttempts: 3,
          costEstimate: null,
          lastErrorCode: null,
          lastErrorMessage: null,
          createdAt: stamp,
          updatedAt: stamp,
        },
        {
          id: "task-keep-run",
          userId: ctx.userId,
          accountId: ctx.accountId!,
          kind: "source_sync",
          ownerType: "source",
          ownerId: "source-keep",
          status: "succeeded",
          priority: 0,
          idempotencyKey: "keep-run",
          payload: {},
          checkpoint: null,
          leaseOwner: null,
          leaseExpiresAt: null,
          heartbeatAt: null,
          attempt: 1,
          maxAttempts: 3,
          costEstimate: null,
          lastErrorCode: null,
          lastErrorMessage: null,
          createdAt: stamp,
          updatedAt: stamp,
        },
      ]);
      await db.insert(intelligenceSyncRuns).values([
        {
          id: "run-delete",
          userId: ctx.userId,
          accountId: ctx.accountId!,
          sourceId: "source-delete",
          executionTaskId: "task-delete-run",
          trigger: "manual",
          status: "succeeded",
          checkpoint: null,
          adapterEvidence: null,
          startedAt: stamp,
          finishedAt: stamp,
          scannedCount: 3,
          newCount: 3,
          updatedCount: 0,
          skippedCount: 0,
          failedCount: 0,
          errorCode: null,
          errorSummary: null,
          nextAction: "none",
          createdAt: stamp,
          updatedAt: stamp,
        },
        {
          id: "run-keep",
          userId: ctx.userId,
          accountId: ctx.accountId!,
          sourceId: "source-keep",
          executionTaskId: "task-keep-run",
          trigger: "manual",
          status: "succeeded",
          checkpoint: null,
          adapterEvidence: null,
          startedAt: stamp,
          finishedAt: stamp,
          scannedCount: 1,
          newCount: 1,
          updatedCount: 0,
          skippedCount: 0,
          failedCount: 0,
          errorCode: null,
          errorSummary: null,
          nextAction: "none",
          createdAt: stamp,
          updatedAt: stamp,
        },
      ]);
      await db.insert(intelligenceSyncRunEvents).values({
        id: "event-delete",
        userId: ctx.userId,
        accountId: ctx.accountId!,
        runId: "run-delete",
        step: "done",
        status: "succeeded",
        occurredAt: stamp,
        itemRef: null,
        message: "完成",
        safeDetails: {},
      });
      await db.insert(intelligenceItems).values([
        {
          ...itemBase,
          id: "item-exclusive",
          canonicalUrl: "https://example.com/exclusive",
          canonicalUrlHash: "exclusive",
          title: "独占内容",
        },
        {
          ...itemBase,
          id: "item-shared",
          canonicalUrl: "https://example.com/shared",
          canonicalUrlHash: "shared",
          title: "共享内容",
        },
        {
          ...itemBase,
          id: "item-project",
          canonicalUrl: "https://example.com/project",
          canonicalUrlHash: "project",
          title: "项目内容",
        },
        {
          ...itemBase,
          id: "item-topic",
          canonicalUrl: "https://example.com/topic",
          canonicalUrlHash: "topic",
          title: "已转选题内容",
        },
      ]);
      await db.insert(itemSourceObservations).values([
        ...["item-exclusive", "item-shared", "item-project", "item-topic"].map(
          (itemId) => ({
            id: `observation-delete-${itemId}`,
            userId: ctx.userId,
            accountId: ctx.accountId!,
            itemId,
            sourceId: "source-delete",
            runId: "run-delete",
            externalRef: itemId,
            firstSeenAt: stamp,
            lastSeenAt: stamp,
            discoveryContext: {},
          }),
        ),
        {
          id: "observation-keep-shared",
          userId: ctx.userId,
          accountId: ctx.accountId!,
          itemId: "item-shared",
          sourceId: "source-keep",
          runId: "run-keep",
          externalRef: "shared",
          firstSeenAt: stamp,
          lastSeenAt: stamp,
          discoveryContext: {},
        },
      ]);
      await db.insert(sourceSnapshots).values(
        ["item-exclusive", "item-shared", "item-project", "item-topic"].map((itemId) => ({
          id: `snapshot-${itemId}`,
          userId: ctx.userId,
          accountId: ctx.accountId!,
          sourceId: "source-delete",
          runId: "run-delete",
          itemId,
          capturedAt: stamp,
          finalUrl: `https://example.com/${itemId}`,
          title: itemId,
          contentHash: itemId,
          safeExtract: itemId,
          storageRef: null,
          retentionUntil: null,
          privacyClass: "public",
        })),
      );
      await db.insert(itemTranscripts).values(
        ["item-exclusive", "item-shared", "item-project", "item-topic"].map((itemId) => ({
          itemId,
          userId: ctx.userId,
          accountId: ctx.accountId!,
          status: "done",
          text: `${itemId} transcript`,
          source: "asr",
          provider: "local",
          model: "whisper",
          language: "zh",
          executionTaskId: null,
          queuedAt: stamp,
          completedAt: stamp,
          errorCode: null,
          updatedAt: stamp,
        })),
      );
      await db.insert(itemMetricSnapshots).values(
        ["item-exclusive", "item-shared", "item-project", "item-topic"].map((itemId) => ({
          id: `metric-${itemId}`,
          userId: ctx.userId,
          accountId: ctx.accountId!,
          itemId,
          capturedAt: stamp,
          likeCount: 1,
          commentCount: 1,
          collectCount: 1,
          shareCount: 1,
          followerCount: null,
          metricSource: "test",
          qualityFlags: [],
        })),
      );
      await db.insert(intelligenceTransforms).values(
        ["item-exclusive", "item-shared", "item-project", "item-topic"].map((itemId) => ({
          id: `transform-${itemId}`,
          userId: ctx.userId,
          accountId: ctx.accountId!,
          itemId,
          sourceSnapshotId: `snapshot-${itemId}`,
          kind: "topic",
          positioningVersionId: "positioning-v1",
          aiTaskId: null,
          idempotencyKey: `transform-${itemId}`,
          status: itemId === "item-topic" ? "confirmed" : "candidate",
          outputSnapshot: { title: itemId },
          targetTopicId: itemId === "item-topic" ? "topic-confirmed" : null,
          createdAt: stamp,
          updatedAt: stamp,
        })),
      );
      await db.insert(projectIntelligenceReferences).values({
        id: "reference-project",
        userId: ctx.userId,
        accountId: ctx.accountId!,
        projectId: "project-1",
        topicId: "topic-1",
        itemId: "item-project",
        sourceSnapshotId: "snapshot-item-project",
        transformId: "transform-item-project",
        transcriptHash: "hash",
        createdAt: stamp,
      });

      await expect(
        service.deleteSource(ctx, "source-delete", {
          mode: "permanent",
          confirmToken: "wrong-token",
        }),
      ).rejects.toThrow("永久删除确认令牌无效");

      const result = await service.deleteSource(ctx, "source-delete", {
        mode: "permanent",
        confirmToken: "source-delete",
      });
      expect(result).toEqual({
        affectedItems: 1,
        preservedSnapshots: 2,
        status: "deleted",
      });
      // T1217：永久删除仍业务不可见；只留下已保护 snapshot 所需的不可执行父证据壳。
      const storedSources=await db.select().from(intelligenceSources);
      expect(storedSources.map(row=>row.id).sort()).toEqual(["source-delete","source-keep"]);
      expect(storedSources.find(row=>row.id==="source-delete")).toMatchObject({status:"archived",monitorEnabled:false,nextRunAt:null,collectionId:null,browserSessionRef:null,extractionInstruction:null,externalKey:"__creatoros_deleted_source__:source-delete",adapterConfig:{__creatorosProvenanceOnly:1,originalExternalKey:"delete"}});
      expect((await service.listSources(ctx,{})).rows.map(row=>row.id)).toEqual(["source-keep"]);
      expect((await db.select().from(intelligenceSyncRuns)).map(row=>row.id)).toEqual(["run-delete","run-keep"]);
      expect(
        (await db.select().from(intelligenceItems)).map((row) => row.id),
      ).toEqual(["item-shared", "item-project", "item-topic"]);
      expect(
        (await db.select().from(sourceSnapshots)).map((row) => row.id),
      ).toEqual(["snapshot-item-project", "snapshot-item-topic"]);
      expect(
        (await db.select().from(intelligenceTransforms)).map((row) => row.id),
      ).toEqual(["transform-item-project", "transform-item-topic"]);
      expect(
        (await db.select().from(itemSourceObservations)).map(
          (row) => `${row.sourceId}:${row.itemId}`,
        ),
      ).toEqual(["source-keep:item-shared"]);
      expect((await service.listItems(ctx)).rows.map((row) => row.item.id)).toEqual([
        "item-shared",
      ]);
      expect(await db.select().from(projectIntelligenceReferences)).toHaveLength(1);
    } finally {
      await client.close();
    }
  });

  it("安全诊断拒绝 Cookie、Authorization 与签名字段", async () => {
    const { db, client } = await createDb();
    const d = deps();
    const tasks = createPersistentTaskService(db, d);
    const service = createIntelligenceService(db, { ...d, tasks });
    try {
      const created = await service.createSource(ctx, {
        collectionId: null,
        type: "rss",
        config: { type: "rss", url: "https://example.com/feed.xml" },
        monitorEnabled: false,
        runInitial: true,
        idempotencyKey: "source-rss",
      });
      const claim = await tasks.claimNext({
        workerId: "worker-rss",
        kinds: ["source_sync"],
      });
      if (!created.run || !claim) throw new Error("expected run and claim");
      await expect(
        service.applyAdapterBatch(ctx, {
          runId: created.run.id,
          lease: claim.lease,
          envelope: {
            adapterStatus: "failed",
            upstreamEvidence: {
              adapter: "rss",
              responseShape: "rss-v2",
              capturedAt: d.clock.value,
              listValid: false,
            },
            items: [],
            checkpoint: null,
            errorCode: "INVALID_FEED",
            safeDiagnostics: { cookie: "secret" },
          },
          terminal: true,
        }),
      ).rejects.toMatchObject({ name: "IntelligenceValidationError" });
    } finally {
      await client.close();
    }
  });
});
