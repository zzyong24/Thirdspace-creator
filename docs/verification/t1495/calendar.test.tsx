import * as React from 'react';
import { it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import {
  buildPublishingScheduleProjection,
  type PublishingScheduleProjectionDeps,
} from '@/server/publishing-schedule-projection';
import { scopeGroupPublishingProjection } from '@/features/publishing-center/publishing-group-scope';
import { ContentCalendarView } from '@/features/content-calendar/content-calendar-view';

vi.mock('next/navigation', () => ({ useRouter: () => ({ prefetch: vi.fn(), push: vi.fn() }) }));
afterEach(cleanup);
const when = '2026-12-04T04:00:00Z';
const ctx = {
  userId: 'audit-user',
  groupId: 'test-group',
  accountId: null,
  requestId: 'audit-calendar',
  source: 'user' as const,
};
const data = {
  workspace: {
    groupId: ctx.groupId,
    platform: 'douyin',
    accountId: 'a',
    startDate: '2026-12-01',
    endDate: '2026-12-12',
    accounts: [],
    platforms: [],
    videoViews: 9,
    articleReads: null,
    browseViews: null,
    publicationCount: 1,
    contentCount: 1,
  } as never,
  dataOverview: { trend: [] },
};
async function prepare(failure: 'none' | 'daily' | 'snapshot' | 'revision') {
  const rejectIf = (condition: boolean) => {
    if (condition) throw new Error('模拟单个辅助读取失败');
  };
  const deps = {
    calendar: {
      getCalendarRequestContext: async () => ({ today: '2026-12-12', effectiveTimezone: 'Asia/Shanghai' }),
      listGroupCalendar: async () => ({ rows: [], total: 0 }),
      getGroupCadence: async () => null,
    },
    projects: {
      listProjectsForComposition: async () => [{ id: 'project', title: '已发布项目', status: 'active' }],
      listOutputRefsByProjects: async () => [
        { outputId: 'output', projectId: 'project', title: '作品', contentType: 'video' },
      ],
    },
    publishing: {
      listPublicationsByOutputIds: async () =>
        ['a', 'b'].map((accountId) => ({
          id: 'pub-' + accountId,
          accountId,
          platform: 'douyin',
          status: 'published',
          contentOutputId: 'output',
          publishedAt: when,
          createdAt: when,
          hiddenAt: null,
        })),
      listCurrentRevisionSummariesByPublicationIds: async () => {
        rejectIf(failure === 'revision');
        return [];
      },
    },
    analytics: {
      listLatestSnapshotsByPublicationIds: async () => {
        rejectIf(failure === 'snapshot');
        return [{ publicationId: 'pub-a', capturedAt: when, rawMetrics: { views: 9 } }];
      },
      getDailyPlayTrend: async () => {
        rejectIf(failure === 'daily');
        return [
          { day: '2026-12-04', plays: 8 },
          { day: '2026-12-05', plays: 1 },
        ];
      },
    },
  } as unknown as PublishingScheduleProjectionDeps;
  return buildPublishingScheduleProjection(deps, ctx, '2026-12');
}
it.each(['none', 'daily', 'snapshot', 'revision'] as const)(
  '辅助读取为 %s 时，只保留筛选内已知的发布记录，不误标整月零发布',
  async (failure) => {
    const raw = await prepare(failure);
    if (raw.calendar.state !== 'ready') throw new Error('正常月历未能构建');
    expect(raw.calendar.viewModel.publications.map((p) => p.id).sort()).toEqual(['pub-a', 'pub-b']);
    if (failure !== 'none') expect(raw.performance.error).toBeTruthy();
    const result = scopeGroupPublishingProjection(raw, data);
    if (result.calendar.state !== 'ready') throw new Error('组内月历未能构建');
    render(<ContentCalendarView viewModel={result.calendar.viewModel} />);
    expect.soft(screen.getByTestId('calendar-month-summary').textContent).not.toContain('本月发布 0 条');
    expect(result.calendar.viewModel.publications.map((p) => p.id)).toEqual(['pub-a']);
  },
);
