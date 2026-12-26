import assert from "node:assert/strict";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, symlinkSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("粗剪测试只核对服务端实际媒体根，不通过更改用户设置来隔离测试", () => {
  const route = readFileSync(new URL("../../../frontend/tests/e2e/t1062-group-native-rough.spec.ts", import.meta.url), "utf8");
  assert.equal(route.includes("settings.storage.put"), false);
  assert.match(route, /settings\.storage\.get/);
  assert.match(route, /assertIsolatedMedia\(dataRoot, storage\)/);
});

test("只接受本次临时库的媒体目录，拒绝旧库、目录链接和其他后端", async t => {
  const { assertIsolatedMedia } = await import("../../../frontend/tests/helpers/isolated-media.ts");
  const root = mkdtempSync(join(tmpdir(), "creatoros-playwright-"));
  t.after(() => rmdirSync(root));
  const media = join(root, "media");
  const data = { backend: "local", rootPath: media };
  assertIsolatedMedia(root, data);
  assert.equal(lstatSync(media, {throwIfNoEntry:false}), undefined);
  for (const wrong of [root, root + "-other", join(root, "media-old"), "~/CreatorOS/media", ""])
    assert.throws(() => assertIsolatedMedia(root, {...data, rootPath: wrong}), /媒体/);
  assert.throws(() => assertIsolatedMedia(root, {...data, backend:"s3"}), /媒体/);
  const other = mkdtempSync(join(tmpdir(), "creatoros-playwright-"));
  try {
    assert.throws(() => assertIsolatedMedia(other, data), /媒体/);
    symlinkSync(other, media, process.platform === "win32" ? "junction" : "dir");
    try {
      assert.throws(() => assertIsolatedMedia(root, data), /媒体/);
    } finally { unlinkSync(media); }
  } finally { rmdirSync(other); }
  mkdirSync(media);
  try { assertIsolatedMedia(root, data); } finally { rmdirSync(media); }
});
