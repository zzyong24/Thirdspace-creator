// @vitest-environment node
import { expect, it, vi } from "vitest";
import { createDb } from "@creatoros/backend";
import { createGroupWorkspaceApplication } from "@creatoros/backend/application/queries/group-workspace";
import { createAnalyticsRepository, createAnalyticsService } from "@creatoros/backend/modules/analytics";
import { createContentCalendarService } from "@creatoros/backend/modules/content-calendar";
import {
  createAccountGroupService,
  createMembershipLockService,
  createPlatformAccountService,
} from "@creatoros/backend/modules/platform-account";
import { createProjectRepository, createProjectsService } from "@creatoros/backend/modules/projects";
import { createPublishingService } from "@creatoros/backend/modules/publishing";
import { buildPublishingScheduleProjection } from "./publishing-schedule-projection";
import { queryPublishingSchedule } from "./publishing-schedule-query";

const ports = vi.hoisted(() => ({ workspace: vi.fn(), projection: vi.fn() }));
vi.mock("@/lib/contract-client.server", () => ({
  createServerClient: () => ({ getGroupWorkspace: ports.workspace }),
}));
vi.mock("@/server/persistence-client", () => ({ getPublishingScheduleProjection: ports.projection }));

it("同组两号分别采集，按真实发布归属读取相邻日差分，缺失和首样本不计 0", async () => {
  const { db, client } = await createDb();
  try {
    let seq = 0;
    const now = () => "2026-12-26T04:00:00.000Z";
    const deps = { db, now, nextId: (key: string) => key + "-" + ++seq };
    const owner = { userId: "scope-user", requestId: "scope-request", source: "user" as const };
    const groups = createAccountGroupService(deps);
    const group = await groups.create(owner, { name: "日增量测试", idempotencyKey: "scope-group" });
    const ctx = { ...owner, groupId: group.id };
    const accounts = createPlatformAccountService(deps);
    const projects = createProjectsService(createProjectRepository(db), deps);
    const publishing = createPublishingService({
      ...deps,
      membership: createMembershipLockService(db),
      assertTargetAccount: (context, target) =>
        accounts.assertOwnedAccount(context, target.accountId, target.platform),
      resolveOutputOwner: (context, id) => projects.getOutputOwnerSummary(context, id),
      listOutputIdsByProject: projects.listOutputIdsByProject,
    });
    const analytics = createAnalyticsService({
      repo: createAnalyticsRepository(db, deps),
      publishing: {
        resolvePublication: (context, id) => publishing.getPublication(context, id),
        listPublicationIdsByProject: publishing.listPublicationIdsByProject,
      },
    });
    const calendar = createContentCalendarService({
      ...deps,
      clock: { now },
      projects,
      schedulePublishing: publishing,
      platformAccounts: accounts,
      publishing: { isOutputPublished: async () => false },
      identity: { getEffectiveTimezone: async () => "Asia/Shanghai" },
      candidates: { exists: async () => false },
      notifications: { notify: async () => {} },
    });
    const groupRead = createGroupWorkspaceApplication({
      groups,
      analytics,
      publishing,
      projects,
      now,
      dashboard: {
        getDashboard: async () => {
          throw new Error("不应读取首页待办");
        },
      },
      nativeReports: {
        listNativeReports: async () => {
          throw new Error("不应读取账号日报");
        },
      },
    });
    async function createSeries(key: string, samples: (number | null)[]) {
      const platform = "douyin";
      const account = await accounts.createAccount(ctx, {
        platform,
        accountHandle: key,
        externalAccountId: key,
      });
      const ingest = { ...ctx, accountId: account.id, source: "ingestion" as const };
      const video = { externalId: "video-" + key, title: key, platform, publishedAt: "2026-12-04T04:00:00Z" };
      const output = await projects.ensureImportedProject(ingest, video);
      const publication = await publishing.createImportedPublication(ingest, output.outputId, {
        ...video,
        accountId: account.id,
        accountReference: account.accountHandle,
      });
      for (const [i, views] of samples.entries()) {
        if (views === null) continue;
        const day = String(i + 4).padStart(2, "0");
        await analytics.appendSnapshot(ingest, {
          publicationId: publication.id,
          accountId: account.id,
          source: "test",
          capturedAt: `2026-12-${day}T05:00:00.000Z`,
          rawMetrics: { views },
        });
      }
      return { accountId: account.id, publicationId: publication.id };
    }
    const a = await createSeries("账号甲", [0, 8, 9]);
    const b = await createSeries("账号乙", [100, 102, null, 121, 121]);
    ports.workspace.mockImplementation(({ query }) => groupRead.getWorkspace(ctx, group.id, query));
    const trend = vi.spyOn(analytics, "getDailyPlayTrend");
    ports.projection.mockImplementation((context, month, options) =>
      buildPublishingScheduleProjection({ calendar, projects, publishing, analytics }, context, month ?? "2026-12", options),
    );
    const read = async (accountId: string, endDate = "2026-12-08") =>
      (await queryPublishingSchedule(ctx, { platform: "douyin", accountId, startDate: "2026-12-01", endDate }))
        .projection;
    const result = await read(a.accountId);
    expect(trend).toHaveBeenCalledTimes(1);
    expect(trend).toHaveBeenCalledWith(ctx, expect.objectContaining({ publicationIds: [a.publicationId] }));
    expect(result.performance.trend).toEqual([
      { label: "2026-12-05", value: 8 },
      { label: "2026-12-06", value: 1 },
    ]);
    expect(result.performance.metrics.find((metric) => metric.id === "pubc-total-plays")?.value).toBe("9");
    expect(result.performance.publications.map((row) => row.id)).toEqual([a.publicationId]);
    if (result.calendar.state !== "ready") throw result.calendar.error;
    expect(result.calendar.viewModel.publications.map((row) => row.id)).toEqual([a.publicationId]);
    expect(result).not.toHaveProperty("readGroupTrend");
    expect((await read(a.accountId, "2026-12-05")).performance.trend).toEqual([
      { label: "2026-12-05", value: 8 },
    ]);
    expect((await read(b.accountId)).performance.trend.map((point) => point.value)).toEqual([2, null, null, 0]);
    trend.mockClear();
    expect((await read("foreign-account")).performance.publications).toEqual([]);
    expect(trend).not.toHaveBeenCalled();
  } finally {
    await client.close();
  }
}, 120_000);
