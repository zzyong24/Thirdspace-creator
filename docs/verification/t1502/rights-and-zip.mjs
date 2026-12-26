// 只作用于 app-service 新建的独立样本组，不读取或写入用户安装。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { crc32 as referenceCrc } from "node:zlib";
const [home, trial, run, part = "both"] = process.argv.slice(2);
assert.match(run, /^case\d{1,3}$/);
assert.match(trial, /^[\w-]+$/);
assert.equal(
  readFileSync(join(home, "isolated-creatoros-1502"), "utf8"),
  "CreatorOS paired test 1502\n",
);
const service = JSON.parse(readFileSync(join(home, trial + ".json")));
assert.equal(service.mode, "production");
const origin = "http://127.0.0.1:" + service.port;
const fixture = JSON.parse(readFileSync(join(home, "seed.json")));
assert.equal(fixture.groupName, "流程验收甲组");
assert.equal(fixture.assets, 26);
let count = 0;
const call = async (id, input = {}, group, deny = false) => {
  const response = await fetch(origin + "/api/v1/dispatch", {
    method: "POST",
    headers: { "content-type": "application/json", ...(group ? { "x-group-id": group } : {}) },
    body: JSON.stringify({ id, input }),
    signal: AbortSignal.timeout(120000),
  });
  const result = await response.json();
  count++;
  if (deny === 409) {
    assert.equal(response.status, 409, id + " 旧条件写入应冲突");
    assert.equal(result.error?.code, "ConflictError");
    return response.status;
  }
  if (deny) {
    assert.ok(
      [403, 404].includes(response.status) && result.error,
      "应拒绝 " + id + " " + response.status,
    );
    return response.status;
  }
  if (!response.ok || result.error)
    throw Error(
      id +
        " " +
        response.status +
        " " +
        result.error?.code +
        " " +
        String(result.error?.message).slice(0, 135),
    );
  return result.data;
};
const query = { page: 1, pageSize: 100 };
const groups = await call("accountGroups.list", { query });
assert.ok(groups.some((g) => g.id === fixture.group && g.name === fixture.groupName));
const newGroup = async (suffix) => {
  const name = "独立校验" + run + suffix;
  assert(!groups.some((g) => g.name === name), "需要全新的测试组");
  const group = await call("accountGroups.create", {
    body: { name, idempotencyKey: "qa-1502-" + run + "-" + suffix },
  });
  assert.equal(group.name, name);
  assert(!groups.some((g) => g.id === group.id));
  return group.id;
};
const localFile = (url) => {
  const link = new URL(url, origin);
  assert.ok(link.origin === origin && link.pathname.startsWith("/api/v1/blob/"));
  return link;
};
async function upload(group, index) {
  const data = Buffer.from("独立测试文件内容" + index + "。".repeat(index * 7), "utf8");
  const fileName = "样本" + index + ".txt",
    mimeType = "text/plain";
  const body = { fileName, mimeType, assetType: "document", fileSize: data.length };
  const { uploadId, uploadUrl } = await call("assets.uploads.create", { body }, group);
  const put = await fetch(localFile(uploadUrl), {
    method: "PUT",
    headers: { "content-type": mimeType },
    body: data,
  });
  assert(put.ok);
  await put.arrayBuffer();
  const { id } = await call(
    "assets.uploads.complete",
    { params: { uploadId }, body: { name: fileName } },
    group,
  );
  return { id, data, fileName };
}
async function video(group) {
  const { id: projectId } = await call(
    "projects.create",
    { body: { title: "校验项目" + run, brief: "本轮仅由自动检查生成测试稿件。" } },
    group,
  );
  const { id: outputId } = await call(
    "projects.outputs.create",
    {
      params: { projectId },
      body: {
        title: "人工成片" + run,
        contentType: "video",
        clientRequestId: "qa-output-" + run + "-" + group,
      },
    },
    group,
  );
  return { projectId, outputId };
}
function unpack(bytes) {
  const u16 = (pos) => bytes.readUInt16LE(pos),
    u32 = (pos) => bytes.readUInt32LE(pos);
  const end = bytes.length - 22,
    central = u32(end + 16),
    files = new Map();
  const decode = (b) => new TextDecoder("utf-8", { fatal: true }).decode(b);
  assert.equal(u32(end), 0x06054b50);
  assert.equal(u16(end + 10), u16(end + 8));
  assert.equal(central + u32(end + 12), end);
  let at = 0,
    c = central;
  for (let k = 0; k < u16(end + 10); k++) {
    assert.equal(u32(at), 0x04034b50);
    assert.equal(u32(c), 0x02014b50);
    assert.equal(u32(c + 42), at);
    assert.equal(u16(at + 8), 0);
    assert.equal(u16(c + 10), 0);
    assert.equal(u16(at + 6) & 0x800, 0x800);
    assert.equal(u16(c + 8) & 0x800, 0x800);
    const title = decode(bytes.subarray(at + 30, at + 30 + u16(at + 26)));
    assert.equal(title, decode(bytes.subarray(c + 46, c + 46 + u16(c + 28))));
    assert.ok(!files.has(title));
    const from = at + 30 + u16(at + 26) + u16(at + 28),
      size = u32(at + 18);
    for (const s of [u32(at + 22), u32(c + 20), u32(c + 24)]) assert.equal(s, size);
    const value = bytes.subarray(from, from + size);
    assert.equal(referenceCrc(value), u32(at + 14));
    assert.equal(u32(at + 14), u32(c + 16));
    files.set(title, value);
    at = from + size;
    c += 46 + u16(c + 28) + u16(c + 30) + u16(c + 32);
  }
  assert.equal(at, central);
  assert.equal(c, end);

  return files;
}
async function testZip() {
  const group = await newGroup("导出");
  const { projectId, outputId } = await video(group);
  const { id: productionId } = await call("outputs.production.get", { params: { outputId } }, group);
  const one = await upload(group, 1),
    two = await upload(group, 2);
  for (const asset of [one, two]) {
    const body = {
      projectId,
      contentOutputId: outputId,
      entityType: "asset",
      entityId: asset.id,
      stage: "production",
      role: "reference",
    };
    const first = await call("materialLinks.create", { body }, group);
    assert.equal((await call("materialLinks.create", { body }, group)).id, first.id);
  }
  const exportAndCheck = async (step, items, missingCount) => {
    const estimate = await call(
      "productions.exports.materials.estimate",
      { params: { projectId } },
      group,
    );
    assert.deepEqual(estimate, {
      fileCount: items.length,
      totalBytes: items.reduce((n, a) => n + a.data.length, 0),
      excludedCount: 0,
      missingCount,
    });
    const result = await call("productions.exports.materials", { params: { productionId } }, group);
    const download = await fetch(localFile(result.downloadUrl));
    assert.equal(download.status, 200);
    const bytes = Buffer.from(await download.arrayBuffer());
    const files = unpack(bytes);
    assert.equal(result.totalBytes, bytes.length);
    assert.equal(result.fileCount, files.size);
    assert(files.has("README-编导说明.md"));
    const manifest = files.get("manifest.txt").toString("utf8");
    const assets = Array.from(files.keys()).filter((name) => name.startsWith("素材/"));
    console.log(
      JSON.stringify({
        step,
        estimate,
        zipEntries: files.size,
        actualFiles: assets.length,
        bytes: bytes.length,
      }),
    );
    assert.deepEqual(assets.sort(), items.map((a) => "素材/" + a.fileName).sort());
    for (const item of items) assert.deepEqual(files.get("素材/" + item.fileName), item.data);
    if (missingCount) assert.match(manifest, /不存在或已删除/);
  };
  await exportAndCheck("初始", [one, two], 0);
  const params = { assetId: two.id };
  await call("assets.trash", { params }, group);
  try {
    await exportAndCheck("回收后", [one], 1);
  } finally {
    await call("assets.restore", { params }, group);
  }
  await exportAndCheck("还原后", [one, two], 0);
  await call("productions.exports.materials.estimate", { params: { projectId } }, fixture.other, true);
  await call("productions.exports.materials", { params: { productionId } }, fixture.other, true);

  // 只以合成文件作为身份样本验证导出事实与关联，不触发渲染、真实发布或外部上传。
  const { id: exportId } = await call(
    "productions.exports.create",
    { params: { productionId }, body: { format: "mp4", resolution: "1080p", aspectRatio: "16:9" } },
    group,
  );
  const complete = (resultAssetId) =>
    call("exports.complete", { params: { exportId }, body: { resultAssetId } }, group);
  const first = await complete(one.id);
  assert.equal(first.status, "ready");
  assert.equal(first.resultAssetId, one.id);
  assert.equal(first.primaryLinkNeedsCheck, undefined);
  const replay = await complete(two.id);
  assert.equal(replay.resultAssetId, one.id);
  assert.equal(replay.primaryLinkNeedsCheck, true);
  const read = () => call("outputs.get", { params: { outputId } }, group);
  assert.equal((await read()).primaryAssetId, one.id);
  const replace = (primaryAssetId, expectedPrimaryAssetId, deny) =>
    call(
      "outputs.patch",
      { params: { outputId }, body: { primaryAssetId, expectedPrimaryAssetId } },
      group,
      deny,
    );
  await replace(two.id, null, 409);
  assert.equal((await read()).primaryAssetId, one.id);
  await replace(null, one.id);
  await replace(two.id, null);
  await replace(two.id, null);
  assert.equal((await read()).primaryAssetId, two.id);
  console.log(
    JSON.stringify({ step: "导出重复完成及条件写入", keptOriginal: true, conflict: 409, filled: true }),
  );
}
async function testShare() {
  const a = await newGroup("原组"),
    b = await newGroup("目标");
  const { projectId, outputId } = await video(a);
  const { id: assetId } = await upload(a, 3);
  const tag = await call(
    "taxonomy.tags.create",
    { body: { name: "原组授权标签", kind: "asset-usage" } },
    a,
  );
  const entity = { entityType: "asset", entityId: assetId };
  const assign = { ...entity, tagIds: [tag.id] };
  await call("taxonomy.entityTags.assign", { body: assign }, a);
  await call("outputs.patch", { params: { outputId }, body: { primaryAssetId: assetId } }, a);
  const body = {
    fromGroupId: a,
    toGroupId: b,
    projectIds: [projectId],
    knowledgeIds: [],
    conversationIds: [],
  };
  const preview = await call("accountGroups.migration.preview", { body }, a);
  await call(
    "accountGroups.migration.apply",
    { body: { ...body, digest: preview.digest, idempotencyKey: "move-1502-" + run } },
    a,
  );
  const grant = (await call("groupResourceGrants.list", {}, b)).find(
    (x) => x.resourceType === "asset" && x.resourceId === assetId,
  );
  assert(grant);
  const gallery = async (group) =>
    call(
      "assets.gallery",
      { query: { q: tag.name, page: 1, pageSize: 24, projectList: "used" } },
      group,
    );
  const detail = await call("assets.get", { params: { assetId } }, b);
  const listed = await call("assets.list", { query }, b);
  const tags = await call("taxonomy.entityTags.listForEntity", { query: entity }, b);
  const page = await gallery(b);
  assert.equal(page.total, 1);
  for (const asset of [detail, listed[0], page.items[0]]) {
    assert.equal(asset.id, assetId);
    assert.equal(asset.tags[0].id, tag.id);
  }
  assert.deepEqual(
    tags.map((t) => t.id),
    [tag.id],
  );
  await call("taxonomy.entityTags.assign", { body: assign }, b, true);
  await call("taxonomy.entityTags.remove", { body: { ...entity, tagId: tag.id } }, b, true);
  await call("assets.get", { params: { assetId } }, fixture.other, true);
  assert.equal((await gallery(fixture.other)).total, 0);
  await call("outputs.patch", { params: { outputId }, body: { primaryAssetId: null } }, b);
  const params = { grantId: grant.id };
  const revoke = await call("groupResourceGrants.previewRevoke", { params }, a);
  assert(revoke.canRevoke);
  await call(
    "groupResourceGrants.revoke",
    {
      params,
      body: {
        digest: revoke.digest,
        expectedOriginVersion: revoke.originVersion,
        expectedTargetVersion: revoke.targetVersion,
      },
    },
    a,
  );
  await call("assets.get", { params: { assetId } }, b, true);
  assert.equal((await gallery(b)).total, 0);
  assert.equal((await gallery(a)).total, 1);
  assert.deepEqual(
    (await call("assets.list", { query }, b)).map((x) => x.id),
    [],
  );
  console.log(
    JSON.stringify({
      step: "真实迁移与撤权",
      shared: 1,
      revoked: 0,
      writeDenied: 2,
      unrelated: 0,
      owner: 1,
    }),
  );
}
assert(["both", "share", "zip"].includes(part));
if (part !== "share") await testZip();
if (part !== "zip") await testShare();
console.log("VERIFIED", part, count, service.platform);
