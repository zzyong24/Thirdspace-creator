// @vitest-environment node
// 日历服务、月历查询和组权限均在内存库运行。只替换无关端口，容量用例另模拟分页。
import { it, expect, beforeAll, afterAll, vi } from 'vitest';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ContentCalendarView } from '@/features/content-calendar/content-calendar-view';
import { createDb } from '../../../backend/src/db.ts';
import { createProjectsService, createProjectRepository } from '../../../backend/src/modules/projects/index.ts';
import {
  createAccountGroupService,
  createMembershipLockService,
} from '../../../backend/src/modules/platform-account/index.ts';
import { createPublishingService } from '../../../backend/src/modules/publishing/index.ts';
import {
  createAnalyticsRepository,
  createAnalyticsService,
} from '../../../backend/src/modules/analytics/index.ts';
import { createContentCalendarService } from '../../../backend/src/modules/content-calendar/index.ts';
import {
  buildPublishingScheduleProjection,
  type PublishingScheduleProjectionDeps,
} from '@/server/publishing-schedule-projection';

vi.mock('next/navigation', () => ({ useRouter: () => ({ prefetch: vi.fn(), push: vi.fn() }) }));
const now = () => '2026-12-12T00:00:00.000Z';
let sequence = 0;
const nextId = (prefix: string) => prefix + '-t1495-' + ++sequence;
const owner = { userId: 'calendar-audit', requestId: 'calendar-month', source: 'user' as const };
let ctx: typeof owner & { groupId: string };
let dbClient: Awaited<ReturnType<typeof createDb>>['client'] | undefined;
let ports: PublishingScheduleProjectionDeps;

beforeAll(async () => {
  const { db, client } = await createDb();
  dbClient = client;
  const deps = { db, now, nextId };
  const group = await createAccountGroupService(deps).create(owner, {
    name: '排期测试',
    idempotencyKey: 'calendar-audit',
  });
  ctx = { ...owner, groupId: group.id };
  const projects = createProjectsService(createProjectRepository(db), deps);
  const publishing = createPublishingService({
    ...deps,
    membership: createMembershipLockService(db),
    resolveOutputOwner: (c, id) => projects.getOutputOwnerSummary(c, id),
    listOutputIdsByProject: projects.listOutputIdsByProject,
    assertTargetAccount: async () => {
      throw Error('仅测组排期，不应外发');
    },
  });
  const analytics = createAnalyticsService({
    repo: createAnalyticsRepository(db, deps),
    publishing: {
      resolvePublication: (c, id) => publishing.getPublication(c, id),
      listPublicationIdsByProject: publishing.listPublicationIdsByProject,
    },
  });
  const calendar = createContentCalendarService({
    ...deps,
    clock: { now },
    platformAccounts: { getAccount: async () => ({}) },
    publishing: { isOutputPublished: async () => false },
    candidates: { exists: async () => false },
    notifications: { notify: async () => {} },
    identity: { getEffectiveTimezone: async () => 'Asia/Shanghai' },
    projects,
    schedulePublishing: publishing,
  });
  for (const plannedDate of ['2026-12-31', '2027-01-01']) {
    const project = await projects.createProject(ctx, { title: '项目 ' + plannedDate });
    await calendar.createGroupEntry(ctx, group.id, { projectId: project.id, plannedDate });
  }
  ports = { projects, publishing, analytics, calendar };
}, 120_000);
afterAll(async () => {
  await dbClient?.close();
});

async function monthView(deps: PublishingScheduleProjectionDeps, month: string) {
  const { calendar } = await buildPublishingScheduleProjection(deps, ctx, month);
  if (calendar.state !== 'ready') throw calendar.error;
  const html = renderToStaticMarkup(<ContentCalendarView viewModel={calendar.viewModel} />);
  const summary = html.match(/data-testid="calendar-month-summary"[^>]*>([^<]*)</)?.[1];
  if (!summary) throw Error('未读取到月历计数');
  const dates = calendar.viewModel.entries
    .filter((entry) => entry.status !== 'published')
    .map((entry) => entry.plannedDate);
  return { summary, dates };
}

it('按月统计排期时，次月首日只应出现在次月', async () => {
  const dec = await monthView(ports, '2026-12');
  const jan = await monthView(ports, '2027-01');
  expect(jan.dates).toEqual(['2027-01-01']);
  expect(jan.summary).toContain('排期 1 条');
  expect.soft(dec.summary).toContain('排期 1 条');
  expect(dec.dates).toEqual(['2026-12-31']);
});

it('同月有 501 条排期，不能只取第一批 500 条就显示完整结果', async () => {
  const page = await ports.calendar.listGroupCalendar(
    ctx,
    ctx.groupId,
    { from: '2026-12-01T00:00:00.000Z', to: '2026-12-31T23:59:59.999Z' },
    { limit: 500, offset: 0 },
  );
  expect(page.rows).toHaveLength(1);
  const rows = Array.from({ length: 501 }, (_, i) => ({
    ...page.rows[0]!,
    id: 'plan-' + i,
    projectId: 'project-' + i,
  }));
  const calendar = {
    ...ports.calendar,
    listGroupCalendar: async (...args: Parameters<typeof ports.calendar.listGroupCalendar>) => {
      const { limit, offset } = args[3];
      return { rows: rows.slice(offset, offset + limit), total: rows.length };
    },
  };
  const { dates, summary } = await monthView({ ...ports, calendar }, '2026-12');
  expect.soft(summary).toContain('排期 501 条');
  expect(dates).toHaveLength(rows.length);
});
