import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";

/**
 * T-1504 两端同机复测。所有行都是进程内合成数据。
 * before 和 check 均须在计时之外 await。只统计服务读及目录计数，不含页面绘制、输入延时、通信。
 */
const clock = "2026-01-01T00:00:00.000Z";
const ctx = { userId: "bench-user", requestId: "lookup", groupId: "bench-g1", accountId: null, source: "user" };
const radarSize = 5000;
const searchSize = 2000;
const vectorSize = 256;
const types = ["project", "knowledge", "asset", "video"];
const groups = ["projects", "knowledge", "assets", "videos"];

async function seed(client) {
  const vector = JSON.stringify(Array.from({ length: vectorSize }, (_, i) => (i % 11) / 100));
  await client.exec(`
    INSERT INTO account_groups(id,user_id,name,created_at,updated_at) VALUES
      ('bench-g1','bench-user','当前组','${clock}','${clock}'),
      ('bench-g2','bench-user','其他组','${clock}','${clock}');

    INSERT INTO intelligence_items(id,user_id,group_id,type,platform,canonical_url,canonical_url_hash,
      title,summary,author_name,published_at,captured_at,availability,created_at,updated_at)
    SELECT 'item'||lpad(i::text,7,'0'),'bench-user',CASE WHEN i=0 THEN 'bench-g2' ELSE 'bench-g1' END,
      'video','douyin','https://example.invalid/video/'||i,'hash'||i,
      '检索样本'||i||CASE WHEN i%100=0 THEN ' 罕见标题' ELSE '' END,repeat('摘要',30),
      CASE WHEN i%250=0 THEN 'PaPeR' ELSE '作者' END,
      CASE WHEN i%41=0 THEN null ELSE '${clock}' END,'${clock}',
      CASE WHEN i>${radarSize} THEN 'archived' ELSE 'available' END,'${clock}','${clock}'
    FROM generate_series(0,${radarSize + 1}) i;

    INSERT INTO intelligence_item_transcripts(item_id,user_id,group_id,status,text,updated_at)
    SELECT id,user_id,group_id,'done',CASE WHEN right(id,1)='0' THEN '　 ' ELSE repeat('转写',256) END,'${clock}'
    FROM intelligence_items;
    INSERT INTO intelligence_item_metric_snapshots(id,user_id,group_id,item_id,captured_at,like_count,collect_count,metric_source)
    SELECT id||'-'||j,user_id,group_id,id,'2026-01-0'||j||'T00:00:00.000Z',
      CASE WHEN j<3 THEN 99999 WHEN i=1 THEN 10000 WHEN i%7=0 THEN null ELSE i%97 END,
      CASE WHEN j<3 THEN 88888 WHEN i%11=0 THEN null ELSE ${radarSize + 1}-i END,'test'
    FROM (SELECT id,user_id,group_id,right(id,7)::int i FROM intelligence_items) r
    CROSS JOIN generate_series(1,3) j;

    INSERT INTO search_documents(id,user_id,group_id,entity_type,entity_id,title,body,search_text,indexed_at,embedding)
    SELECT 'd'||i,'bench-user','bench-g1',(ARRAY['project','knowledge','asset','video'])[(i%4)+1],
      'e'||lpad(i::text,5,'0'),title,body,lower(title||chr(10)||body),
      '2026-01-01T00:'||lpad((i/60)::text,2,'0')||':'||lpad((i%60)::text,2,'0')||'.000Z',
      '${vector}'::jsonb
    FROM (
      SELECT i,'检索样本 同名标题' title,CASE WHEN i%8=0 THEN 'legacy plain'
        ELSE json_build_object('excerpt',repeat('摘要',100)||CASE WHEN i%200=1 THEN '正文%_目标' ELSE '' END,
          'tags',ARRAY['标签',concat('分组',i%8)])::text END body
      FROM generate_series(1,${searchSize}) i
    ) d;
    INSERT INTO search_documents(id,user_id,group_id,entity_type,entity_id,title,body,search_text,indexed_at) VALUES
      ('outside','bench-user','bench-g2','knowledge','outside','其他组','','检索样本 正文%_目标','${clock}'),
      ('other','other-user','bench-g1','asset','other','其他用户','','检索样本 正文%_目标','${clock}'),
      ('wildcard','bench-user','bench-g1','knowledge','wildcard','字面查找','','正文XY目标','${clock}');
    ANALYZE intelligence_items;
    ANALYZE intelligence_item_transcripts;
    ANALYZE intelligence_item_metric_snapshots;
    ANALYZE search_documents;
  `);
}

function radarCases({ db, require }) {
  const { ENDPOINTS, requestListWithMeta } = require("@creatoros/contract");
  const { createIntelligenceService } = require("./src/modules/intelligence/intelligence.service.ts");
  const { createIntelligenceTransport } = require("./src/modules/intelligence/intelligence.transport.ts");
  const service = createIntelligenceService(db, {
    now: () => clock, nextId() { throw new Error("雷达列表不应写入"); },
  });
  const transport = createIntelligenceTransport(() => service);
  const rows = Array.from({ length: radarSize }, (_, index) => {
    const i = index + 1;
    return {
      i, id: "item" + String(i).padStart(7, "0"), extracted: i % 10 !== 0,
      likes: i === 1 ? 10000 : i % 7 === 0 ? null : i % 97,
      collects: i % 11 === 0 ? null : radarSize + 1 - i,
    };
  });

  // 参考答案直接由造数序号推算，生成和断言均不计时。
  const one = (id, patch, include = () => true) => {
    const query = { page: 1, pageSize: 100, sort: "published_desc", ...patch };
    const score = query.sort === "like_desc" ? (r) => r.likes ?? -1
      : query.sort === "collect_desc" ? (r) => r.collects ?? -1
      : (r) => r.i % 41 === 0 ? 0 : 1;
    const expected = rows.filter(include).sort((a, b) => score(b) - score(a) || b.i - a.i);
    const page = expected.slice((query.page - 1) * 100, query.page * 100);
    return {
      id: "radar_5000_" + id,
      run: async () => requestListWithMeta(transport, ENDPOINTS.listIntelligenceItems, { query }, ctx),
      check(value) {
        assert.equal(value.meta.total, expected.length);
        assert.equal(value.meta.page, query.page);
        assert.equal(value.meta.pageSize, query.pageSize);
        assert.equal(value.data.length, page.length);
        for (let index = 0; index < page.length; index++) {
          const row = value.data[index], want = page[index];
          assert.equal(row.item.id, want.id);
          assert.equal(row.item.groupId, ctx.groupId);
          assert.equal(row.sourceCount, 1);
          assert.equal(row.transcriptState, want.extracted ? "extracted" : "not_extracted");
          assert.equal(row.latestMetric.id, want.id + "-3");
          assert.equal(row.latestMetric.likeCount, want.likes);
          assert.equal(row.latestMetric.collectCount, want.collects);
        }
      },
    };
  };
  return [
    one("published_page1", {}),
    one("published_page2", { page: 2 }),
    one("all_han", { query: "检索样本" }),
    one("rare_han", { query: "罕见标题" }, (r) => r.i % 100 === 0),
    one("empty_han", { query: "完全不存在" }, () => false),
    one("empty_ascii", { query: "no-matching-title" }, () => false),
    one("mixed_case_author", { query: " paper " }, (r) => r.i % 250 === 0),
    one("likes_page1", { sort: "like_desc" }),
    one("extracted_collect_page2", { sort: "collect_desc", transcriptState: "extracted", page: 2 }, (r) => r.extracted),
  ];
}

function searchCases({ db, client, require, base }) {
  const { ENDPOINTS, createClient } = require("@creatoros/contract");
  const { createSearchService } = require("./src/modules/search/search.service.ts");
  const { createSearchRepository } = require("./src/modules/search/search.repository.ts");
  const { createSearchTransport } = require("./src/modules/search/search.transport.ts");
  const { createGlobalSearchQueryService } = require("./src/modules/query-services/query-services.service.ts");
  const { createQueryServicesTransport } = require("./src/modules/query-services/query-services.transport.ts");
  const deps = { ...ctx, now: () => clock, nextId: () => "fixed-history" };
  const repo = createSearchRepository(db, deps);
  const service = createSearchService(() => repo, deps);
  const api = createClient(ENDPOINTS, createQueryServicesTransport({
    search: createGlobalSearchQueryService({ search: service }),
  }), ctx);
  const panel = createClient(ENDPOINTS, createSearchTransport(() => service), ctx);
  const one = (id, q, type) => {
    const sparse = q === "正文%_目标";
    const hits = Array.from({ length: searchSize }, (_, i) => searchSize - i)
      .filter((i) => !sparse || i % 200 === 1);
    const grouped = types.map((_, index) => hits.filter((i) => i % 4 === index));
    let pageInfo;
    return {
      id: "search_2000_vec256_" + id,
      async before() { await client.exec("DELETE FROM search_history"); },
      async run() {
        const { pagination, facets: embedded, ...page } = await api.getGlobalSearch({ query: { q, type } });
        pageInfo = pagination;
        // 老页面首次挂载会独立取一次分面。新版同一查询直接使用已校验的内嵌分面。
        const facets = base ? await panel.getSearchFacets({ query: { q } }) : embedded;
        return { page, facets };
      },
      async check({ page, facets }) {
        if (!base) assert.deepEqual(pageInfo, { page: 1, pageSize: 20 });
        assert.equal(page.query, q);
        assert.equal(page.history.length, 1);
        assert.equal(page.history[0].query, q);
        assert.equal(facets.query, q);
        assert.equal(facets.tag.find((tag) => tag.value === "标签")?.count, sparse ? 10 : 1750);
        for (const [index, key] of groups.entries()) {
          const expected = grouped[index];
          assert.equal(page.resultTabs[index].count, expected.length);
          assert.equal(facets.entityType.find((t) => t.value === types[index])?.count ?? 0, expected.length);
          const cards = type && type !== types[index] ? [] : expected.slice(0, 20);
          assert.deepEqual(page[key].map((row) => row.id), cards.map((i) => "e" + String(i).padStart(5, "0")));
        }
        const history = await repo.listHistory(10);
        assert.equal(history.length, 1);
        assert.equal(history[0].resultCount, type ? grouped[types.indexOf(type)].length : hits.length);
      },
    };
  };
  return [
    one("all", "检索样本"),
    one("asset", "检索样本", "asset"),
    one("literal_body", "正文%_目标"),
  ];
}

function directoryCases({ base, root }) {
  const front = createRequire(join(root, "frontend", "package.json"));
  const { LIBRARY_TYPES, libraryDirectoryCounts, filterLibrary } = front("./src/features/knowledge/knowledge-library-data.ts");
  const one = (folderCount, withFilter) => {
    const folders = Array.from({ length: folderCount }, (_, i) => ({ id: "f" + i, name: "目录" + i }));
    const items = Array.from({ length: 10000 }, (_, i) => ({
      id: "k" + i, title: "检索样本 " + i, knowledgeType: LIBRARY_TYPES[i % LIBRARY_TYPES.length].value,
      folderId: i % 11 ? folders[i % folderCount].id : null,
      status: "active", assetId: null, createdAt: clock, updatedAt: clock,
    }));
    // 基线组件中分散的实际表达式，顺序与目录相同。新版用生产 helper 后按同序查表。
    const oldCounts = () => [
      items.length, items.filter((x) => !x.folderId).length,
      ...LIBRARY_TYPES.filter((t) => items.some((x) => x.knowledgeType === t.value))
        .map((t) => items.filter((x) => x.knowledgeType === t.value).length),
      ...folders.map((f) => items.filter((x) => x.folderId === f.id).length),
    ];
    const counts = base ? oldCounts : () => {
      const stats = libraryDirectoryCounts(items);
      return [
        items.length, stats.unfiled,
        ...LIBRARY_TYPES.filter((t) => stats.byType.has(t.value)).map((t) => stats.byType.get(t.value)),
        ...folders.map((f) => stats.byFolder.get(f.id) ?? 0),
      ];
    };
    const expected = oldCounts();
    return {
      id: "knowledge_10000_f" + folderCount + (withFilter ? "_counts_and_filter" : "_counts"),
      async run() {
        const directory = counts();
        if (!withFilter) return { directory };
        const rows = filterLibrary(items, { type: "all", folder: "all", q: "检索样本" });
        return { directory, total: rows.length, visible: rows.slice(0, 20) };
      },
      check(value) {
        assert.deepEqual(value.directory, expected);
        assert.equal(value.directory.slice(2, 2 + LIBRARY_TYPES.length).reduce((a, b) => a + b, 0), 10000);
        assert.equal(value.directory.slice(2 + LIBRARY_TYPES.length).reduce((a, b) => a + b, 0) + value.directory[1], 10000);
        if (withFilter) {
          assert.equal(value.total, items.length);
          assert.deepEqual(value.visible, items.slice(0, 20));
        }
      },
    };
  };
  return [one(100, false), one(500, false), one(500, true)];
}

export async function prepare({ base, require, root }) {
  assert.equal(typeof base, "boolean");
  const { createDb } = require("@creatoros/backend");
  const { db, client } = await createDb();
  try {
    await seed(client);
    const input = { base, require, root, db, client };
    return {
      cases: [...radarCases(input), ...searchCases(input), ...directoryCases(input)],
      close: async () => { await client.close(); },
    };
  } catch (error) {
    await client.close();
    throw error;
  }
}
