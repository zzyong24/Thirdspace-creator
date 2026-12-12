import { cleanup, render, screen, fireEvent, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  buildPublishingScheduleProjection,
  type PublishingScheduleProjectionDeps,
} from "@/server/publishing-schedule-projection";
import Page from "@/app/(creator)/publishing/page";

const query = vi.hoisted(() => ({
  workspace: vi.fn(),
  overview: vi.fn(),
  base: vi.fn(),
}));
vi.mock("@/lib/session.server", () => ({ resolveSession: async () => ({ ctx }) }));
vi.mock("@/server/persistence-client", () => ({ getPublishingScheduleProjection: query.base }));
vi.mock("@/lib/contract-client.server", () => ({
  createServerClient: () => ({ getGroupWorkspace: query.workspace, getGroupOverview: query.overview }),
}));
vi.mock("@/features/preview/preview-mode.server", () => ({ hasPreviewSamples: () => false }));
vi.mock("@/features/group-workspace/group-workspace-filters", () => ({ GroupWorkspaceFilters: () => null }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), prefetch: vi.fn() }) }));
afterEach(cleanup);

const ctx = { userId: "user", groupId: "group", accountId: null, source: "user" as const, requestId: "req" };
const filters = { platform: "douyin", accountId: "a", startDate: "2026-12-01", endDate: "2026-12-07" };
const capturedAt = "2026-12-06T04:00:00Z";
const workspace = {
  groupId: "group",
  accounts: [{ id: "a", name: "抖音甲", platform: "douyin" }],
  platforms: [],
  ...filters,
  generatedAt: "2026-12-26T04:00:00Z",
  latestCapturedAt: capturedAt,
  publicationCount: 1,
  contentCount: 1,
  videoViews: 9,
  articleReads: null,
  browseViews: null,
  coverage: "1/1 个账号有作品指标",
};
const pub = {
  platform: "douyin",
  accountId: "a",
  contentOutputId: "output",
  hiddenAt: null,
  removedAt: null,
  status: "published",
  publishedAt: "2026-12-04T04:00:00Z",
  createdAt: "2026-12-03T04:00:00Z",
};
const publications = [
  { ...pub, id: "selected" },
  { ...pub, id: "other", accountId: "b" },
  { ...pub, id: "browse", accountId: "c", platform: "xiaohongshu" },
  { ...pub, id: "before", publishedAt: "2026-11-30T15:59:59Z" },
  { ...pub, id: "after", publishedAt: "2026-12-07T16:00:00Z" },
  { ...pub, id: "hidden", hiddenAt: capturedAt },
  { ...pub, id: "draft", status: "draft", publishedAt: null },
];
const getDailyPlayTrend = vi.fn(async (_ctx, { publicationIds }: { publicationIds: string[] }) =>
  publicationIds.join() === "selected"
    ? [
        { day: "2026-11-30", plays: 1000 },
        { day: "2026-12-05", plays: 8 },
        { day: "2026-12-06", plays: 1 },
        { day: "2026-12-07", plays: null },
        { day: "2026-12-08", plays: 1000 },
      ]
    : [{ day: "2026-12-05", plays: 999 }],
);
const deps = {
  calendar: {
    getCalendarRequestContext: async () => ({ today: "2026-12-26", effectiveTimezone: "Asia/Shanghai" }),
    listGroupCalendar: async () => ({
      rows: [{ id: "schedule", plannedDate: "2026-12-04", status: "planned", projectId: "project" }],
      total: 1,
    }),
    getGroupCadence: async () => null,
  },
  projects: {
    listProjectsForComposition: async () => [{ id: "project", title: "共享排期" }],
    listOutputRefsByProjects: async () => [
      { projectId: "project", outputId: "output", title: "作品", contentType: "video" },
    ],
  },
  publishing: {
    listPublicationsByOutputIds: async () => publications,
    listCurrentRevisionSummariesByPublicationIds: async () =>
      publications.map(({ id }) => ({ publicationId: id, title: id })),
  },
  analytics: {
    listLatestSnapshotsByPublicationIds: async () =>
      publications.map(({ id }) => ({
        publicationId: id,
        rawMetrics: { views: id === "browse" ? 10 : 9 },
        capturedAt,
      })),
    getDailyPlayTrend,
  },
} as unknown as PublishingScheduleProjectionDeps;
beforeEach(() => {
  vi.clearAllMocks();
  // 显式验证组投影延迟读取模式，前端只读取通过筛选的账号。
  query.base.mockImplementation(() =>
    buildPublishingScheduleProjection(deps, ctx, "2026-12", { deferGroupTrend: true }),
  );
  query.workspace.mockResolvedValue({ workspace });
  query.overview.mockRejectedValue(new Error("首页待办不可用"));
});

it("不依赖首页，按所选账号、平台与北京时间发布范围查询每日新增，保留空点", async () => {
  const page = await Page({ searchParams: Promise.resolve(filters) });
  expect(query.workspace).toHaveBeenCalledWith({
    params: { groupId: "group" },
    body: undefined,
    query: filters,
  });
  expect(query.overview).not.toHaveBeenCalled();
  expect(getDailyPlayTrend).toHaveBeenCalledTimes(1);
  expect(getDailyPlayTrend).toHaveBeenLastCalledWith(ctx, {
    publicationIds: ["selected"],
    days: expect.any(Number),
  });
  expect(getDailyPlayTrend.mock.lastCall?.[1]).toMatchObject({
    days: expect.toSatisfy((days: number) => days >= 26),
  });
  expect(page.props.viewModel.trend).toEqual([
    { label: "2026-12-05", value: 8 },
    { label: "2026-12-06", value: 1 },
    { label: "2026-12-07", value: null },
  ]);
  expect(page.props.viewModel.topContent.map((item: { id: string }) => item.id)).toEqual(["selected"]);
  render(page);
  expect(screen.getByRole("figure", { name: "视频每日新增播放" })).toHaveTextContent("2026-12-07 未知");
  expect(screen.queryByText("other")).toBeNull();
  expect(screen.getByText(/1\/1 个账号有作品指标/)).toBeVisible();
});

it("小红书总卡、热门内容、记录、月历和抽屉一致标浏览，不进入视频比较", async () => {
  const search = { ...filters, platform: "xiaohongshu", accountId: "c" };
  query.workspace.mockResolvedValue({
    workspace: {
      ...workspace,
      ...search,
      accounts: [{ id: "c", name: "小红书丙", platform: "xiaohongshu" }],
      platforms: [{ platform: "xiaohongshu", views: 10, browses: 10 }],
      videoViews: null,
      browseViews: 10,
    },
  });
  const page = await Page({ searchParams: Promise.resolve(search) });
  expect(getDailyPlayTrend).not.toHaveBeenCalled();
  expect(page.props.viewModel.trend).toEqual([]);
  expect(page.props.viewModel.platformComparison).toEqual([]);
  render(page);
  expect(screen.getByRole("article", { name: "累计浏览（次）" })).toHaveTextContent("10");
  expect(screen.queryByText("视频每日新增播放")).toBeNull();
  expect(screen.queryByText("视频播放 · 平台比较")).toBeNull();
  expect(screen.getByRole("list", { name: "热门内容列表" })).toHaveTextContent("小红书 · 10 浏览");
  expect(screen.getByTestId("calendar-pub-chip")).toHaveTextContent("10 浏览");
  fireEvent.click(screen.getByRole("button", { name: "按发布记录" }));
  expect(screen.getByText("浏览", { selector: "td span" })).toBeVisible();
  fireEvent.click(screen.getByTestId("calendar-day-2026-12-04"));
  expect(within(screen.getByRole("dialog")).getByTestId("calendar-drawer-pub")).toHaveTextContent(
    "小红书 · 10 浏览",
  );
});

it.each(["失败", "错组", "错账号", "非法日期"])(
  "筛选核实%s时保留组排期，不显示组内其他记录或虚报零",
  async (failure) => {
    if (failure === "失败") query.workspace.mockRejectedValueOnce(new Error("范围不可用"));
    if (failure === "错组")
      query.workspace.mockResolvedValueOnce({ workspace: { ...workspace, groupId: "other" } });
    if (failure === "错账号")
      query.workspace.mockResolvedValueOnce({ workspace: { ...workspace, accountId: null } });
    const search = failure === "非法日期" ? { ...filters, endDate: "2026-02-30" } : filters;
    const page = await Page({ searchParams: Promise.resolve(search) });
    expect(getDailyPlayTrend).not.toHaveBeenCalled();
    expect(page.props.viewModel.publications).toEqual([]);
    expect(page.props.viewModel.topContent).toEqual([]);
    render(page);
    expect(screen.getByTestId("calendar-month-summary")).toHaveTextContent(/发布.*暂时.*排期 1 条/);
    expect(screen.queryByText("other")).toBeNull();
    expect(screen.queryByText(/发布 0 条/)).toBeNull();
    const day = screen.getByTestId("calendar-day-2026-12-04");
    expect(day).not.toHaveAccessibleName(/发布 0 条/);
    fireEvent.click(day);
    expect(screen.getByRole("dialog")).not.toHaveTextContent("发布 0 条");
    expect(screen.getByTestId("calendar-drawer-entry")).toHaveTextContent("共享排期");
  },
);

it.each(["快照", "摘要", "趋势"])("%s失败只提示该项，筛选内的记录和排期仍可查看", async (failure) => {
  const unavailable = async () => {
    throw new Error("内部错误不应透传");
  };
  query.base.mockImplementationOnce(() =>
    buildPublishingScheduleProjection(
      {
        ...deps,
        publishing: {
          ...deps.publishing,
          ...(failure === "摘要" ? { listCurrentRevisionSummariesByPublicationIds: unavailable } : {}),
        },
        analytics: {
          ...deps.analytics,
          ...(failure === "快照" ? { listLatestSnapshotsByPublicationIds: unavailable } : {}),
          ...(failure === "趋势" ? { getDailyPlayTrend: unavailable } : {}),
        },
      },
      ctx,
      "2026-12",
      { deferGroupTrend: true },
    ),
  );
  const page = await Page({ searchParams: Promise.resolve(filters) });
  expect(page.props.viewModel.publications.map((row: { id: string }) => row.id)).toEqual([
    "selected",
    "hidden",
    "draft",
  ]);
  expect(page.props.viewModel.trend.map((point: { value: number | null }) => point.value)).toEqual(
    failure === "趋势" ? [] : [8, 1, null],
  );
  render(page);
  expect(screen.getByTestId("calendar-month-summary")).toHaveTextContent("排期 1 条");
  expect(screen.getByRole("status")).toHaveTextContent(/暂时无法读取/);
  expect(screen.queryByText(/内部错误/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "按发布记录" }));
  expect(screen.getByRole("table")).toHaveTextContent("抖音甲");
  expect(screen.queryByText("other")).toBeNull();
});
