import { describe, expect, it, vi } from "vitest";
import { buildReviewWorkspaceViewModel, type ReviewDataClient } from "./review-workspace-data";
import { buildAnalyticsReviewViewModelFromOp, type MetricSnapshotDto } from "./analytics-review-view-model";

const projectId = "project-scope";
function sample(id: number, publicationId: string, rawMetrics: Record<string, unknown>): MetricSnapshotDto {
  return {
    id: String(id),
    publicationId,
    source: "ingestion",
    // 采集日按本机时区显示，同一天的相邻快照不要在 UTC 环境中意外跨日。
    capturedAt: new Date(2026, 10, 2, 12, 0, -id).toISOString(),
    rawMetrics,
  };
}
function comment(id: string, likeCount: number) {
  return { id, rawText: id, likeCount, createdAt: "2026-11-02T00:00:00Z" };
}
function clientFor(rows: MetricSnapshotDto[]) {
  return {
    getProjectAnalytics: vi.fn(
      async ({ query: { page, pageSize } }: { query: { page: number; pageSize: number } }) =>
        rows.slice((page - 1) * pageSize, page * pageSize),
    ),
    listPublicationComments: vi.fn(async ({ params }: { params: { publicationId: string } }) =>
      params.publicationId === "A"
        ? Array.from({ length: 100 }, (_, i) => comment(`A-${i}`, 1))
        : [comment(params.publicationId, 900)],
    ),
  } satisfies ReviewDataClient;
}

describe("复盘按发布读取", () => {
  it.each([99, 100, 101])("%i 条快照逐发布取最新，先合并热评再截榜", async (count) => {
    const rows = Array.from({ length: count - 1 }, (_, i) => sample(i, "A", { views: i ? 1 : 40 }));
    rows.push(sample(count, "B", { views: 60 }));
    const client = clientFor(rows);
    const vm = await buildReviewWorkspaceViewModel(projectId, client);
    expect(vm.metrics.find((m) => m.id === "m-views")?.value).toBe("100");
    expect(vm.comparison?.rows.map((row) => row.plays)).toEqual([40, 60]);
    expect(vm.comments).toHaveLength(100);
    expect(vm.comments?.[0]?.id).toBe("B");
    expect(client.listPublicationComments).toHaveBeenCalledTimes(2);
  });

  it("先限定可见的已发布作品，未采集指标的作品仍可查看评论", async () => {
    const client = {
      ...clientFor([sample(1, "A", { views: 12 }), sample(2, "hidden", { views: 999 })]),
      listOutputs: async () => [{ id: "out" }],
      listPublications: async () => [
        { id: "A", status: "published", platform: "douyin" },
        { id: "B", status: "published", platform: "douyin" },
        { id: "hidden", status: "published", hiddenAt: "2026-10-31" },
        { id: "draft", status: "draft" },
        { id: "removed", status: "published", removedAt: "2026-11-01" },
      ],
    };
    const vm = await buildReviewWorkspaceViewModel(projectId, client);
    expect(vm.metrics[0]?.value).toBe("12");
    expect(vm.comments?.[0]?.id).toBe("B");
    expect(client.listPublicationComments.mock.calls.map(([input]) => input.params.publicationId)).toEqual([
      "A",
      "B",
    ]);
  });

  it("后续采集页或某条评论读取失败，保留已核实的部分并说明缺口", async () => {
    const rows = Array.from({ length: 100 }, (_, i) => sample(i, i ? "A" : "B", { views: 1 }));
    const client = clientFor(rows);
    client.getProjectAnalytics.mockResolvedValueOnce(rows).mockRejectedValueOnce(Error("page 2"));
    client.listPublicationComments.mockRejectedValueOnce(Error("comments"));
    const vm = await buildReviewWorkspaceViewModel(projectId, client);
    expect(vm.metrics[0]?.value).toBe("2");
    expect(vm.comments).toHaveLength(100);
    expect(vm.readWarnings?.join(" ")).toMatch(/指标/);
    expect(vm.readWarnings?.join(" ")).toMatch(/评论/);
  });

  it("发布列表跨页，第二页已发布作品仍有指标和评论，第一页未发布不参与", async () => {
    const client = {
      ...clientFor([sample(1, "A", { views: 40 }), sample(2, "B", { views: 60 })]),
      listOutputs: async () => [{ id: "out" }],
      listPublications: async ({ query }: { query: { page: number } }) =>
        query.page === 1
          ? Array.from({ length: 100 }, (_, i) => ({ id: `draft-${i}`, status: "scheduled" }))
          : [{ id: "B", status: "published", platform: "douyin" }],
    };
    const vm = await buildReviewWorkspaceViewModel(projectId, client);
    expect(vm.metrics[0]?.value).toBe("60");
    expect(vm.comments?.map((row) => row.id)).toEqual(["B"]);
    expect(client.listPublicationComments).toHaveBeenCalledOnce();
  });

  it("项目发布范围和单条归属都无法核实时，不得从项目快照扩大可见范围", async () => {
    const client = {
      ...clientFor([sample(1, "hidden", { views: 999 })]),
      listOutputs: async () => {
        throw Error("不可用");
      },
      listPublications: async () => [],
      getPublication: async () => {
        throw Error("无归属");
      },
    };
    const vm = await buildReviewWorkspaceViewModel(projectId, client);
    expect(vm.metrics).toEqual([]);
    expect(vm.comments).toEqual([]);
    expect(vm.readWarnings?.[0]).toContain("发布列表");
    expect(client.listPublicationComments).not.toHaveBeenCalled();
  });

  it("采集端重复返回满页时只累计一次，明确提示读取不完整", async () => {
    const rows = Array.from({ length: 100 }, (_, i) => sample(i, "A", { views: 4 }));
    const client = clientFor(rows);
    client.getProjectAnalytics.mockResolvedValue(rows);
    const vm = await buildReviewWorkspaceViewModel(projectId, client);
    expect(client.getProjectAnalytics).toHaveBeenCalledTimes(2);
    expect(vm.metrics[0]?.value).toBe("4");
    expect(vm.readWarnings?.[0]).toContain("指标");
  });
});

describe("复盘读数", () => {
  it("保留显式零，缺值和无效数字不参与求和或均值", () => {
    const vm = buildAnalyticsReviewViewModelFromOp(projectId, [
      sample(1, "A", { views: 0, plays: 90, likes: 0, ctr: null, comments: Number.NaN }),
      sample(2, "B", { views: 15, ctr: 5, favorites: null }),
    ]);
    const cards = Object.fromEntries(vm.metrics.map((m) => [m.id, m.value]));
    expect(cards).toMatchObject({
      "m-views": "15",
      "m-likes": "0",
      "m-ctr": "5.0%",
      "m-comments": "暂无",
      "m-favorites": "暂无",
      "m-shares": "暂无",
      "m-followers": "暂无",
    });
    expect(vm.viewsTrend[0]?.value).toBe(15);
    expect(vm.conversionFunnel).toEqual([{ label: "播放", value: 15 }]);
  });

  it("分开播放、浏览、阅读，曝光逐条按点击率估算，收藏使用真实名称", () => {
    const interactions = { likes: 12, comments: 8, favorites: 0, shares: 2 };
    const vm = buildAnalyticsReviewViewModelFromOp(projectId, [
      sample(1, "A", { views: 40, ctr: 10, ...interactions }),
      sample(2, "B", { views: 60, ctr: 20, ...interactions }),
      sample(3, "C", { views: 30, _platform: "xiaohongshu" }),
      sample(4, "D", { views: 20, _platform: "wechatOfficialAccount" }),
    ]);
    const cards = Object.fromEntries(vm.metrics.map((m) => [m.id, m.value]));
    expect(cards).toMatchObject({ "m-views": "100", "m-browses": "30", "m-reads": "20" });
    expect(vm.viewsTrend[0]?.value).toBe(100);
    expect(vm.conversionFunnel).toEqual([
      { label: "估算曝光", value: 700 },
      { label: "播放", value: 100 },
      { label: "互动", value: 44 },
      { label: "收藏", value: 0 },
    ]);
    expect(vm.topPublished.map((p) => p.views)).toEqual(["60 播放", "40 播放", "20 阅读", "30 浏览"]);
  });

  it("非视频趋势不会生成播放，缺测日保留断点，同一日多个快照不累加", () => {
    const vm = buildAnalyticsReviewViewModelFromOp(
      projectId,
      [
        sample(0, "note", { views: 0 }),
        sample(1, "note", { views: 20 }),
        sample(86400, "note", { likes: 2 }),
        sample(172800, "note", { views: 10 }),
      ],
      { note: { title: "图文", platform: "xiaohongshu" } },
    );
    expect(vm.viewsTrend).toEqual([]);
    expect(vm.conversionFunnel).toEqual([]);
    expect(vm.nativeTrends?.map((trend) => trend.key)).toEqual(["browses"]);
    expect(vm.nativeTrends?.[0].points.map((point) => point.value)).toEqual([10, null, 0]);
    expect(vm.metrics[0]).toMatchObject({ id: "m-browses", value: "0" });
  });
});
