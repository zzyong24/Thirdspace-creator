import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { expect, it } from "vitest";
import { materializeNextExternalsWin } from "./build-sidecar.mjs";

function link(target, name) {
  mkdirSync(dirname(name), { recursive: true });
  symlinkSync(target, name, process.platform === "win32" ? "junction" : "dir");
}

it("复制后是普通目录的两个 Turbopack 别名，移走构建树仍解析各自的传递依赖", () => {
  const root = mkdtempSync(join(tmpdir(), "creatoros-ext-"));
  const src = join(root, "build"),
    srcPnpm = join(src, "node_modules", ".pnpm");
  const standaloneModules = join(src, "standalone", "frontend", ".next", "node_modules");
  const runtime = join(root, "install", "frontend");
  const modules = join(runtime, ".next", "node_modules");
  const alias = (n) => "@fixture/engine-" + String(n).repeat(16);
  function body(entry, name, text) {
    const folder = join(srcPnpm, entry, "node_modules", name);
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      join(folder, "package.json"),
      JSON.stringify({ name, version: entry.endsWith("2") ? "2.0.0" : "1.0.0", main: "index.js" }),
    );
    writeFileSync(join(folder, "index.js"), "module.exports=" + text);
    return folder;
  }
  try {
    for (const n of [1, 2]) {
      const engine = body("long_hash_" + n, "@fixture/engine", 'require("middle")');
      const middle = body("middle@" + n, "middle", 'require("@fixture/leaf")');
      const leaf = body("leaf@" + n, "@fixture/leaf", String(n));
      link(middle, join(engine, "..", "..", "middle"));
      link(leaf, join(middle, "..", "@fixture", "leaf"));
      link(engine, join(standaloneModules, alias(n)));
      if (n === 1) cpSync(engine, join(modules, alias(n)), { recursive: true });
      else link(engine, join(modules, alias(n)));
    }
    const req = createRequire(join(runtime, ".next", "server", "bootstrap.js"));
    expect(() => req(alias(1))).toThrow(/middle/);
    materializeNextExternalsWin({ srcPnpm, standaloneModules, runtime });
    rmSync(src, { recursive: true, force: true });
    for (const n of [1, 2]) {
      expect(lstatSync(join(modules, alias(n))).isSymbolicLink()).toBe(false);
      expect(req(alias(n))).toBe(n);
    }
    expect(existsSync(src)).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
