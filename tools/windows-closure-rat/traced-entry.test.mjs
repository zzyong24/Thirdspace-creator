import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { selectTracedEntry, bundleAiEntry } from "./traced-entry.mjs";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "traced 入口 "));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test("Next 只追踪到清单的 sharp 不能覆盖本地转写真正加载的版本", (t) => {
  const root = fixture(t);
  const body = (entry) => join(root, entry);
  const keys = ["sharp@0.32.6", "sharp@0.34.5"];
  for (const entry of keys) {
    mkdirSync(body(entry));
    writeFileSync(
      join(body(entry), "package.json"),
      JSON.stringify({ name: "sharp", main: "lib/index.js" }),
    );
  }
  const parents = new Map([[keys[1], new Set(["next", "next-peer"])]]);
  mkdirSync(join(body(keys[0]), "lib"));
  writeFileSync(join(body(keys[0]), "lib/index.js"), "module.exports = 1");
  assert.equal(selectTracedEntry(keys, parents, body), keys[0]);
  mkdirSync(join(body(keys[1]), "lib"));
  writeFileSync(join(body(keys[1]), "lib/index.js"), "module.exports = 2");
  assert.equal(selectTracedEntry(keys, parents, body), keys[1]);
  assert.equal(selectTracedEntry(keys.slice().reverse(), new Map(), body), keys[1]);
  assert.equal(
    selectTracedEntry([keys[0]], parents, () => assert.fail("单版本无需查盘")),
    keys[0],
  );
});

test("同一 Next 产物引用两版 ai 时各自加载对应的传递依赖，搬走源码后仍可用", async (t) => {
  const root = fixture(t);
  for (const n of [4, 8]) {
    const src = join(root, "src", String(n), "node_modules", "ai");
    const leaf = join(src, "node_modules", "provider");
    mkdirSync(leaf, { recursive: true });
    writeFileSync(
      join(src, "package.json"),
      JSON.stringify({ name: "ai", type: "module", version: "7.0." + n, main: "./index.js" }),
    );
    writeFileSync(join(src, "index.js"), 'import provider from "provider";export {provider}');
    writeFileSync(
      join(leaf, "package.json"),
      JSON.stringify({ name: "provider", type: "commonjs", main: "./index.js" }),
    );
    writeFileSync(join(leaf, "index.js"), 'module.exports=require("path").basename("deps/' + n + '")*1');
    bundleAiEntry({
      repoRoot: resolve(import.meta.dirname, "../.."),
      source: src,
      destination: join(root, "vendor", "ai-" + n),
    });
  }
  rmSync(join(root, "src"), { recursive: true });
  for (const n of [4, 8]) {
    const entry = join(root, "vendor", "ai-" + n, "index.js");
    assert.equal((await import(pathToFileURL(entry))).provider, n);
  }
});
