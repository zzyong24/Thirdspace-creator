import { copyFileSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative, resolve, isAbsolute } from "node:path";

// Next 对可选依赖有时只读取 package.json。例如 Next 的 sharp 0.34 仅有清单，
// 真正加载原生模块的 transformers 则用 0.32。不要让清单覆盖可执行版本。
export function selectTracedEntry(versions, dependedBy, body) {
  if (versions.length === 1) return versions[0];
  const executable = versions.filter((entry) =>
    readdirSync(body(entry)).some(
      (file) => file !== "package.json" && !/^(license|notice|readme)(\.|$)/i.test(file),
    ),
  );
  return (executable.length ? executable : versions)
    .slice()
    .sort((a, b) => (dependedBy.get(a)?.size ?? 0) - (dependedBy.get(b)?.size ?? 0) || a.localeCompare(b))
    .at(-1);
}

// 同一批 Next chunks 同时使用两个 AI SDK 版本。按各自 pnpm 链接打包其 JS 依赖，
// 让共享的 zod 沿用现有入口。这里不适用于需要动态原生依赖的包。
export function bundleAiEntry({ repoRoot, source, destination }) {
  const manifest = JSON.parse(readFileSync(join(source, "package.json"), "utf8"));
  const entry = resolve(source, manifest.main);
  const local = relative(source, entry);
  if (
    manifest.name !== "ai" ||
    manifest.type !== "module" ||
    isAbsolute(local) ||
    local.startsWith("..")
  ) {
    throw new Error("[closure-rat] AI SDK 入口与声明不符");
  }
  const { buildSync } = createRequire(import.meta.url)(
    resolve(repoRoot, "node_modules/.pnpm/node_modules/esbuild/lib/main.js"),
  );
  mkdirSync(destination, { recursive: true });
  copyFileSync(join(source, "package.json"), join(destination, "package.json"));
  buildSync({
    entryPoints: [entry],
    platform: "node",
    format: "esm",
    bundle: true,
    target: "node25",
    // 依赖里仍有 CommonJS 对 node:path 等内置模块的 require。
    banner: {
      js: 'import {createRequire as __creatorRequire} from "node:module"; const require = __creatorRequire(import.meta.url);',
    },
    external: ["zod"],
    outfile: join(destination, local),
    logLevel: "warning",
  });
}
