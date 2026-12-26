// 仅验收向导新建的隔离账号组。使用真实公开入口，素材先上传、挂标签，再下载核对字节。
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";

export async function prepareDelivery(call, group, seed) {
  const plannedDate = new Date(Date.now() + 8 * 36e5).toISOString().slice(0, 10);
  const entry = await call("group.calendar.entries.create", {
    params: { groupId: group },
    body: { projectId: seed.project, plannedDate, note: "首发计划" },
  });
  const canvas = await call("canvas.create", { body: { title: "沿河画布" } });
  assert.equal(entry.plannedDate, plannedDate);
  assert.equal(canvas.title, "沿河画布");
  const account = await call("accounts.create", {
    body: {
      platform: "douyin",
      accountHandle: "本地未绑定样本",
      idempotencyKey: "local-account-1502",
      followerBaseline: 0,
    },
  });
  const check = await call("accountGroups.get", { params: { groupId: group } });
  const member = check.members.find((m) => m.accountHandle === "本地未绑定样本");
  assert(member?.version && member.accountId === account.id);
  const { id: outputId } = await call("projects.outputs.create", {
    params: { projectId: seed.emptyProject },
    body: { contentType: "video", title: "河畔纪行成片", clientRequestId: "qa-published-1502" },
  });
  const publishedAt = new Date(Date.now() - 86400000).toISOString();
  const item = await call("outputs.publications.register", {
    params: { outputId },
    body: {
      platform: "douyin",
      accountId: member.accountId,
      expectedMembershipVersion: member.version,
      externalId: "isolated-local-1502",
      title: "河畔纪行",
      publishedAt,
    },
  });
  assert.equal(item.status, "published");
  // 排期和历史记录完成后最后更新第一项，确保项目列表真实顺序可核验。
  const params = { projectId: seed.project };
  await call("projects.patch", {
    params,
    body: { brief: "单独校验最近更新项目与目标平台，已有分镜不变。" },
  });
}

export async function prepareWorkflow(
  origin,
  { size = 26, groupName = "流程验收甲组", createGroup = false, subset = "all" } = {},
) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.ok(Number.isInteger(size) && size >= 26 && size <= 20000);
  const initial = Date.now();
  const counts = {};
  let group;
  async function call(id, input = {}) {
    const response = await fetch(origin + "/api/v1/dispatch", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(group ? { "x-group-id": group } : {}),
        ...(id === "outputs.publications.register" ? { "x-account-id": input.body.accountId } : {}),
      },
      body: JSON.stringify({ id, input }),
      signal: AbortSignal.timeout(120000),
    });
    const result = await response.json();
    if (!response.ok || result.error)
      throw Error(
        id +
          " " +
          response.status +
          " " +
          (result.error?.code ?? "") +
          " " +
          String(result.error?.message ?? "").slice(0, 150),
      );
    counts[id] = (counts[id] ?? 0) + 1;
    return result.data;
  }
  const query = { page: 1, pageSize: 100 };
  const groups = await call("accountGroups.list", { query });
  assert.ok(
    (groups.length === 0 && createGroup) || (groups.length === 1 && groups[0].name === groupName),
    "仅允许隔离账号组",
  );
  const main =
    groups[0] ||
    (await call("accountGroups.create", {
      body: { name: groupName, idempotencyKey: "isolated-a-1502" },
    }));
  group = main.id;
  assert.ok(group && main.name === groupName);
  const info = { group, groupName, counts };
  const suffix = (i) => String(i).padStart(5, "0");
  if (["all", "gallery"].includes(subset)) {
    assert.equal((await call("assets.list", { query })).length, 0, "需要新素材库");
    const mimeType = "text/plain";
    const upload = async (i) => {
      const fileName = "校验素材" + suffix(i) + ".txt",
        data = Buffer.from("样本" + suffix(i) + "\n" + "仅作本次独立验收。".repeat(6) + "\n");
      const { uploadUrl, uploadId } = await call("assets.uploads.create", {
        body: { fileName, mimeType, assetType: "document", fileSize: data.length },
      });
      const uri = new URL(uploadUrl, origin);
      assert.equal(uri.origin, origin);
      assert.ok(uri.pathname.startsWith("/api/v1/blob/"));
      const put = await fetch(uri, { method: "PUT", headers: { "content-type": mimeType }, body: data });
      assert.ok(put.ok, "上传状态 " + put.status);
      await put.arrayBuffer();
      const item = await call("assets.uploads.complete", {
        params: { uploadId },
        body: { name: fileName },
      });
      assert.equal(item.name, fileName);
      if (i === 1) {
        const params = { assetId: item.id };
        const tag = await call("taxonomy.tags.create", {
          body: { name: "孤峰_10%", kind: "asset-usage" },
        });
        await call("taxonomy.entityTags.assign", {
          body: { entityType: "asset", entityId: item.id, tagIds: [tag.id] },
        });
        const check = await call("assets.get", { params });
        assert.equal(check.tags[0].name, tag.name);
        const { url } = await call("assets.downloadUrl", { params });
        const link = new URL(url, origin);
        assert.equal(link.origin, origin);
        assert.ok(link.pathname.startsWith("/api/v1/blob/"));
        const downloaded = await fetch(link);
        assert.equal(downloaded.status, 200);
        assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), data);
        info.fileVerified = true;
      }
      return item.id;
    };
    for (let i = 1; i <= size; i++) {
      const id = await upload(i);
      if (i === 1) info.asset = id;
      if (i === size) info.last = id;
      if (i % 500 === 0) console.log("UPLOADED", i);
    }
    const cards = await call("assets.list", { query: { page: 1, pageSize: 24 } });
    assert.equal(cards.length, 24);
    assert.equal(cards[0].id, info.last);
    const hit = await call("assets.search", { query: { query: "校验素材00001", limit: 24 } });
    assert.equal(hit.items[0].id, info.asset);
    info.assets = size;
  }
  if (["all", "authoring"].includes(subset)) {
    const project = await call("projects.create", {
      body: { title: "青山纪行", brief: "用于验证更新后的稿件、素材与选中作品。" },
    });
    const other = await call("projects.create", {
      body: { title: "无素材的项目", brief: "用于验证空项目。" },
    });
    info.project = project.id;
    info.emptyProject = other.id;
    const params = { projectId: project.id };
    if (info.asset) {
      const body = {
        ...params,
        entityType: "asset",
        entityId: info.asset,
        stage: "script",
        role: "reference",
      };
      const link = await call("materialLinks.create", { body });
      assert.equal(link.entityId, info.asset);
    }
    const updated = await call("projects.patch", {
      params,
      body: {
        title: "青山纪行修订",
        briefDetail: { ...project.briefDetail, targetPlatforms: ["douyin"] },
      },
    });
    assert.equal(updated.title, "青山纪行修订");
    const read = await call("projects.get", { params });
    assert.equal(read.title, updated.title);
    assert.deepEqual(read.briefDetail.targetPlatforms, ["douyin"]);
    info.articles = [];
    for (const title of ["旅行手记甲", "旅行手记乙"]) {
      const article = await call("projects.outputs.create", {
        params,
        body: {
          title,
          contentType: "article",
          clientRequestId: "acceptance-article-" + info.articles.length,
        },
      });
      info.articles.push(article.id);
    }
    const all = await call("projects.outputs.list", { params });
    assert.deepEqual(
      all.filter((x) => x.contentType === "article").map((x) => x.title),
      ["旅行手记甲", "旅行手记乙"],
    );
  }
  if (["all", "discovery"].includes(subset)) {
    const folder = await call("knowledge.folders.create", { body: { name: "甲组资料夹" } });
    info.folder = folder.id;
    for (let k = 1; k <= 26; k++) {
      const title =
        k === 1 ? "all in 样本" : k === 2 ? "独立示例" : k === 3 ? "独角鲸样本" : "蓝鲸档案" + suffix(k);
      const content = "用于搜索的独立资料。" + (k === 3 ? "正文独有词极地冰花。" : "") + title + "。";
      const row = await call("knowledge.create", {
        body: { title, content, knowledgeType: "note", ...(k === 3 ? { folderId: info.folder } : {}) },
      });
      if (k === 3) info.item = row.id;
    }
    const backup = await call("accountGroups.create", {
      body: { name: "流程验收乙组", idempotencyKey: "isolated-b-1502" },
    });
    info.other = backup.id;
    assert.notEqual(backup.id, group);
    group = backup.id;
    await call("knowledge.create", {
      body: { title: "备用资料黄鹂", content: "切组后应当唯一显示的资料。", knowledgeType: "note" },
    });
    assert.equal((await call("knowledge.list", { query })).length, 1);
    assert.equal((await call("assets.list", { query })).length, 0);
    group = main.id;
    assert.equal((await call("knowledge.list", { query })).length, 26);
  }
  if (subset === "all") await prepareDelivery(call, main.id, info);
  info.durationMs = Date.now() - initial;
  return info;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [home, trial, size = "26", subset = "all"] = process.argv.slice(2);
  assert.equal(
    readFileSync(join(home, "isolated-creatoros-1502"), "utf8"),
    "CreatorOS paired test 1502\n",
  );
  const { port, mode } = JSON.parse(readFileSync(join(home, trial + ".json"), "utf8"));
  assert.equal(mode, "production");
  const destination = join(home, "seed.json");
  assert(!existsSync(destination));
  const info = await prepareWorkflow("http://127.0.0.1:" + port, {
    size: Number(size),
    createGroup: true,
    subset,
  });
  writeFileSync(destination, JSON.stringify(info), { flag: "wx", mode: 0o600 });
  console.log(
    JSON.stringify({
      ok: true,
      assets: info.assets,
      fileVerified: info.fileVerified,
      ms: info.durationMs,
      counts: info.counts,
    }),
  );
}
