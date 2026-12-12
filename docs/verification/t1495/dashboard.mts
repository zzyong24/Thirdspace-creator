// 通过现有服务落入全新的 PGlite，绝不接收已有数据目录。未传 --browser 时只使用内存。
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { ENDPOINTS, dashboardPage, type CollectionPageCommit } from '../../../contract/src/index.ts';
import { createDb } from '../../../backend/src/db.ts';
import { createIdentityRepository, ensureLocalUser } from '../../../backend/src/modules/identity/index.ts';
import {
  createAccountGroupService,
  createPlatformAccountService,
  createMembershipLockService,
} from '../../../backend/src/modules/platform-account/index.ts';
import { createPlatformCollectionService } from '../../../backend/src/modules/platform-collection/index.ts';
import { createProjectsService, createProjectRepository } from '../../../backend/src/modules/projects/index.ts';
import { createPublishingService } from '../../../backend/src/modules/publishing/index.ts';
import {
  createAnalyticsService,
  createAnalyticsRepository,
} from '../../../backend/src/modules/analytics/index.ts';
import {
  createArtifactsService,
  createArtifactsTransport,
} from '../../../backend/src/modules/artifacts/index.ts';
import { createQueryServicesTransport } from '../../../backend/src/modules/query-services/query-services.transport.ts';
import { createGroupWorkspaceApplication } from '../../../backend/src/application/queries/group-workspace.ts';
import { scopeGroupPublishingProjection } from '../../../frontend/src/features/publishing-center/publishing-group-scope.ts';

const dataDir = process.argv.includes('--browser') ? mkdtempSync(join(tmpdir(), 't1495-pglite-')) : undefined;
const { db, client } = await createDb({ dataDir });
let clock = '2026-11-01T00:00:00.000Z';
const now = () => clock,
  nextId = (name: string) => name + '-' + randomUUID(),
  deps = { db, now, nextId };
try {
  const user = await ensureLocalUser(createIdentityRepository(db, deps), deps);
  const owner = { userId: user.id, source: 'user' as const, requestId: 't1495-local' };
  const groups = createAccountGroupService(deps),
    accounts = createPlatformAccountService(deps);
  const group = await groups.create(owner, { name: '数据核对', idempotencyKey: 't1495-group' });
  const ctx = { ...owner, groupId: group.id };
  const platform = 'xiaohongshu' as const;
  const a = await accounts.createAccount(ctx, {
    platform,
    accountHandle: '审计样本',
    externalAccountId: 'audit-xhs',
  });
  const scoped = { ...ctx, accountId: a.id };
  const source = 'audit_fixture';
  const collection = createPlatformCollectionService({
    ...deps,
    readMembershipEvidence: groups.readMembershipEvidence,
    visibilitySourcePriority: { [source]: 100 },
    sourceAdapters: {
      xiaohongshu: (['bind', 'workCatalog', 'workMetrics', 'accountOverview'] as const).map((capability) => ({
        platform,
        capability,
        supported: true,
        authState: 'authorized',
        runtimeState: 'ready',
        reasonCode: null,
        lastVerifiedAt: now(),
      })),
    },
    metricDictionary: {
      xiaohongshu: {
        view_count: { metricKey: 'view_count', unit: 'count' },
        likes: { metricKey: 'like_count', unit: 'count' },
        followers: { metricKey: 'follower_count', unit: 'count' },
      },
    },
  });
  await db.transaction((tx) =>
    collection.commitVerifiedBinding(tx, ctx, {
      accountId: a.id,
      platform,
      platformIdentity: a.externalAccountId!,
      proofSource: source,
      scopes: ['workCatalog', 'workMetrics', 'accountOverview'],
      verifiedAt: now(),
      expiresAt: null,
    }),
  );
  const projects = createProjectsService(createProjectRepository(db), deps);
  const publishing = createPublishingService({
    ...deps,
    membership: createMembershipLockService(db),
    assertTargetAccount: (c, t) => accounts.assertOwnedAccount(c, t.accountId, t.platform),
    resolveOutputOwner: (c, id) => projects.getOutputOwnerSummary(c, id),
    listOutputIdsByProject: projects.listOutputIdsByProject,
  });
  const analytics = createAnalyticsService({
    repo: createAnalyticsRepository(db, deps),
    publishing: {
      resolvePublication: (c, id) => publishing.getPublication(c, id),
      listPublicationIdsByProject: publishing.listPublicationIdsByProject,
    },
  });
  let simulateOutage = false;
  let blockDashboard = true;
  const app = createGroupWorkspaceApplication({
    groups,
    projects,
    publishing,
    analytics,
    now,
    nativeReports: collection,
    collectedMetrics: {
      async readDashboardSummary(...args) {
        if (simulateOutage) throw new Error('仅在本次内存测试中模拟采集汇总读取失败');
        return collection.readDashboardSummary(...args);
      },
    },
    dashboard: {
      async getDashboard() {
        if (blockDashboard) throw Error('总览不应调用首页');
        // 单独验证组概览的趋势依赖。首页待办和推荐不参与此计算。
        return dashboardPage.parse({
          scenario: 'default',
          kind: 'dashboard',
          loading: false,
          error: null,
          scheduleReminderReadState: { state: 'ready', error: null },
          metrics: [],
          continueCreating: null,
          todos: [],
          trendingTopics: [],
          recentPublications: [],
          dataOverview: { metrics: [], trend: [] },
          suggestions: [],
          assistantPrompt: '',
        });
      },
    },
  });
  const transport = createQueryServicesTransport({ groupOverview: app } as Parameters<
    typeof createQueryServicesTransport
  >[0]);
  async function read(day: string) {
    const result = await transport.request(
      ENDPOINTS.getGroupWorkspace,
      { params: { groupId: group.id }, query: { platform, startDate: day, endDate: day }, body: undefined },
      ctx,
    );
    const w = ENDPOINTS.getGroupWorkspace.response.parse((result as { data: unknown }).data).workspace;
    return {
      day,
      works: w.collected?.catalogWorkCount,
      browses: w.browseViews,
      likes: w.platforms[0].likes,
      followers: w.followers,
      published: w.publicationCount,
      covered: w.collectedAccounts,
      latest: w.latestCapturedAt,
      coverage: w.coverage,
    };
  }
  async function commit(
    capability: 'workCatalog' | 'workMetrics' | 'accountOverview',
    works: CollectionPageCommit['works'],
    metrics: CollectionPageCommit['workMetrics'],
  ) {
    const run = await collection.start(scoped, {
      accountId: a.id,
      capability,
      clientRequestId: nextId('source'),
    });
    const { leaseExpiresAt, ...lease } = await collection.claim(run.attemptId, 'audit-local');
    await collection.commitPage({
      ...lease,
      capability,
      sourceSnapshotKey: nextId('snapshot'),
      scanPass: 1,
      pageIndex: 0,
      requestCursor: null,
      nextCursor: null,
      pageDigest: nextId('digest'),
      hasMore: false,
      observedAt: now(),
      platformReportedTotal: null,
      totalSource: null,
      totalObservedAt: null,
      terminalEvidence: { kind: 'platformHasMoreFalse', source, observedAt: now() },
      works,
      accountMetrics: capability === 'accountOverview' ? metrics : [],
      workMetrics: capability === 'workMetrics' ? metrics : [],
    });
    const result = await collection.status(scoped, a.id, run.attemptId);
    if (result.status !== 'complete') throw Error(result.status);
  }
  const metric = (externalWorkId: string | null, sourceField: string, value: number | null) => ({
    externalWorkId,
    sourceField,
    sourceUnit: 'count',
    value,
    availability: value == null ? ('sourceMissing' as const) : ('available' as const),
    window: { kind: 'lifetime' as const },
    source,
    capturedAt: now(),
    observedAt: now(),
  });
  clock = '2026-12-10T00:00:00.000Z';
  const day = '2026-12-04',
    publishedAt = day + 'T04:00:00.000Z',
    title = '导入作品与采集对账',
    externalId = 'same-note';
  const ingest = { ...scoped, source: 'ingestion' as const };
  const imported = await projects.ensureImportedProject(ingest, {
    platform,
    externalId,
    title,
    publishedAt,
    brief: title,
  });
  const pub = await publishing.createImportedPublication(ingest, imported.outputId, {
    platform,
    externalId,
    accountId: a.id,
    publishedAt,
    title,
    accountReference: a.accountHandle,
  });
  await analytics.appendSnapshot(ingest, {
    publicationId: pub.id,
    accountId: a.id,
    source,
    capturedAt: now(),
    rawMetrics: { views: 10, likes: 1 },
  });
  const before = await read(day);
  clock = '2026-12-11T00:00:00.000Z';
  const work = (externalId: string, date: string) => ({
    externalId,
    kind: 'video' as const,
    title: externalId,
    publishedAt: date + 'T04:00:00.000Z',
    visibility: { visibility: 'public' as const, source, observedAt: now() },
    source,
    observedAt: now(),
  });
  await commit(
    'workCatalog',
    [
      work(externalId, day),
      work('zero', '2026-12-05'),
      work('missing', '2026-12-06'),
      work('no-samples', '2026-12-07'),
    ],
    [],
  );
  await commit(
    'workMetrics',
    [],
    [
      metric(externalId, 'view_count', 90),
      metric(externalId, 'likes', 8),
      metric('zero', 'view_count', 0),
      metric('missing', 'view_count', null),
    ],
  );
  await commit('accountOverview', [], [metric(null, 'followers', 123)]);
  const facts = await collection.readDashboardSummary(ctx, {
    groupId: group.id,
    platform,
    startDate: day,
    endDate: day,
  });
  const linked = facts.works.some((w) => w.publicationId === pub.id || w.legacyPublicationId === pub.id);
  const after = await Promise.all([day, '2026-12-05', '2026-12-06', '2026-12-07', '2026-12-08'].map(read));
  simulateOutage = true;
  const outage = await read(day);
  simulateOutage = false;
  const recovered = await read(day);
  let editing,
    review,
    publishingTrend,
    fullOverviewBlockedByDashboard = false;
  try {
    await transport.request(
      ENDPOINTS.getGroupOverview,
      { params: { groupId: group.id }, query: { platform, startDate: day, endDate: day }, body: undefined },
      ctx,
    );
  } catch (error) {
    if (!(error instanceof Error && error.message === '总览不应调用首页')) throw error;
    fullOverviewBlockedByDashboard = true;
  }
  if (!dataDir) {
    // 两个编辑器从同一个 v1 打开。先保存甲的修改，再模拟乙提交基于旧版本的正文。
    const artifacts = createArtifactsService({
      ...deps,
      assertProjectOwned: (c, id) => projects.getProject(c, id),
      resolveOutputProjectId: (c, id) => projects.getProjectIdByOutput(c, id),
    });
    const draft = await artifacts.createArtifact(scoped, {
      projectId: imported.projectId,
      title: '稿件',
      artifactType: 'master_script',
      stage: 'script',
      initialContentText: '原稿',
    });
    const v1 = draft.currentVersionId!;
    const second = await artifacts.createVersion(scoped, draft.id, {
      expectedCurrentVersionId: v1,
      contentText: '甲先保存',
    });
    let checkedConflict = false;
    try {
      await artifacts.createVersion(scoped, draft.id, { expectedCurrentVersionId: v1, contentText: '乙的旧稿' });
    } catch (e) {
      if (!(e instanceof Error && e.message.includes('其他页面更新'))) throw e;
      checkedConflict = true;
    }
    const third = await artifacts.createVersion(scoped, draft.id, {
      contentText: '乙的旧稿',
      contentData: { html: '<p>乙的旧稿</p>', sections: [{ id: 'first', heading: '', body: '乙的旧稿' }] },
      changeSummary: '编辑脚本',
    });
    const versions = await artifacts.listVersions(scoped, draft.id);
    const current = (await artifacts.getArtifact(scoped, draft.id)).currentVersionId;
    await artifacts.restoreVersion(scoped, draft.id, v1);
    const restored = await artifacts.getArtifact(scoped, draft.id);
    const history = createArtifactsTransport(() => artifacts);
    const pages = await Promise.all(
      [1, 2].map(async (page) => {
        const rows = await history.request(
          ENDPOINTS.listArtifactVersions,
          { params: { artifactId: draft.id }, query: { page, pageSize: 1 }, body: undefined },
          scoped,
        );
        const versions = ENDPOINTS.listArtifactVersions.response.array().parse((rows as { data: unknown }).data);
        return { page, pageSize: 1, returned: versions.map((row) => row.versionNumber) };
      }),
    );
    editing = {
      checkedConflict,
      withoutCheckLatestIsStale: current === third.id,
      otherVersionPreserved: versions.some((v) => v.id === second.id),
      restoredVersion: versions.find((v) => v.id === restored.currentVersionId)?.versionNumber,
      versionCount: (await artifacts.listVersions(scoped, draft.id)).length,
      pages,
    };
    // 只在前面的看板结果全部读完后增加第二条发布，不影响双来源对账样本。
    const another = await projects.createOutput(scoped, imported.projectId, {
      title: '第二条作品',
      contentType: 'video',
    });
    const pubB = await publishing.createImportedPublication(ingest, another.id, {
      platform,
      externalId: 'review-b',
      accountId: a.id,
      publishedAt,
      title: '第二条作品',
      accountReference: a.accountHandle,
    });
    await analytics.appendSnapshot(ingest, {
      publicationId: pubB.id,
      accountId: a.id,
      source,
      capturedAt: '2026-12-09T00:00:00.000Z',
      rawMetrics: { views: 60 },
    });
    for (let i = 1; i <= 99; i++) {
      const capturedAt = new Date(Date.parse('2026-12-10T00:00:00.000Z') + i * 60000).toISOString();
      await analytics.appendSnapshot(ingest, {
        publicationId: pub.id,
        accountId: a.id,
        source,
        capturedAt,
        rawMetrics: { views: 40 },
      });
    }
    const first = await analytics.getProjectAnalytics(scoped, imported.projectId, 1, 100);
    const next = await analytics.getProjectAnalytics(scoped, imported.projectId, 2, 100);
    const latest = await analytics.listLatestSnapshotsByPublicationIds(scoped, [pub.id, pubB.id]);
    const views = (raw: unknown) =>
      raw && typeof raw === 'object' && 'views' in raw && typeof raw.views === 'number' ? raw.views : null;
    const summarize = (rows: typeof first.rows) => ({
      rows: rows.length,
      publications: new Set(rows.map((r) => r.publicationId)).size,
      firstReading: views(rows[0]?.rawMetrics),
    });
    review = {
      total: first.total,
      first: summarize(first.rows),
      next: summarize(next.rows),
      latest: latest.map((s) => views(s.rawMetrics)).sort((a, b) => Number(a) - Number(b)),
    };
    // 单独建组，只有一名成员和一条抖音视频。选择范围覆盖该组的全部采样与发布。
    blockDashboard = false;
    clock = '2026-12-01T00:00:00.000Z';
    const videoGroup = await groups.create(owner, { name: '发布中心趋势样本', idempotencyKey: 't1495-video' });
    const videoCtx = { ...owner, groupId: videoGroup.id };
    const videoAccount = await accounts.createAccount(videoCtx, {
      platform: 'douyin',
      accountHandle: '播放趋势样本',
      externalAccountId: 'audit-video',
    });
    const videoIngest = { ...videoCtx, accountId: videoAccount.id, source: 'ingestion' as const };
    clock = '2026-12-04T04:00:00.000Z';
    const video = {
      platform: 'douyin' as const,
      externalId: 'video-trend',
      publishedAt: clock,
      title: '发布趋势',
    };
    const output = await projects.ensureImportedProject(videoIngest, { ...video, brief: video.title });
    const publication = await publishing.createImportedPublication(videoIngest, output.outputId, {
      ...video,
      accountId: videoAccount.id,
      accountReference: videoAccount.accountHandle,
    });
    const cumulative = [0, 8, 9];
    for (const [index, views] of cumulative.entries()) {
      clock = '2026-12-0' + (4 + index) + 'T05:00:00.000Z';
      await analytics.appendSnapshot(videoIngest, {
        publicationId: publication.id,
        accountId: videoAccount.id,
        source,
        capturedAt: now(),
        rawMetrics: { views, _platform: 'douyin' },
      });
    }
    const daily = await analytics.getDailyPlayTrend(videoCtx, { publicationIds: [publication.id], days: 7 });
    const response = await transport.request(
      ENDPOINTS.getGroupOverview,
      {
        params: { groupId: videoGroup.id },
        query: { startDate: '2026-12-01', endDate: '2026-12-07' },
        body: undefined,
      },
      videoCtx,
    );
    const overview = ENDPOINTS.getGroupOverview.response.parse((response as { data: unknown }).data);
    // 仅提供发布中心组筛选实际读取的字段，单独测从真实服务到组筛选的趋势变化。
    const scopedProjection = scopeGroupPublishingProjection(
      {
        performance: {
          publications: [
            {
              id: publication.id,
              accountId: videoAccount.id,
              platform: 'douyin',
              status: 'published',
              publishedAt: video.publishedAt,
              metricKind: 'views',
              metricValue: 9,
            },
          ],
          trend: daily.map((item) => ({ label: item.day, value: item.plays })),
        },
        calendar: { state: 'error' },
      } as never,
      overview,
    );
    publishingTrend = {
      cumulative,
      daily,
      overviewTrend: overview.dataOverview.trend,
      scopedTrend: scopedProjection.performance.trend,
      publicationCount: scopedProjection.performance.publications.length,
      total: overview.workspace.videoViews,
    };
  }
  console.log(
    JSON.stringify(
      {
        before,
        linked,
        typed: facts.workMetrics.map((m) => [m.metricKey, m.value]),
        after,
        outage,
        recovered,
        fullOverviewBlockedByDashboard,
        editing,
        review,
        publishingTrend,
      },
      null,
      2,
    ),
  );
  if (dataDir)
    console.log(JSON.stringify({ dataDir, groupId: group.id, projectId: imported.projectId, accountId: a.id }));
} finally {
  await client.close();
}
