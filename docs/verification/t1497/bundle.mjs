/** 仅对需要大量历史的控制实验打包 React 生产版，不替换被测页面、消息组件或传输。 */
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { readFile } from "node:fs/promises";
const front = resolve(import.meta.dirname, "../../../frontend");
const require = createRequire(resolve(front, "package.json"));
const { build } = createRequire(resolve(front, "../ai-worker/package.json"))(
  "esbuild",
);
const tailwind = require("@tailwindcss/postcss");
const postcss = createRequire(require.resolve("@tailwindcss/postcss"))(
  "postcss",
);
export async function bundle() {
  const src = await readFile(
    resolve(import.meta.dirname, "history.tsx"),
    "utf8",
  );
  const result = await build({
    absWorkingDir: front,
    tsconfig: "tsconfig.json",
    stdin: { contents: src, resolveDir: front, loader: "tsx" },
    write: false,
    outdir: "temp",
    platform: "browser",
    bundle: true,
    format: "iife",
    jsx: "automatic",
    minify: true,
    define: { "process.env.NODE_ENV": '"production"', "process.env": "{}" },
    loader: { ".module.css": "local-css" },
    plugins: [
      {
        name: "test-navigation",
        setup(b) {
          b.onResolve({ filter: /^next\/(navigation|link)$/ }, (args) => ({
            path: args.path,
            namespace: "nav",
          }));
          b.onLoad({ filter: /.*/, namespace: "nav" }, (args) => ({
            contents:
              args.path === "next/link"
                ? 'import React from "react";export default function Link({prefetch,scroll,replace,...props}){return React.createElement("a",props)}'
                : 'const router={push(){},replace(){},refresh(){},prefetch(){},back(){}};const params=new URLSearchParams("copilot=open");export const useRouter=()=>router,useSearchParams=()=>params,usePathname=()=>"/",useParams=()=>({});',
            resolveDir: front,
          }));
        },
      },
    ],
  });
  const cssFile = resolve(front, "src/app/globals.css");
  const css = await postcss([
    tailwind({ base: resolve(front, "src") }),
  ]).process(await readFile(cssFile, "utf8"), { from: cssFile });
  return {
    js: result.outputFiles.find((x) => x.path.endsWith(".js")).text,
    css:
      css.css +
      "\n" +
      (result.outputFiles.find((x) => x.path.endsWith(".css"))?.text ?? ""),
  };
}
