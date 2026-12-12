import { beforeEach, expect, it, vi } from "vitest";
import ReviewPage from "./page";
import DailyReportPage from "@/app/(creator)/daily-report/page";

const api = vi.hoisted(() => ({
  getGroupWorkspace: vi.fn(),
  getGroupOverview: vi.fn(),
  getDailyReport: vi.fn(),
  getProjectAnalytics: vi.fn(),
  listPublicationComments: vi.fn(),
  listProjects: async () => [{ id: "project" }],
  getProject: async () => ({ id: "project" }),
  listOutputs: async () => [],
  listReviews: async () => [{ id: "history", status: "completed" }],
}));
vi.mock("@/lib/session.server", () => ({
  resolveSession: async () => ({ ctx: { userId: "u", groupId: "group" } }),
}));
vi.mock("@/lib/contract-client.server", () => ({
  createServerClient: () => api,
  createCachedPageClient: () => api,
  client: {},
}));
vi.mock("@/features/review/analytics-review-page", () => ({ AnalyticsReviewPage: () => null }));
vi.mock("@/features/daily-report/daily-report-page", () => ({ DailyReportPage: () => null }));
vi.mock("@/features/group-workspace/group-workspace-filters", () => ({ GroupWorkspaceFilters: () => null }));
vi.mock("@/features/preview/preview-mode.server", () => ({ hasPreviewSamples: () => false }));

const filters = {
  platform: "xiaohongshu",
  accountId: "account",
  startDate: "2026-11-01",
  endDate: "2026-11-08",
};
const input = { params: Promise.resolve({ projectId: "project" }), searchParams: Promise.resolve(filters) };
const work = {
  ...filters,
  projectId: "project",
  publicationId: "A",
  title: "作品",
  metrics: { views: 20 },
  capturedAt: "2026-11-09T10:00:00Z",
  publishedAt: "2026-11-03T10:00:00Z",
};
beforeEach(() => {
  vi.resetAllMocks();
  api.getGroupWorkspace.mockResolvedValue({
    workspace: { ...filters, groupId: "group", groupName: "账号组", accounts: [] },
  });
  api.getGroupOverview.mockRejectedValue(Error("首页待办不可用"));
  api.getDailyReport.mockResolvedValue({
    warnings: [],
    recentWorks: [{ ...work, publicationId: "earlier" }],
    works: [
      work,
      { ...work, publicationId: "B", capturedAt: null, metrics: {} },
      { ...work, projectId: "other", publicationId: "C" },
    ],
  });
  api.listPublicationComments.mockImplementation(async ({ params }) => [
    { id: params.publicationId, rawText: "热评", likeCount: 2, createdAt: work.capturedAt },
  ]);
  api.getProjectAnalytics.mockResolvedValue([
    { ...work, publicationId: "outside", rawMetrics: { views: 999 } },
  ]);
});

it.each([
  { platform: ["xiaohongshu", "douyin"] },
  { date: "2026-02-30" },
  { accountId: ["account", "other"] },
  { startDate: "2026-12-01" },
])("筛选无效时只保留项目历史与手动复盘 %j", async search => {
  const { props } = await ReviewPage({ ...input, searchParams: Promise.resolve(search) });
  expect(api.getGroupWorkspace).not.toHaveBeenCalled();
  expect(api.getDailyReport).not.toHaveBeenCalled();
  expect(api.getProjectAnalytics).not.toHaveBeenCalled();
  expect(api.listPublicationComments).not.toHaveBeenCalled();
  expect(props.publicationIds).toEqual([]);
  expect(props.viewModel.reviewHistory[0]?.id).toBe("history");
  expect(props.metricsContent.props.resetHref).toBe("/projects/project/review");
});

it("范围回执错位时不读日报，日报标签错位时不读评论", async () => {
  api.getGroupWorkspace.mockResolvedValueOnce({ workspace: { ...filters, groupId: "group", accountId: null } });
  expect((await ReviewPage(input)).props.publicationIds).toEqual([]);
  expect(api.getDailyReport).not.toHaveBeenCalled();
  api.getDailyReport.mockResolvedValueOnce({
    groupId: "group", selectedAccountId: "other", works: [work], recentWorks: [], warnings: [],
  });
  expect((await ReviewPage(input)).props.publicationIds).toEqual([]);
  expect(api.listPublicationComments).not.toHaveBeenCalled();
});

it("组复盘用所选期间项目的发布范围读评论和导出指标，跨期采集的读数仍有效", async () => {
  const { props } = await ReviewPage(input);
  expect(api.getGroupWorkspace).toHaveBeenCalledWith({
    params: { groupId: "group" },
    query: filters,
    body: undefined,
  });
  expect(api.getDailyReport).toHaveBeenCalledWith({ params: undefined, query: filters, body: undefined });
  expect(api.getGroupOverview).not.toHaveBeenCalled();
  expect(api.getProjectAnalytics).not.toHaveBeenCalled();
  expect(props.publicationIds).toEqual(["A", "B"]);
  expect(props.viewModel.comments.map((c: { id: string }) => c.id)).toEqual(["A", "B"]);
  expect(props.viewModel.metrics).toContainEqual(expect.objectContaining({ id: "m-browses", value: "20" }));
  expect(props.analysisScope).toContain("A, B");
});

it.each(["getGroupWorkspace", "getDailyReport"] as const)("%s 失败不退回全组，仍可手动复盘", async (op) => {
  api[op].mockRejectedValue(Error("unavailable"));
  const { props } = await ReviewPage(input);
  expect(props.publicationIds).toEqual([]);
  expect(props.viewModel.metrics).toEqual([]);
  expect(props.viewModel.comments).toEqual([]);
  expect(props.viewModel.reviewHistory[0]?.id).toBe("history");
  expect(api.listPublicationComments).not.toHaveBeenCalled();
  expect(api.getProjectAnalytics).not.toHaveBeenCalled();
  expect(api.getGroupOverview).not.toHaveBeenCalled();
});

it("运营分析只读取筛选信息和日报，不依赖首页待办", async () => {
  await DailyReportPage(input);
  expect(api.getGroupWorkspace).toHaveBeenCalledWith({
    params: { groupId: "group" },
    query: filters,
    body: undefined,
  });
  expect(api.getGroupOverview).not.toHaveBeenCalled();
  expect(api.getDailyReport).toHaveBeenCalledWith({ params: undefined, query: filters, body: undefined });
});

it("所选平台、账号、日期同时限制热评和指标，按北京时间包含截止日", async () => {
  api.getDailyReport.mockResolvedValue({
    recentWorks: [],
    warnings: [],
    works: [
      { ...work, publicationId: "first", publishedAt: "2026-10-31T16:00:00Z" },
      { ...work, publicationId: "last", publishedAt: "2026-11-08T15:59:59Z" },
      { ...work, publicationId: "tomorrow", publishedAt: "2026-11-08T16:00:00Z" },
      { ...work, publicationId: "account2", accountId: "other" },
      { ...work, publicationId: "video", platform: "douyin" },
    ],
  });
  const { props } = await ReviewPage(input);
  expect(props.publicationIds).toEqual(["first", "last"]);
  expect(props.viewModel.metrics[0].value).toBe("40");
  expect(props.metricsContent.props.report.works.map((w: typeof work) => w.publicationId)).toEqual([
    "first",
    "last",
  ]);
  expect(api.listPublicationComments.mock.calls.map(([call]) => call.params.publicationId)).toEqual([
    "first",
    "last",
  ]);
});
