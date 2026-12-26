import { expect, it } from "vitest";
import { createDb, eq, searchDocuments } from "../index";
import { rebuildOwnedSearchIndex } from "./search-bootstrap";

const now = "2026-12-26T00:00:00.000Z";

it("启动只投影本用户当前修订，修订和正文不跨作品、用户或账号组，重建失败可恢复", async () => {
  const { db, client } = await createDb();
  try {
    await client.exec(`
      INSERT INTO account_groups(id,user_id,name,created_at,updated_at)
      VALUES ('g1','u','甲组','${now}','${now}'),('g2','u','乙组','${now}','${now}'),('gv','v','他人组','${now}','${now}');
      INSERT INTO projects(id,user_id,group_id,title,brief,creation_mode,status,current_stage,progress_pct,started_at,created_at,updated_at)
      VALUES ('p','u','g1','标题','简介','guided','active','script',58,'${now}','${now}','${now}');
      INSERT INTO knowledge_items(id,user_id,group_id,current_revision_id,title,created_at,updated_at)
      VALUES ('live','u','g1','r2','当前','${now}','${now}'),('other','u','g2','r4','他组','${now}','${now}'),
             ('cross','u','g1','r4','误指','${now}','${now}'),('legacy','u','g1','','旧库','${now}','${now}'),
             ('bad','u','g1','absent','悬空','${now}','${now}'),('foreign','v','gv','r8','他人','${now}','${now}');
      INSERT INTO knowledge_revisions(id,knowledge_item_id,revision_number,content,created_at)
      VALUES ('r1','live',1,'不应加载'||repeat('甲',100000),'${now}'),
             ('r2','live',2,repeat('乙',130)||'尾部ABC','${now}'),
             ('r3','live',3,'不应加载的后续稿','${now}'),('r4','other',1,'他组正文','${now}'),
             ('r5','cross',1,'不应加载的错指正文','${now}'),
             ('r7','legacy',2,'不应加载的较新正文','${now}'),('r6','legacy',1,'第一版','${now}'),
             ('r8','foreign',1,'不应加载的他人正文','${now}');
      INSERT INTO assets(id,user_id,group_id,account_id,asset_type,name,status,description,created_at,updated_at)
      VALUES ('asset','u',NULL,'a','image','图像','active','不应加载的素材说明','${now}','${now}'),
             ('trash','u','g1',NULL,'image','不应加载的回收素材','deleted','','${now}','${now}'),
             ('asset-v','v','gv',NULL,'image','不应加载的他人素材','active','','${now}','${now}');
      INSERT INTO publications(id,user_id,group_id,account_id,content_output_id,platform,account_reference,current_revision_id,created_at,updated_at)
      VALUES ('pub','u','g1','a','o1','douyin','甲','pr2','${now}','${now}'),
             ('other-pub','u','g2','b','o2','douyin','乙','pr3','${now}','${now}'),
             ('cross-pub','u','g1','a','o3','douyin','甲','pr3','${now}','${now}'),
             ('wrong-user','u','g1','a','o4','douyin','甲','pr4','${now}','${now}'),
             ('draft','u',NULL,'a','o5','douyin','甲',NULL,'${now}','${now}');
      INSERT INTO publication_revisions(id,user_id,publication_id,revision_number,title,description,created_at)
      VALUES ('pr1','u','pub',1,'不应加载的旧题','','${now}'),
             ('pr2','u','pub',2,'当前标题','不应加载的作品说明','${now}'),
             ('pr3','u','other-pub',1,'乙组标题','','${now}'),
             ('pr4','v','wrong-user',1,'不应加载的他人标题','','${now}');
    `);
    // 真实驱动只记录返回的列和行，核对旧正文从未进入 JS 投影。
    const query = client.query.bind(client);
    const sources: string[] = [];
    client.query = (async (...args: Parameters<typeof client.query>) => {
      const result = await query(...args);
      if (/^select /i.test(args[0])) sources.push(JSON.stringify(result.rows));
      return result;
    }) as typeof client.query;
    await rebuildOwnedSearchIndex(db, "u", () => now);
    client.query = query;
    const read = () => db.select().from(searchDocuments).where(eq(searchDocuments.userId, "u")).orderBy(searchDocuments.id);
    const first = await read();
    const rows = new Map(first.map(row => [row.entityId, row]));
    expect(first).toHaveLength(12);
    expect(rows.get("p")).toMatchObject({ groupId: "g1", searchText: "标题\n简介",
      body: JSON.stringify({ stage: "script", progressPct: 58, snippet: "简介" }) });
    expect(rows.get("asset")).toMatchObject({ accountId: "a", groupId: "grp_legacy_a", title: "图像" });
    expect.soft(rows.get("live")?.searchText === "当前\n" + "乙".repeat(130) + "尾部abc").toBe(true);
    expect.soft(JSON.parse(rows.get("live")!.body).excerpt).toBe("乙".repeat(120));
    expect.soft(rows.get("cross")?.searchText).toBe("误指");
    expect.soft(rows.get("bad")?.searchText).toBe("悬空");
    expect.soft(rows.get("legacy")?.searchText).toBe("旧库\n第一版");
    expect(rows.get("other")).toMatchObject({ groupId: "g2", searchText: "他组\n他组正文" });
    expect.soft(rows.get("pub")).toMatchObject({ groupId: "g1", accountId: "a", title: "当前标题" });
    expect.soft(rows.get("other-pub")).toMatchObject({ groupId: "g2", accountId: "b", title: "乙组标题" });
    for (const id of ["cross-pub", "wrong-user", "draft"]) expect.soft(rows.get(id)?.title).toBe("douyin 内容");
    expect(sources.length).toBeGreaterThan(0);
    expect(sources.length).toBeLessThanOrEqual(6);
    expect.soft(sources.some(rows => rows.includes("不应加载"))).toBe(false);
    await rebuildOwnedSearchIndex(db, "u", () => now);
    expect(await read()).toEqual(first);
    await client.exec("UPDATE knowledge_items SET current_revision_id='r3' WHERE id='live'");
    await expect(rebuildOwnedSearchIndex(db, "u", () => { throw new Error("初始化中断"); })).rejects.toThrow("初始化中断");
    expect(await read()).toEqual(first);
    await rebuildOwnedSearchIndex(db, "u", () => now);
    const latest = (await read()).find(row => row.entityId === "live");
    expect(latest?.searchText.endsWith("后续稿")).toBe(true);
  } finally {
    await client.close();
  }
});
