// 仅限本机创建的临时数据库。SQL 验证兼容性，两个连接重叠写验证主成片保护。
import { strict as assert } from "node:assert";
import { fork } from "node:child_process";
import { once } from "node:events";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { setTimeout as pause } from "node:timers/promises";

const root = resolve(import.meta.dirname, "../../..");
const req = createRequire(join(root, "backend/package.json"));
async function run() {
  const { assertOwnedPostgresUrl, isOwnedPostgresDatabase } = req(
    "./src/test-fixtures/owned-postgres.ts",
  );
  const url = assertOwnedPostgresUrl(process.env.TEST_DATABASE_URL);
  assert(isOwnedPostgresDatabase(url.pathname.slice(1)));
  const { createRuntimeDb } = req("@creatoros/backend");
  const { ENDPOINTS, createClient } = req("@creatoros/contract");
  const { createAssetsService } = req("./src/modules/assets/assets.service.ts");
  const { createAssetRepository } = req("./src/modules/assets/assets.repository.ts");
  const { createAssetsTransport } = req("./src/modules/assets/assets.transport.ts");
  const { createMockObjectStorage } = req("./src/modules/assets/object-storage.ts");
  const { createProjectRepository } = req("./src/modules/projects/projects.repository.ts");
  const { createProjectsService } = req("./src/modules/projects/projects.service.ts");
  const { db, pool } = await createRuntimeDb({ connectionString: url.toString() });
  try {
    const scope = { userId: "qa", groupId: "qa1", requestId: "pg", source: "user" };
    let seq = 0;
    const deps = {
      now: () => new Date().toISOString(),
      nextId: (prefix) => prefix + "-qa" + ++seq,
    };
    const projects = createProjectsService(createProjectRepository(db), deps);
    const assets = createAssetsService(
      createAssetRepository(db, deps),
      async () => createMockObjectStorage({ nextKey: () => "test" }),
      deps,
    );
    const api = createClient(
      ENDPOINTS,
      createAssetsTransport(() => assets),
      scope,
    );
    const stamp = "2026-03-02T00:00:00.000Z";
    await pool.query(`insert into account_groups(id,user_id,name,created_at,updated_at)
    values ('qa1','qa','分组甲','${stamp}','${stamp}'),('qa2','qa','分组乙','${stamp}','${stamp}');
    insert into projects(id,user_id,group_id,title,brief,creation_mode,status,current_stage,started_at,created_at,updated_at)
    values ('p','qa','qa1','项目甲','','guided','active','production','${stamp}','${stamp}','${stamp}');
    insert into content_outputs(id,project_id,group_id,title,content_type,status,created_at,updated_at)
    values('o','p','qa1','成片','video','drafting','${stamp}','${stamp}');
    insert into assets(id,user_id,group_id,asset_type,name,description,created_at,updated_at)
      select id,'qa','qa1','document','封面 '||id,'稿件_10%','2026-01-01T00:00:00Z','${stamp}'
      from unnest(array['Z','a','A','齐','é','é']) id;
    insert into assets(id,user_id,group_id,asset_type,name,description,created_at,updated_at) values
    ('now','qa','qa1','video','当前','新稿','2026-02-01T00:00:00Z','${stamp}'),
    ('other','qa','qa2','video','别人','新稿','2026-03-01T00:00:00Z','${stamp}');
    update assets set current_file_id='f-'||id;
    insert into asset_files(id,asset_id,version_number,storage_key,mime_type,file_size,created_at)
    select current_file_id,id,1,current_file_id,'image/png',420,created_at from assets;
    insert into tags(id,user_id,name,created_at,updated_at)
    values('tag','qa','蓝色_20%','${stamp}','${stamp}');
    insert into entity_tags(id,user_id,tag_id,entity_type,entity_id,created_at)
    values('t','qa','tag','asset','a','${stamp}');`);
    const read = (q = "", page = 1) =>
      api.getAssetGallery({ query: { view: "all", projectList: "used", q, page, pageSize: 3 } });
    const ordered = ["Z", "a", "A", "齐", "é", "é"].sort(
      (a, b) => a.localeCompare(b) || (a < b ? -1 : a > b ? 1 : 0),
    );
    const rows = [];
    for (let i = 1; i <= 3; i++) {
      const page = await read("", i);
      assert.equal(page.total, 7);
      assert.equal(page.typeCounts.video, 1);
      rows.push(...page.items.map((r) => r.id));
    }
    assert.deepEqual(rows, ["now", ...ordered]);
    assert.equal((await read("_10%")).total, 6);
    assert.equal((await read("别人")).total, 0);
    assert.equal((await read("新稿")).total, 1);
    const tag = await read("蓝色_20%");
    assert.deepEqual(
      tag.items.map((r) => r.id),
      ["a"],
    );
    assert.equal(tag.items[0].tags[0].name, "蓝色_20%");
    assert.equal((await read("A 稿件")).total, 2);
    console.log("GALLERY_OK", rows.length, "PAGES", 3, "LITERAL_TAG", tag.total);

    const writer = await pool.connect();
    let result;
    try {
      await writer.query("begin");
      const {
        rows: [{ pid }],
      } = await writer.query("select pg_backend_pid() pid");
      await writer.query("update content_outputs set primary_asset_id='now' where id='o'");
      result = Promise.allSettled([
        projects.patchOutput(scope, "o", { expectedPrimaryAssetId: null, primaryAssetId: "a" }),
      ]);
      let waited = false;
      for (let i = 0; i < 200 && !waited; i++) {
        const check = await pool.query(
          "select 1 from pg_stat_activity where datname=current_database() and $1=any(pg_blocking_pids(pid))",
          [pid],
        );
        waited = check.rows.length > 0;
        if (!waited) await pause(15);
      }
      await writer.query("commit");
      assert(waited, "服务必须等待另一连接完成手动选择");
    } finally {
      await writer.query("rollback").catch(() => {});
      writer.release();
    }
    const [change] = await result;
    assert.equal(change.status, "rejected");
    assert.equal(change.reason.code, "ConflictError");
    const before = (await pool.query("select count(*) from project_activities")).rows[0].count;
    await Promise.all(
      [1, 2, 3].map(() =>
        projects.patchOutput(scope, "o", { expectedPrimaryAssetId: null, primaryAssetId: "now" }),
      ),
    );
    assert.equal(
      (await pool.query("select primary_asset_id from content_outputs where id='o'")).rows[0]
        .primary_asset_id,
      "now",
    );
    assert.equal(
      (await pool.query("select count(*) from project_activities")).rows[0].count,
      before,
    );
    console.log("LOCK_OK", change.reason.code, "SAME_VALUE_REPLAYS", 3, "NEW_ACTIVITIES", 0);
  } finally {
    await pool.end();
  }
}
if (process.argv[2] === "child") await run();
else {
  assert(process.argv[2]);
  const preload = join(root, "docs/verification/t1246/round-2/unit/owned-pg-runtime.cjs");
  const runtime = req(preload);
  const state = await runtime.start({
    workspace: root,
    evidenceRoot: resolve(process.argv[2]),
    signal: new AbortController().signal,
  });
  try {
    const sub = fork(import.meta.filename, ["child"], {
      cwd: join(root, "backend"),
      execArgv: ["--require", preload, "--import", "tsx"],
      env: { ...state.env, NODE_ENV: "test", TSX_DISABLE_CACHE: "1", T1246_OWNED_PG_PRELOAD: "1" },
    });
    const [code, signal] = await once(sub, "exit");
    assert.equal(signal, null);
    assert.equal(code, 0);
  } finally {
    await runtime.stop(state);
  }
}
