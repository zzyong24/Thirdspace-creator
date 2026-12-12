import { describe, expect, it, vi } from "vitest";
import type { RequestContext } from "@creatoros/contract";
import {
  buildPublishingScheduleProjection,
  type PublishingScheduleProjectionDeps,
} from "./publishing-schedule-projection";

const ctx: RequestContext = {
  userId: "user-a",
  accountId: "acct-1",
  requestId: "req-1",
  source: "user",
};

function stubs(options?: { analyticsFails?: boolean }) {
  const getCalendarRequestContext = vi.fn(async () => ({
    referenceInstant: "2026-07-29T01:00:00.000Z",
    effectiveTimezone: "Asia/Shanghai",
    today: "2026-07-29",
  }));
  const listCalendar = vi.fn(async () => ({
    rows: [
      {
        id: "cal-1",
        userId: "user-a",
        accountId: "acct-1",
        projectId: "project-1",
        plannedDate: "2026-07-31",
        plannedAt: "2026-07-31T12:00:00.000Z",
        contentOutputId: null,
        candidateId: null,
        status: "planned",
        note: "",
        publishedAt: null,
        createdAt: "2026-07-29T01:00:00.000Z",
        updatedAt: "2026-07-29T01:00:00.000Z",
      },
    ],
    total: 1,
  }));
  const listProjectsForComposition = vi.fn(async () => [
    {
      id: "project-1",
      title: "七月收官",
      status: "active",
      source: "manual",
      currentStage: "publishing",
      updatedAt: "2026-07-29T01:00:00.000Z",
    },
  ]);
  const listOutputRefsByProjects = vi.fn(async () => [
    {
      projectId: "project-1",
      outputId: "output-1",
      title: "七月收官成片",
      contentType: "video",
      status: "published",
    },
  ]);
  const listPublicationsByOutputIds = vi.fn(async () => [
    {
      id: "publication-1",
      contentOutputId: "output-1",
      platform: "douyin",
      status: "removed",
      currentRevisionId: "revision-1",
      scheduledAt: null,
      publishedAt: "2026-07-28T16:30:00.000Z",
      removedAt: "2026-07-29T00:00:00.000Z",
      hiddenAt: null,
      createdAt: "2026-07-28T16:00:00.000Z",
    },
  ]);
  const listCurrentRevisionSummariesByPublicationIds = vi.fn(async () => [
    {
      publicationId: "publication-1",
      revisionId: "revision-1",
      title: "真实标题",
      coverAssetId: "asset-cover",
    },
  ]);
  const listLatestSnapshotsByPublicationIds = vi.fn(async () => {
    if (options?.analyticsFails) throw new Error("analytics down");
    return [
      {
        id: "snapshot-1",
        publicationId: "publication-1",
        capturedAt: "2026-07-29T02:00:00.000Z",
        rawMetrics: { views: 1200, likes: 60, comments: 12 },
      },
    ];
  });
  const getDailyPlayTrend = vi.fn(async () => [
    { day: "2026-07-28", plays: 180 },
    { day: "2026-07-29", plays: 240 },
  ]);

  return {
    deps: {
      calendar: { getCalendarRequestContext, listCalendar },
      projects: {
        listProjectsForComposition,
        listOutputRefsByProjects,
      },
      publishing: {
        listPublicationsByOutputIds,
        listCurrentRevisionSummariesByPublicationIds,
      },
      analytics: { listLatestSnapshotsByPublicationIds, getDailyPlayTrend },
    } as unknown as PublishingScheduleProjectionDeps,
    calls: {
      getCalendarRequestContext,
      listCalendar,
      listProjectsForComposition,
      listOutputRefsByProjects,
      listPublicationsByOutputIds,
      listCurrentRevisionSummariesByPublicationIds,
      listLatestSnapshotsByPublicationIds,
      getDailyPlayTrend,
    },
  };
}

describe("[T-599] publishing schedule batch projection", () => {
  it("六个批量数据端口各调用一次，并按 identity timezone 归入月历日", async () => {
    const { deps, calls } = stubs();
    const result = await buildPublishingScheduleProjection(
      deps,
      ctx,
      "2026-07",
    );

    expect(result.calendar.state).toBe("ready");
    if (result.calendar.state === "ready") {
      expect(result.calendar.viewModel.publications[0]).toMatchObject({
        id: "publication-1",
        dateKey: "2026-07-29",
        title: "真实标题",
        coverAssetId: "asset-cover",
      });
    }
    expect(result.performance.error).toBeNull();
    expect(result.performance.metrics[0]?.value).toBe("1,200");
    expect(result.performance.trend).toEqual([
      { label: "2026-07-28", value: 180 },
      { label: "2026-07-29", value: 240 },
    ]);
    for (const call of [
      calls.listCalendar,
      calls.listProjectsForComposition,
      calls.listOutputRefsByProjects,
      calls.listPublicationsByOutputIds,
      calls.listCurrentRevisionSummariesByPublicationIds,
      calls.listLatestSnapshotsByPublicationIds,
      calls.getDailyPlayTrend,
    ]) {
      expect(call).toHaveBeenCalledTimes(1);
    }
    expect(calls.getCalendarRequestContext).toHaveBeenCalledTimes(1);
    expect(calls.getDailyPlayTrend).toHaveBeenCalledWith(ctx, {
      publicationIds: ["publication-1"],
      days: 7,
    });
  });

  it("analytics 失败只让右侧表现报错，月历仍保留排期和发布事实", async () => {
    const { deps } = stubs({ analyticsFails: true });
    const result = await buildPublishingScheduleProjection(
      deps,
      ctx,
      "2026-07",
    );

    expect(result.calendar.state).toBe("ready");
    expect(result.performance.scenario).toBe("error");
    expect(result.performance.error?.message).toContain("analytics down");
  });
});

it('T987 返回和切月复用表现，日历仍读最新；版本/账号/日期变化重查',async()=>{
 const {deps,calls}=stubs();let revision='t987-r1';deps.readRevision=async()=>revision;
 const scope={...ctx,userId:'t987-cache'};
 const first=await buildPublishingScheduleProjection(deps,scope,'2026-07');
 const second=await buildPublishingScheduleProjection(deps,scope,'2026-08');
 expect(second.performance).toEqual(first.performance);
 expect(calls.listProjectsForComposition).toHaveBeenCalledTimes(1);
 expect(calls.getCalendarRequestContext).toHaveBeenCalledTimes(2);
 expect(calls.listCalendar).toHaveBeenCalledTimes(2);
 revision='t987-r2';await buildPublishingScheduleProjection(deps,scope,'2026-08');
 expect(calls.listProjectsForComposition).toHaveBeenCalledTimes(2);
 await buildPublishingScheduleProjection(deps,{...scope,accountId:'other'},'2026-08');
 expect(calls.listProjectsForComposition).toHaveBeenCalledTimes(3);
 calls.getCalendarRequestContext.mockResolvedValueOnce({referenceInstant:'2026-07-30T01:00:00.000Z',effectiveTimezone:'Asia/Shanghai',today:'2026-07-30'});
 await buildPublishingScheduleProjection(deps,scope,'2026-08');
 expect(calls.listProjectsForComposition).toHaveBeenCalledTimes(4);
});
it('T987 汇总失败不缓存，下一次仍能恢复',async()=>{
 const {deps,calls}=stubs();deps.readRevision=async()=>'failure-test';
 calls.getDailyPlayTrend.mockRejectedValueOnce(new Error('temporary'));
 const scope={...ctx,userId:'t987-failure'};
 expect((await buildPublishingScheduleProjection(deps,scope)).performance.scenario).toBe('error');
 expect((await buildPublishingScheduleProjection(deps,scope)).performance.scenario).toBe('default');
 expect(calls.getDailyPlayTrend).toHaveBeenCalledTimes(2);
});

describe("月历按整月读取，辅助数据与发布记录分开降级", () => {
  it.each([499, 500, 501])("闰年二月有 %i 条单账号排期", async total => {
    const { deps, calls } = stubs();
    const [entry] = (await calls.listCalendar()).rows;
    const rows = Array.from({ length: total }, (_, index) => ({
      ...entry!, id: String(index), plannedDate: "2028-02-29",
    }));
    const read = vi.fn(async (_ctx, _accountId, _window, { limit, offset }) =>
      ({ rows: rows.slice(offset, offset + limit), total }));
    deps.calendar.listCalendar = read as never;
    const { calendar } = await buildPublishingScheduleProjection(deps, ctx, "2028-02");
    expect(read).toHaveBeenCalledWith(ctx, ctx.accountId, {
      from: "2028-02-01T00:00:00.000Z", to: "2028-02-29T23:59:59.999Z",
    }, { limit: 500, offset: 0 });
    expect(read).toHaveBeenCalledTimes(total <= 500 ? 1 : 2);
    if (calendar.state !== "ready") throw calendar.error;
    expect(calendar.viewModel.entries.map(row => row.id)).toEqual(rows.map(row => row.id));
  });

  it.each(["失败", "空页", "重复"] as const)("后续页%s时保留已有排期并标记不完整", async failure => {
    const { deps, calls } = stubs();
    const { rows } = await calls.listCalendar();
    calls.listCalendar.mockResolvedValueOnce({ rows, total: 2 });
    if (failure === "失败") calls.listCalendar.mockRejectedValueOnce(new Error("读取失败"));
    else calls.listCalendar.mockResolvedValueOnce({ rows: failure === "重复" ? rows : [], total: 2 });
    const { calendar } = await buildPublishingScheduleProjection(deps, ctx, "2026-07");
    if (calendar.state !== "ready") throw calendar.error;
    expect(calendar.viewModel.entries).toEqual(rows);
    expect(calendar.viewModel.entriesIncomplete).toBe(true);
    expect(calendar.viewModel.publications).toHaveLength(1);
  });

  it("单账号只把播放留给视频趋势、平台比较和视频总数，其他口径保留实测零", async () => {
    const { deps, calls } = stubs();
    const [base] = await calls.listPublicationsByOutputIds();
    const platforms = ["douyin", "xiaohongshu", "wechatOfficial", "wechatOfficialAccount", "x"];
    calls.listPublicationsByOutputIds.mockResolvedValue(platforms.map(platform =>
      ({ ...base!, id: platform, platform, status: "published", removedAt: null }) as never));
    const values = [{ views: 0, plays: 456 }, { views: 11 }, { reads: 0, views: 456 }, { read_count: 12 }, { likes: 0 }];
    calls.listLatestSnapshotsByPublicationIds.mockResolvedValue(platforms.map((platform, index) => ({
      id: platform, publicationId: platform, capturedAt: "2026-07-29T02:00:00Z", rawMetrics: values[index],
    })) as never);
    const { calendar, performance } = await buildPublishingScheduleProjection(deps, ctx, "2026-07");
    if (calendar.state !== "ready") throw calendar.error;
    expect(calendar.viewModel.publications.map(row => row.views)).toEqual([
      "0 播放", "11 浏览", "0 阅读", "12 阅读", "暂无数据",
    ]);
    expect(calls.getDailyPlayTrend).toHaveBeenCalledWith(ctx, { publicationIds: ["douyin"], days: 7 });
    expect(performance.platformComparison.map(row => row.platform)).toEqual(["douyin"]);
    expect(performance.topContent.map(row => row.views)).toEqual(["0 播放", "12 阅读", "0 阅读", "11 浏览"]);
    expect(performance.metrics.map(metric => [metric.id, metric.value])).toEqual(expect.arrayContaining([
      ["pubc-total-plays", "0"], ["pubc-total-reads", "12"], ["pubc-total-browses", "11"],
    ]));
  });
});

it("单账号发布读取失败时仍展示独立确认的排期，发布数量未知", async () => {
  const { deps, calls } = stubs();
  calls.listPublicationsByOutputIds.mockRejectedValueOnce(new Error("无法读取发布"));
  const { calendar } = await buildPublishingScheduleProjection(deps, ctx, "2026-07");
  if (calendar.state !== "ready") throw calendar.error;
  expect(calendar.viewModel.entries).toHaveLength(1);
  expect(calendar.viewModel.publicationsUnavailable).toBe(true);
});

it("账号组延迟趋势读取按授权发布和天数复用，未筛选的缓存与当前范围隔离", async () => {
  const { deps, calls } = stubs();
  const scope = { ...ctx, accountId: null, groupId: "daily-group" };
  deps.readRevision = async () => "daily-cache";
  deps.calendar.listGroupCalendar = async () => ({ rows: [], total: 0 });
  deps.calendar.getGroupCadence = async () => null;
  const [sample] = await calls.listPublicationsByOutputIds();
  calls.listPublicationsByOutputIds.mockResolvedValue(
    ["a", "b"].map(id => ({ ...sample!, id, status: "published", removedAt: null }) as never),
  );
  const raw = await buildPublishingScheduleProjection(deps, scope, "2026-07");
  expect(raw.performance.trend).toHaveLength(2);
  const scoped = await buildPublishingScheduleProjection(deps, scope, "2026-07", { deferGroupTrend: true });
  expect(scoped.performance.trend).toEqual([]);
  expect(calls.getDailyPlayTrend).toHaveBeenCalledTimes(1);
  const read = scoped.readGroupTrend!;
  await expect(read(["other"], 14)).rejects.toThrow("无法核实发布范围");
  expect(calls.getDailyPlayTrend).toHaveBeenCalledTimes(1);
  await read(["a"], 14);
  await read(["a"], 14);
  expect(calls.getDailyPlayTrend).toHaveBeenCalledTimes(2);
  await read(["b"], 14);
  await read(["b"], 30);
  expect(calls.getDailyPlayTrend).toHaveBeenCalledTimes(4);
  expect(calls.getDailyPlayTrend).toHaveBeenLastCalledWith(scope, { publicationIds: ["b"], days: 30 });
});
