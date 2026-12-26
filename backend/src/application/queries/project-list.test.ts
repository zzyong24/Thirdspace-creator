import { expect, it, vi } from "vitest";
import type { RequestContext } from "@creatoros/contract";
import { readProjectListMetricFacts } from "./project-list";
import { createDb } from "../../db";
import { createProjectRepository, createProjectsService } from "../../modules/projects";
import { createPublishingService } from "../../modules/publishing";
import { createAnalyticsRepository, createAnalyticsService } from "../../modules/analytics";

const ctx: RequestContext = {
  userId: "u",
  accountId: "a",
  groupId: "g",
  source: "user",
  requestId: "project-list",
};
it("项目排序全量覆盖第4个作品和第11次发布，各端口批量读一次，过滤无关记录", async () => {
  const refs = Array.from({ length: 4 }, (_, i) => ({ projectId: "p", outputId: "o" + i }));
  const pubs = Array.from({ length: 11 }, (_, i) => ({
    contentOutputId: "o3",
    id: "pub" + i,
    platform: "wechatOfficial",
  }));
  const projects = {
    listOutputRefsByProjects: vi.fn().mockResolvedValue([...refs, { projectId: "q", outputId: "o4" }]),
  };
  const publishing = {
    listPublicationsByOutputIds: vi
      .fn()
      .mockResolvedValue([...pubs, { contentOutputId: "o4", id: "other" }]),
  };
  const analytics = {
    listLatestSnapshotsByPublicationIds: vi.fn().mockResolvedValue([
      { publicationId: "pub10", rawMetrics: { views: 0, plays: 99, unused: "x", likes: 12 } },
      { publicationId: "other", rawMetrics: { views: 100 } },
    ]),
  };
  const ports = { projects, publishing, analytics };
  expect(await readProjectListMetricFacts(ctx, [], ports)).toEqual([]);
  expect(await readProjectListMetricFacts(ctx, ["p"], ports)).toEqual([
    { projectId: "p", platform: "wechatOfficial", views: 0, plays: 99, likes: 12 },
  ]);
  expect(projects.listOutputRefsByProjects).toHaveBeenCalledExactlyOnceWith(ctx, ["p"]);
  expect(publishing.listPublicationsByOutputIds).toHaveBeenCalledExactlyOnceWith(
    ctx,
    refs.map((o) => o.outputId),
  );
  expect(analytics.listLatestSnapshotsByPublicationIds).toHaveBeenCalledExactlyOnceWith(
    ctx,
    pubs.map((p) => p.id),
  );
});

it("真实 PGlite 不超出 32767 个绑定参数，保留末批可读项目和跨组隔离", async () => {
  const { db, client } = await createDb();
  const now = "2026-12-26T00:00:00.000Z";
  const deps = {
    db,
    now: () => now,
    nextId: () => {
      throw Error("只读");
    },
  };
  const publishing = createPublishingService(deps);
  const projects = createProjectsService(createProjectRepository(db), deps);
  const analytics = createAnalyticsService({
    repo: createAnalyticsRepository(db, deps),
    publishing: {
      resolvePublication: (c, id) => publishing.getPublication(c, id),
      listPublicationIdsByProject: publishing.listPublicationIdsByProject,
    },
  });
  try {
    await client.exec(`
      insert into account_groups(id,user_id,name,created_at,updated_at)
        values ('g','u','甲','${now}','${now}'),('another','u','乙','${now}','${now}');
      insert into platform_accounts(id,user_id,platform,account_handle,created_at,updated_at)
        values ('a','u','douyin','甲号','${now}','${now}'),('b','u','douyin','乙号','${now}','${now}');
      insert into account_group_memberships(id,user_id,group_id,platform_account_id,joined_at)
        values ('ma','u','g','a','${now}'),('mb','u','another','b','${now}');
      insert into projects(id,user_id,group_id,account_id,title,creation_mode,status,current_stage,started_at,created_at,updated_at)
        values ('last','u','g',null,'末位','free','active','script','${now}','${now}','${now}'),
               ('other','u','another',null,'异组','free','active','script','${now}','${now}','${now}');
      insert into content_outputs(id,project_id,title,content_type,status,created_at,updated_at)
        select 'o-'||id,id,title,'video','published','${now}','${now}' from projects;
      insert into publications(id,user_id,group_id,account_id,content_output_id,platform,account_reference,status,created_at,updated_at)
        select 'pub-'||id,'u',group_id,case id when 'last' then 'a' else 'b' end,'o-'||id,'douyin',title,'published','${now}','${now}' from projects;
      insert into metric_snapshots(id,user_id,group_id,account_id,publication_id,captured_at,source,raw_metrics,created_at)
        select 'metric-'||id,'u',group_id,account_id,id,'${now}','test','{"views":0,"likes":7}','${now}' from publications;
    `);
    const counts: number[] = [];
    const run = client.query.bind(client);
    client.query = (async (...args: Parameters<typeof client.query>) => {
      const count = args[1]?.length ?? 0;
      // 阻止回归在驱动内造成不可恢复的协议错误，正确路径上的每条 SQL 仍交给真实驱动。
      if (count > 32767) throw Error("超过 PGlite 绑定参数上限");
      counts.push(count);
      return run(...args);
    }) as typeof client.query;
    const ids = Array.from({ length: 32765 }, (_, i) => "p-" + i);
    for (const n of [20000, 32765]) {
      counts.length = 0;
      const rows = await readProjectListMetricFacts(ctx, [...ids.slice(0, n), "other", "last", "last"], {
        projects,
        publishing,
        analytics,
      });
      expect(rows).toMatchObject([{ projectId: "last", platform: "douyin", views: 0, likes: 7 }]);
      expect(counts).toHaveLength(n === 20000 ? 3 : 4);
    }
    counts.length = 0;
    expect(
      await readProjectListMetricFacts({ ...ctx, groupId: null }, ids, {
        projects,
        publishing,
        analytics,
      }),
    ).toEqual([]);
    expect(counts).toEqual([32767, 4]);
  } finally {
    await client.close();
  }
}, 30000);

it("一项目数万作品与发布逐批串行读取，重复 ID 不重复计数，最新快照全局次序与单查询相同", async () => {
  const size = 32768;
  // PGlite 的 C 排序将非 BMP 字符放在全角字符之后，边界处不能改为 UTF-16 码元序。
  const ids = [
    "😭",
    "😀",
    "𐍞",
    "𐌞",
    "Ｚ",
    "Ｙ",
    ...Array.from({ length: size - 6 }, (_, i) => String(size - 6 - i).padStart(5, "0")),
  ];
  const rank = new Map(ids.map((id, i) => [id, size - i]));
  let pending = 0,
    peak = 0;
  async function read<T>(scope: RequestContext, batch: readonly string[], select: (id: string) => T) {
    expect(scope).toBe(ctx);
    peak = Math.max(++pending, peak);
    await Promise.resolve();
    pending--;
    return batch.map(select);
  }
  const projects = {
    listOutputRefsByProjects: vi.fn(async () =>
      [...ids, ids[0]!].map((outputId) => ({ projectId: "p", outputId })),
    ),
  };
  const publishing = {
    listPublicationsByOutputIds: vi.fn((scope: RequestContext, batch: readonly string[]) =>
      read(scope, batch, (id) => ({ id, contentOutputId: id, platform: "douyin" })),
    ),
  };
  const analytics = {
    listLatestSnapshotsByPublicationIds: vi.fn((scope: RequestContext, batch: readonly string[]) =>
      read(
        scope,
        [...batch].sort((a, b) => rank.get(a)! - rank.get(b)!),
        (publicationId) => ({ publicationId, rawMetrics: { likes: rank.get(publicationId) } }),
      ),
    ),
  };
  const ports = { projects, publishing, analytics } as unknown as Parameters<
    typeof readProjectListMetricFacts
  >[2];
  const rows = await readProjectListMetricFacts(ctx, ["p", "p"], ports);
  expect(projects.listOutputRefsByProjects).toHaveBeenCalledExactlyOnceWith(ctx, ["p"]);
  expect(publishing.listPublicationsByOutputIds).toHaveBeenCalledTimes(2);
  expect(analytics.listLatestSnapshotsByPublicationIds).toHaveBeenCalledTimes(2);
  expect(peak).toBe(1);
  expect(rows).toHaveLength(size);
  expect(rows.every((row, i) => row.likes === i + 1 && row.projectId === "p")).toBe(true);
});

it("后续批次拒绝访问时终止读取，不返回前批的局部结果", async () => {
  const projects = {
    listOutputRefsByProjects: vi
      .fn()
      .mockResolvedValueOnce([{ projectId: "p0", outputId: "o" }])
      .mockRejectedValueOnce(new Error("OWNERSHIP")),
  };
  const publishing = { listPublicationsByOutputIds: vi.fn().mockResolvedValue([]) };
  const analytics = { listLatestSnapshotsByPublicationIds: vi.fn() };
  const ids = Array.from({ length: 65530 }, (_, i) => "p" + i);
  await expect(
    readProjectListMetricFacts(ctx, ids, { projects, publishing, analytics }),
  ).rejects.toThrow("OWNERSHIP");
  expect(projects.listOutputRefsByProjects).toHaveBeenCalledTimes(2);
  expect(publishing.listPublicationsByOutputIds).not.toHaveBeenCalled();
});
