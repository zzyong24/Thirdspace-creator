// 保留正式路由、项目筛选与复盘拼装逻辑，替换会话、查询端口和最终展示组件。
import { it, expect, vi } from 'vitest';
import ReviewRoute from '@/app/(creator)/projects/[projectId]/review/page';
import { fetchReviewComments, type ReviewDataClient } from '@/features/review/review-workspace-data';
const { client } = vi.hoisted(() => ({ client: vi.fn() }));
vi.mock('@/lib/session.server', () => ({
  resolveSession: async () => ({ ctx: { userId: 'audit-user', groupId: 'group' } }),
}));
vi.mock('@/lib/contract-client.server', () => ({ createServerClient: client, client: {} }));
vi.mock('@/features/review/analytics-review-page', () => ({ AnalyticsReviewPage: () => null }));
vi.mock('@/features/group-workspace/group-workspace-filters', () => ({ GroupWorkspaceFilters: () => null }));
const projectId = 'review-audit',
  date = '2026-12-04',
  capturedAt = '2026-12-07T02:00:00Z';
const snapshots = ['A', 'B'].map((publicationId) => ({
  id: 'snap-' + publicationId,
  source: 'ingestion',
  publicationId,
  capturedAt,
  rawMetrics: { views: 3 },
}));
const comment = (id: string, likeCount: number) => ({
  id,
  rawText: '来自' + id,
  likeCount,
  createdAt: capturedAt,
  demandTag: null,
  externalId: null,
});
it('同一项目过滤到 A 的发布，复盘热榜不应混入另一平台 B 的评论', async () => {
  const filters = { platform: 'douyin', startDate: date, endDate: date };
  const group = { ...filters, accounts: [], groupId: 'group', groupName: '隔离账号组' };
  const report = { works: [{ projectId, publicationId: 'A', platform: filters.platform }], recentWorks: [] };
  const ops = {
    listProjects: async () => [{ id: projectId }],
    getProject: async () => ({ id: projectId }),
    getGroupOverview: async () => ({ workspace: group }),
    getDailyReport: async () => report,
    getProjectAnalytics: async () => snapshots,
    listOutputs: async () => [],
    listAITasks: async () => [],
    listReviews: async () => [],
    listPublicationComments: async ({ params }: { params: { publicationId: string } }) => [
      comment(params.publicationId, 1),
    ],
  };
  client.mockReturnValue(ops);
  const page = await ReviewRoute({
    params: Promise.resolve({ projectId }),
    searchParams: Promise.resolve(filters),
  });
  const props = page.props as { publicationIds: string[]; viewModel: { comments: { id: string }[] } };
  expect(props.publicationIds).toEqual(['A']);
  expect(props.viewModel.comments.map((c) => c.id)).toEqual(['A']);
});
it('前一条发布已有 100 条低赞评论，项目热榜仍应纳入另一发布的最高赞评论', async () => {
  const api = {
    listPublicationComments: async ({ params }: { params: { publicationId: string } }) =>
      params.publicationId === 'A'
        ? Array.from({ length: 100 }, (_, i) => comment('A' + i, 1))
        : [comment('B', 1000)],
  } as unknown as ReviewDataClient;
  const comments = await fetchReviewComments(api, snapshots);
  expect(comments).toHaveLength(100);
  expect(comments[0]?.id).toBe('B');
});
