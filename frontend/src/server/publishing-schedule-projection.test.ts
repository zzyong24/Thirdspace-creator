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

it("账号组趋势只读取筛选内已发布视频，保留实测零与断点，切账号不串缓存", async () => {
  const { deps, calls } = stubs();
  deps.readRevision = async () => "t1505";
  const group = { ...ctx, userId: "t1505", groupId: "g", accountId: null };
  const filter = { accountId: "a", startDate: "2026-07-29", endDate: "2026-07-30" };
  const [first] = await calls.listPublicationsByOutputIds();
  const pub = { ...first!, status: "published", accountId: "a", removedAt: null };
  const rows = [
    pub, { ...pub, id: "b", accountId: "b" },
    { ...pub, id: "old", publishedAt: "2026-07-28T15:59:59Z" },
    { ...pub, id: "future", publishedAt: "2026-07-30T16:00:00Z" },
    { ...pub, id: "article", platform: "wechatOfficial" },
    { ...pub, id: "browse", platform: "xiaohongshu" },
    { ...pub, id: "missing-output", contentOutputId: "gone" },
    { ...pub, id: "hidden", hiddenAt: "2026-07-30T00:00:00Z" },
    { ...pub, id: "draft", status: "draft" },
  ];
  deps.publishing.listPublicationsByOutputIds = vi.fn().mockResolvedValue(rows);
  deps.calendar.listGroupCalendar = vi.fn().mockImplementation(calls.listCalendar);
  deps.calendar.getGroupCadence = vi.fn().mockResolvedValue(null);
  deps.analytics.getDailyPlayTrend = vi.fn().mockResolvedValue([
    { day: "2026-07-28", plays: 100 }, { day: "2026-07-29", plays: 0 }, { day: "2026-07-30", plays: null },
  ]);
  const one = await buildPublishingScheduleProjection(deps, group, "2026-07", filter);
  expect(deps.analytics.getDailyPlayTrend).toHaveBeenCalledWith(group,
    expect.objectContaining({ publicationIds: ["publication-1"], endDate: "2026-07-30" }));
  expect(one.performance.trend).toEqual([{ label: "2026-07-29", value: 0 }, { label: "2026-07-30", value: null }]);
  expect(one.calendar.viewModel?.entries[0]?.id).toBe("cal-1");
  await buildPublishingScheduleProjection(deps, group, "2026-07", { ...filter, accountId: "b" });
  expect(deps.analytics.getDailyPlayTrend).toHaveBeenLastCalledWith(group, expect.objectContaining({ publicationIds: ["b"] }));
  const empty = await buildPublishingScheduleProjection(deps, group, "2026-07", { ...filter, accountId: "other" });
  expect(empty.performance.trend).toEqual([]);
  expect(deps.analytics.getDailyPlayTrend).toHaveBeenCalledTimes(2);
});

it("日历超过一页时按已读行数继续读取，途中缺页不能冒充完整", async () => {
  const { deps, calls } = stubs();
  const { rows } = await calls.listCalendar();
  calls.listCalendar.mockResolvedValueOnce({ rows, total: 2 })
    .mockResolvedValueOnce({ rows: [{ ...rows[0]!, id: "cal-2" }], total: 2 });
  const result = await buildPublishingScheduleProjection(deps, ctx, "2026-07");
  expect(result.calendar.viewModel?.entries.map(row => row.id)).toEqual(["cal-1", "cal-2"]);
  expect(calls.listCalendar).toHaveBeenLastCalledWith(ctx, ctx.accountId, expect.anything(), { limit: 500, offset: 1 });
  calls.listCalendar.mockResolvedValueOnce({ rows, total: 2 }).mockResolvedValueOnce({ rows: [], total: 2 });
  const interrupted = await buildPublishingScheduleProjection(deps, ctx, "2026-07");
  expect(interrupted.calendar.state).toBe("error");
  expect(interrupted.performance.publications).toHaveLength(1);
});

describe("T-1505 账号组发布表现按平台区分播放、浏览与阅读", () => {
  const group = { ...ctx, groupId: "g", accountId: null };
  const range = { startDate: "2026-07-29", endDate: "2026-07-30" };
  const nonVideo = [
    { id: "tweet", platform: "x", rawMetrics: { views: 300, plays: 990 } },
    { id: "note", platform: "xiaohongshu", rawMetrics: { views: 0, plays: 88 } },
    { id: "unknown", platform: "x", rawMetrics: { plays: 40 } },
    { id: "legacy", platform: "wechatOfficialAccount", rawMetrics: { read_count: 44, views: 901 } },
    { id: "legacy-views", platform: "wechatOfficialAccount", rawMetrics: { views: 60 } },
    { id: "article", platform: "wechatOfficial", rawMetrics: { reads: 0, read_count: 20, views: 900 } },
  ];
  const video = [
    { id: "clip", platform: "douyin", rawMetrics: { views: 125, plays: 200 } },
    { id: "short", platform: "kuaishou", rawMetrics: { plays: 38 } },
  ];
  async function project(items: Array<{ id: string; platform: string; rawMetrics: object }>) {
    const { deps, calls } = stubs();
    const [first] = await calls.listPublicationsByOutputIds();
    deps.publishing.listPublicationsByOutputIds = vi.fn().mockResolvedValue(items.map(({ id, platform }) => ({
      ...first, id, platform, accountId: "account-" + platform, status: "published", removedAt: null,
    })));
    deps.calendar.listGroupCalendar = vi.fn().mockImplementation(calls.listCalendar);
    deps.calendar.getGroupCadence = vi.fn().mockResolvedValue(null);
    deps.analytics.listLatestSnapshotsByPublicationIds = vi.fn().mockResolvedValue(items.map(({ id, rawMetrics }) => ({
      id: "snapshot-" + id, publicationId: id, capturedAt: "2026-07-30T02:00:00Z", rawMetrics,
    })));
    // 端口按传入的 ID 返回相邻两天差分，混入非视频会改变总数。
    const growth: Record<string, number> = { clip: 125 - 100, short: 38 - 30, tweet: 300 - 200, legacy: 901 - 800 };
    const trend = vi.fn<PublishingScheduleProjectionDeps["analytics"]["getDailyPlayTrend"]>(async (_ctx, query) => [{
      day: range.endDate, plays: (query?.publicationIds ?? []).reduce((sum, id) => sum + (growth[id] ?? 0), 0),
    }]);
    deps.analytics.getDailyPlayTrend = trend;
    const { performance } = await buildPublishingScheduleProjection(deps, group, "2026-07", range);
    expect(performance.error).toBeNull();
    return { performance, trend };
  }

  it("仅有 X、小红书及新旧公众号时保留全部发布记录，不请求视频差分", async () => {
    const { performance, trend } = await project(nonVideo);
    expect(performance.publications).toHaveLength(nonVideo.length);
    expect(trend).not.toHaveBeenCalled();
    expect(performance.trend).toEqual([]);
  });

  it("混合组和纯视频组使用相同的视频 ID、截止日和实际差分", async () => {
    for (const items of [video, [...nonVideo, ...video]]) {
      const { performance, trend } = await project(items);
      expect(trend).toHaveBeenCalledTimes(1);
      expect(trend).toHaveBeenCalledWith(group, {
        publicationIds: ["clip", "short"], days: 7, endDate: range.endDate,
      });
      expect(performance.trend).toEqual([{ label: range.endDate, value: 33 }]);
    }
  });

  it("累计值按平台读取原字段，保留真实零值，浏览缺失不借用播放数", async () => {
    const { performance } = await project([...nonVideo, ...video]);
    const actual = Object.fromEntries(performance.publications.map(({ id, metricKind, metricValue, views }) =>
      [id, [metricKind, metricValue, views]]));
    expect(actual).toEqual({
      tweet: ["browses", 300, "300 浏览"],
      note: ["browses", 0, "0 浏览"],
      unknown: ["browses", null, "—"],
      legacy: ["reads", 44, "44 阅读"],
      "legacy-views": ["reads", 60, "60 阅读"],
      article: ["reads", 0, "0 阅读"],
      clip: ["views", 125, "125 播放"],
      short: ["views", 38, "38 播放"],
    });
  });
});

it.each([
  { month: "2026-12", lastDay: "2026-12-31", nextDay: "2027-01-01", group: false },
  { month: "2028-02", lastDay: "2028-02-29", nextDay: "2028-03-01", group: true },
])("T1505 $month 跨页保留月末排期，下月首日不重复计入本月", async ({ month, lastDay, nextDay, group }) => {
  const { deps, calls } = stubs();
  const { rows: [template] } = await calls.listCalendar();
  const entries = Array.from({ length: 502 }, (_, index) => {
    const plannedDate = index === 501 ? nextDay : lastDay;
    return { ...template, id: "entry-" + index, projectId: "project-" + index,
      plannedDate, plannedAt: plannedDate + "T12:00:00.000Z" };
  });
  // 与 ContentCalendarRepository.listEntries 一致，两个端点都按 plannedDate 闭区间读取。
  const list = vi.fn().mockImplementation(async (
    _ctx: RequestContext, _owner: string, window: { from: string; to: string }, page: { offset: number; limit: number },
  ) => {
    const rows = entries.filter(row => row.plannedDate >= window.from.slice(0, 10) && row.plannedDate <= window.to.slice(0, 10));
    return { rows: rows.slice(page.offset, page.offset + page.limit), total: rows.length };
  });
  deps.calendar.listCalendar = list;
  deps.calendar.listGroupCalendar = list;
  deps.calendar.getGroupCadence = vi.fn().mockResolvedValue(null);
  const actor = group ? { ...ctx, groupId: "g", accountId: null } : ctx;
  const { calendar } = await buildPublishingScheduleProjection(deps, actor, month);
  expect(calendar.viewModel?.entries).toHaveLength(501);
  expect(calendar.viewModel?.entries.at(-1)).toMatchObject({ id: "entry-500", plannedDate: lastDay });
  expect(calendar.viewModel?.window.to).toBe(nextDay + "T00:00:00.000Z");
  const next = await buildPublishingScheduleProjection(deps, actor, nextDay.slice(0, 7));
  expect(next.calendar.viewModel?.entries.map(row => row.id)).toEqual(["entry-501"]);
});
