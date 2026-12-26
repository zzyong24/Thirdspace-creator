// 用 paired.mjs --name projectbench --size 100。A 为 03efbc8b3，B 为整合版。
// 真实 ProjectsPage 从未缓存的授权读取到服务器生成的列表行、分页与封面。
// 合成数据只写内存 PGlite。排期、会话获取、页面缓存、客户端组件与浏览器绘制不计入。
// 旧布局无进展、更新时间倒序、同名链接、第 4 个作品才有指标的语义差异只在结束时检查。
import { strict as assert } from "node:assert";
import { createRequire, registerHooks } from "node:module";
import { join } from "node:path";

const now = "2026-01-01T00:00:00.000Z";
const ctx = { userId: "u", groupId: "g", accountId: "a", source: "user", requestId: "projects" };
const projectId = n => "project-12345678-" + n;
const title = n => "case-" + n;
const privateId = "project-deadbeef-1";

// 直接加载各自源码和选择器，别名按 frontend/tsconfig.json 解析。
// 只在载入时替换框架边界。页面若尝试实际绘制子组件，立即报错。
function loadPages(root, transport) {
  const ui = createRequire(join(root, "frontend", "package.json"));
  const src = join(root, "frontend", "src");
  const resolve = specifier => ui.resolve(specifier.startsWith("@/") ? join(src, specifier.slice(2)) : specifier);
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      return next(specifier.startsWith("@/") ? resolve(specifier) : specifier, context);
    },
  });
  const saved = new Map();
  function replace(name, exports) {
    const id = resolve(name);
    saved.set(id, ui.cache[id]);
    ui.cache[id] = { loaded: true, exports };
  }
  try {
    const visual = new Proxy({}, { get: () => () => assert.fail("只测服务器生成的行，禁止渲染子组件") });
    for (const name of [
      "next/link", "@/components/state/page-state", "@/components/project/progress-bar",
      "@/components/resources/cover-thumb", "@/components/publishing/platform-icon",
      "@/features/projects/projects-toolbar", "@/features/projects/project-row-menu",
      "@/features/projects/project-schedule-control", "@/components/navigation/pagination",
      "@/app/(creator)/current-project-context", "@/app/(creator)/projects/[projectId]/stage-chat-wrapper",
      "@/features/draft-workbench/draft-chat-request",
    ]) replace(name, visual);
    replace("@/features/projects/projects-page.module.css", {});
    replace("server-only", {});
    replace("@/lib/session.server", { resolveSession: async () => ({ ctx }) });
    // 复用各版真实页面客户端和契约校验。禁用页面缓存，逐次观察实际读取量。
    replace("@/server/persistence-client", { compositeTransport: transport });
    replace("@/lib/page-read-cache.server", { withPageReadCache: reader => reader });
    const { createCachedPageClient, createServerClient } = ui("@/lib/contract-client.server");
    const { ProjectsPage } = ui("@/features/projects/projects-page");
    const { resolveProjectRoute } = ui("@/features/projects/project-route-data");
    const Layout = ui("@/app/(creator)/projects/[projectId]/layout").default;
    return { ProjectsPage, resolveProjectRoute, Layout,
      pageClient: createCachedPageClient(ctx), routeClient: createServerClient(ctx) };
  } finally {
    hooks.deregister();
    for (const [id, prior] of saved) {
      if (prior) ui.cache[id] = prior;
      else delete ui.cache[id];
    }
  }
}

// 正常样本的创建时间和更新时间同序。每项一个真实输出和发布版本，旧快照故意大于新快照。
async function seed(client, n) {
  await client.exec(`
    insert into account_groups(id,user_id,name,created_at,updated_at)
      values ('g','u','实验组','${now}','${now}'), ('other','u','对照组','${now}','${now}');
    insert into platform_accounts(id,user_id,platform,account_handle,created_at,updated_at)
      values ('a','u','douyin','实验账号','${now}','${now}');
    insert into account_group_memberships(id,user_id,group_id,platform_account_id,joined_at)
      values ('m','u','g','a','${now}');
    create temporary table samples as
      select i, to_char(timestamp '2026-01-01' + i*interval '1 second','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as stamp
      from generate_series(1,${n}) i;
    insert into projects(id,user_id,group_id,title,creation_mode,status,current_stage,started_at,created_at,updated_at)
      select 'project-12345678-'||i,'u','g','case-'||i,'freeform','active','research',stamp,stamp,stamp from samples;
    insert into projects(id,user_id,group_id,title,creation_mode,status,current_stage,started_at,created_at,updated_at)
      values ('${privateId}','u','other','不可见','freeform','active','research','${now}','${now}','${now}');
    insert into content_outputs(id,project_id,group_id,title,content_type,status,created_at,updated_at)
      select 'out-'||i,'project-12345678-'||i,'g','作品'||i,'video','published',stamp,stamp from samples;
    insert into assets(id,user_id,group_id,asset_type,name,status,created_at,updated_at)
      select 'cover-'||i,'u','g','image','封面'||i,'active',stamp,stamp from samples;
    insert into publications(id,user_id,group_id,account_id,content_output_id,platform,account_reference,
      status,current_revision_id,created_at,updated_at)
      select 'pub-'||i,'u','g','a','out-'||i,'douyin','实验账号','published','rev-'||i,stamp,stamp from samples;
    insert into publication_revisions(id,user_id,publication_id,title,cover_asset_id,created_at)
      select 'rev-'||i,'u','pub-'||i,'标题'||i,'cover-'||i,stamp from samples;
    insert into metric_snapshots(id,user_id,group_id,account_id,publication_id,captured_at,source,raw_metrics,created_at)
      select 'hist-'||i,'u','g','a','pub-'||i,'${now}','synthetic',jsonb_build_object('views',${n}+i),'${now}' from samples
      union all
      select 'snap-'||i,'u','g','a','pub-'||i,stamp,'synthetic',
        jsonb_build_object('views',${n}+1-i,'likes',i,'comments',0),stamp from samples;
    drop table samples;
  `);
}

function readRows(element) {
  const result = {};
  function visit(node) {
    if (Array.isArray(node)) return node.forEach(visit);
    const p = node?.props;
    if (!p) return;
    if (p.rows) result.rows = p.rows;
    if (p.tabs) result.tabs = p.tabs;
    if (p.hrefForPage) {
      result.page = p.currentPage;
      result.pages = p.totalPages;
      result.total = p.totalLabel;
      result.last = p.hrefForPage(p.totalPages);
    }
    visit(p.children);
  }
  visit(element);
  return result;
}

// 发布列表需验证作品归属，指标读取需验证发布归属。沿用组合根真实接口，不用固定延迟模拟。
function wire(require, db, base, stats) {
  const projectsRepo = require("./src/modules/projects/projects.repository.ts").createProjectRepository(db);
  const deps = { db, now: () => now, nextId: () => assert.fail("只读操作不应取号") };
  const projects = require("./src/modules/projects/projects.service.ts").createProjectsService(projectsRepo, deps);
  const publishing = require("./src/modules/publishing/publishing.service.ts").createPublishingService({
    ...deps, resolveOutputOwner: (c, id) => projects.getOutputOwnerSummary(c, id),
  });
  const analytics = require("./src/modules/analytics/analytics.service.ts").createAnalyticsService({
    repo: require("./src/modules/analytics/analytics.repository.ts").createAnalyticsRepository(db, deps),
    publishing: {
      resolvePublication: (c, id) => publishing.getPublication(c, id),
      listPublicationIdsByProject: (c, id) => publishing.listPublicationIdsByProject(c, id),
    },
  });
  const projectOps = require("./src/modules/projects/projects.transport.ts").createProjectsTransport(
    () => ({ service: projects, repo: projectsRepo }),
  );
  const publicationOps = require("./src/modules/publishing/publishing.transport.ts").createPublishingTransport(() => publishing);
  const analyticsOps = require("./src/modules/analytics/analytics.transport.ts").createAnalyticsTransport(() => analytics);
  const operations = new Map([
    ["projects.list", projectOps], ["projects.get", projectOps], ["projects.outputs.list", projectOps],
    ["outputs.publications.list", publicationOps], ["analytics.publications.get", analyticsOps],
  ]);
  const transport = {
    async request(endpoint, input, context) {
      const op = operations.get(endpoint.id);
      assert.ok(op, endpoint.id);
      assert.equal(context, ctx);
      const calls = stats().calls;
      calls[endpoint.id] = (calls[endpoint.id] ?? 0) + 1;
      if (calls["projects.list"] >= 5) throw Error("重复列表：诊断保护停止");
      return op.request(endpoint, input, context);
    },
  };
  const ports = { projects, publishing, analytics };
  const { readProjectListCoverIds } = require("./src/application/queries/project-list-covers.ts");
  const common = {
    groupId: ctx.groupId,
    resolveCoverIds: ids => readProjectListCoverIds(ctx, ids, ports),
  };
  if (!base) {
    const { readProjectListMetricFacts } = require("./src/application/queries/project-list.ts");
    common.resolveMetricFacts = ids => readProjectListMetricFacts(ctx, ids, ports);
  }
  return { transport, common };
}

export async function prepare({ root, require, base, size }) {
  const n = size ?? 100;
  assert.ok(Number.isSafeInteger(n) && n >= 3, "项目对照至少需要 3 个项目，用于更新时间与同名链接复核");
  const { createDb } = require("@creatoros/backend");
  const { db, client } = await createDb();
  try {
    await seed(client, n);
    let counters;
    const before = () => { counters = { calls: {}, sql: 0, rows: 0 }; };
    const stats = () => counters;
    const query = client.query.bind(client);
    client.query = async (...args) => {
      const result = await query(...args);
      counters.sql++;
      counters.rows += result.rows.length;
      return result;
    };
    before();
    const { transport, common } = wire(require, db, base, stats);
    const { ProjectsPage, resolveProjectRoute, Layout, pageClient, routeClient } = loadPages(root, transport);
    const page = async (sort, page) => readRows(await ProjectsPage({ ...common, client: pageClient, sort, page }));
    const route = id => resolveProjectRoute(id, routeClient);
    const last = Math.ceil(n / 10);
    const titleOrder = Array.from({ length: n }, (_, i) => i + 1).sort((a, b) => a === b ? 0 : title(a) < title(b) ? -1 : 1);
    function checkListReads(calls, reader) {
      // 整合前无总数时恰好满页需再探一次。端口提供真实总数后应只读一次。
      const withMeta = typeof reader.listProjectsWithMeta === "function";
      assert.equal(calls, !base && !withMeta && n === 100 ? 2 : 1);
    }
    function list(sort, index, name) {
      return {
        id: "projects-" + name + "-" + n, before, stats,
        run: () => page(sort, index),
        check(value) {
          const metrics = sort === "plays" || sort === "likes";
          assert.equal(value.page, index);
          assert.equal(value.pages, last);
          assert.equal(value.total, "共 " + n + " 个项目");
          assert.equal(value.tabs.find(t => t.id === "active").count, n);
          assert.equal(value.tabs.find(t => t.id === "all").count, n);
          const query = [];
          if (last > 1) query.push("page=" + last);
          if (sort !== "updated") query.push("sort=" + sort);
          assert.equal(value.last, "/projects" + (query.length ? "?" + query.join("&") : ""));
          const offset = (index - 1) * 10;
          assert.equal(value.rows.length, Math.min(10, n - offset));
          for (const [j, row] of value.rows.entries()) {
            const pos = offset + j;
            const i = sort === "title" ? titleOrder[pos] : sort === "plays" ? pos + 1 : n - pos;
            assert.equal(row.id, projectId(i));
            assert.equal(row.title, title(i));
            assert.equal(row.coverAssetId, "cover-" + i);
            assert.deepEqual(row.metrics, metrics ? { plays: n + 1 - i, likes: i, comments: 0 } : undefined);
          }
          checkListReads(counters.calls["projects.list"], pageClient);
          for (const op of ["projects.outputs.list", "outputs.publications.list", "analytics.publications.get"]) {
            assert.equal(counters.calls[op] ?? 0, metrics && base ? n : 0);
          }
        },
      };
    }
    const cases = [
      list("updated", 1, "updated-first"),
      list("updated", last, "updated-last"),
      list("title", 1, "sort-title"),
      list("plays", 1, "plays"),
      list("likes", 1, "likes"),
      {
        id: "projects-legacy-title-" + n, before, stats,
        run: () => route(title(n)),
        check(value) {
          assert.equal(value.id, projectId(n));
          assert.equal(value.title, title(n));
          assert.equal(counters.calls["projects.get"], 2);
          checkListReads(counters.calls["projects.list"], routeClient);
        },
      },
      {
        id: "projects-invalid-id-" + n, before, stats,
        async run() {
          try { return await route(privateId); }
          catch (error) {
            if (error?.code !== "OwnershipError") throw error;
            return { code: error.code };
          }
        },
        check(value) {
          assert.deepEqual(value, { code: "OwnershipError" });
          assert.equal(counters.calls["projects.get"], 1);
          assert.equal(counters.calls["projects.list"] ?? 0, base ? (n < 100 ? 1 : 2) : 0);
        },
      },
    ];
    async function verifyChanges() {
      before();
      const empty = await Layout({ children: null, params: Promise.resolve({ projectId: "missing-title" }) });
      assert.equal(empty.props.value, null);
      const requests = counters.calls["projects.list"];
      if (base && n >= 100) assert.equal(requests, 5);
      else checkListReads(requests, routeClient);
      await client.exec(`
        update projects set updated_at='2099-01-01T00:00:00.000Z', brief_detail='{"targetPlatforms":["douyin"]}'
          where id='${projectId(1)}';
        update projects set title='Same' where id in ('${projectId(2)}','${projectId(3)}');
      `);
      before();
      const first = (await page("updated", 1)).rows[0];
      assert.equal(first.id, projectId(base ? n : 1));
      if (!base) assert.deepEqual(first.platforms.map(p => p.id), ["douyin"]);
      before();
      if (base) assert.equal((await route("same")).id, projectId(2));
      else await assert.rejects(route("same"), e => {
        assert.equal(e.name, "AmbiguousProjectTitle");
        assert.deepEqual(e.choices.map(p => p.id), [projectId(2), projectId(3)]);
        return true;
      });
      // 第一个项目的唯一发布现在排在第 4 个作品，旧路径只取前 3 个。
      await client.exec(`
        insert into content_outputs(id,project_id,group_id,title,content_type,status,created_at,updated_at)
          select 'empty-'||i,'${projectId(1)}','g','无发布'||i,'video','drafting','${now}','${now}'
          from generate_series(1,3) i;
      `);
      before();
      const ranked = (await page("plays", 1)).rows[0];
      assert.equal(ranked.id, projectId(base ? 2 : 1));
      assert.equal(ranked.metrics.plays, base ? n - 1 : n);
      console.log("PROJECT_BEHAVIOR", JSON.stringify({
        variant: base ? "A" : "B", n, missingLayoutCalls: requests, stoppedByProbe: requests === 5,
        firstAfterUpdate: first.id, duplicateTitle: base ? "first" : "choice", fourthOutputLeader: ranked.id,
      }));
    }
    return { cases, async close() { try { await verifyChanges(); } finally { await client.close(); } } };
  } catch (error) {
    await client.close();
    throw error;
  }
}
