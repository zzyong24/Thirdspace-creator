import { it, expect, vi } from 'vitest';
import {
  buildAnalyticsReviewViewModelFromOp,
  type MetricSnapshotDto,
} from '@/features/review/analytics-review-view-model';
import { buildReviewWorkspaceViewModel, type ReviewDataClient } from '@/features/review/review-workspace-data';
import { nativeMetric } from '@/features/daily-report/report-metrics';
import { scopeGroupPublishingProjection } from '@/features/publishing-center/publishing-group-scope';
import { workspacePrimaryMetrics } from '@/features/group-workspace/platform-metrics';

function sample(id: number, publicationId: string, rawMetrics: Record<string, unknown>): MetricSnapshotDto {
  return {
    id: String(id),
    publicationId,
    rawMetrics,
    capturedAt: new Date(Date.UTC(2026, 11, 8, 0, 0, -id)).toISOString(),
    source: 'ingestion',
  };
}
const vm = (...rows: MetricSnapshotDto[]) => buildAnalyticsReviewViewModelFromOp('audit-real-project', rows);
it('项目复盘读 101 条快照时，第二个发布的最新一条和该发布的评论必须保留', async () => {
  const data = Array.from({ length: 100 }, (_, i) => sample(i, 'A', { views: 40 })).concat(
    sample(100, 'B', { views: 60 }),
  );
  const comments = vi.fn(async (_input: { params: { publicationId: string } }) => []);
  const client = {
    async getProjectAnalytics({ query: { page, pageSize } }: { query: { page: number; pageSize: number } }) {
      return data.slice((page - 1) * pageSize, page * pageSize);
    },
    listPublicationComments: comments,
    listAITasks: async () => [],
    listOutputs: async () => [],
    listReviews: async () => [],
  } as unknown as ReviewDataClient;
  const result = await buildReviewWorkspaceViewModel('audit-real-project', client);
  expect(vm(...data).metrics.find((m) => m.id === 'm-views')?.value).toEqual('100');
  expect.soft(result.metrics.find((m) => m.id === 'm-views')?.value).toEqual('100');
  expect(comments.mock.calls.map(([input]) => input.params.publicationId)).toContain('B');
});
it('只有播放时，不把未知评论量、收藏量、新增粉丝和空点击率显示成测得的零', () => {
  const result = vm(sample(1, 'A', { views: 41, ctr: null, likes: 0 }));
  const cards = Object.fromEntries(result.metrics.map((m) => [m.id, m.value]));
  expect(cards['m-likes']).toBe('0');
  for (const k of ['m-comments', 'm-favorites', 'm-followers', 'm-ctr'])
    expect.soft(['—', '暂无']).toContain(cards[k]);
});
it('小红书的浏览不能在发布榜和复盘表中改称视频播放', () => {
  const work = { platform: 'xiaohongshu', metrics: { views: 90 } };
  const workspace = {
    platform: work.platform,
    startDate: '2026-12-01',
    endDate: '2026-12-12',
    platforms: [],
    accounts: [],
    videoViews: null,
    articleReads: null,
    browseViews: 90,
  };
  const pub = {
    platform: work.platform,
    status: 'published',
    publishedAt: '2026-12-03T00:00:00Z',
    metricKind: 'views',
    metricValue: 90,
  };
  const result = scopeGroupPublishingProjection(
    { performance: { publications: [pub] }, calendar: { state: 'error' } } as never,
    { workspace: workspace as never, dataOverview: { trend: [] } },
  );
  expect(workspacePrimaryMetrics(workspace as never)).toContainEqual(
    expect.objectContaining({ label: '累计浏览（次）', value: 90 }),
  );
  expect.soft(result.performance.topContent[0]?.views).not.toContain('播放');
  expect.soft(result.performance.metrics.some((m) => m.label.includes('浏览') && m.value === '90')).toBe(true);
  expect(nativeMetric(work as never, 'views')).toBeNull();
});
