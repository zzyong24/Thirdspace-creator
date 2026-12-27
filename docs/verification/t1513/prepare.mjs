// 仅在隔离副本生成两版 worker 和测试入口。不会登录、写用户配置或启动模型。
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [copy, original, wanted] = process.argv.slice(2);
assert(copy && original && ["gpt-6.1-sol", "gpt-6.1-terra"].includes(wanted));
const root = resolve(copy);
assert(basename(root) === "qa-run" && !existsSync(join(root, ".git")));
const worker = join(root, "ai-worker");
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const read = path => readFileSync(path, "utf8").replaceAll("\r\n", "\n");
const source = read(original);
assert.equal(sha(source), "da62000f7e038cc324e191f17c31ef1bc65e2991c34acc35f11134eefedf9b52");
const { build } = createRequire(join(worker, "package.json"))("esbuild");
const { piRuntimeInitializationPlugin } = await import(
  pathToFileURL(join(worker, "scripts/pi-runtime-bundle.mjs")).href
);
const fixtures = join(root, "docs/verification");
const bench = join(fixtures, "t1513");
mkdirSync(bench, { recursive: true });
function replace(text, from, to) {
  assert.equal(text.split(from).length, 2, "上游基准入口已变化");
  return text.replace(from, to);
}
const loopback = replace(read(join(fixtures, "t1497/loopback.mts")), "stream_max_retries=0",
  `stream_max_retries=0
[mcp_servers.first]
url="http://127.0.0.1:9/mcp"
[mcp_servers."my.test"]
url="http://127.0.0.1:9/mcp"`);
writeFileSync(join(bench, "loopback.mts"), loopback);

for (const label of ["base", "change"]) {
  let replaced = 0;
  const baseline = {
    name: "original-only",
    setup(b) {
      b.onLoad({ filter: /[\\/]codex-app-server\.ts$/ }, () => {
        replaced++;
        return { contents: source, loader: "ts" };
      });
    },
  };
  const outfile = join(worker, "dist", label, "execution-worker.cjs");
  await build({
    absWorkingDir: worker, entryPoints: [join(worker, "src/execution/worker-entry.ts")], outfile,
    plugins: [...(label === "base" ? [baseline] : []), piRuntimeInitializationPlugin()],
    bundle: true, platform: "node", target: "node24", format: "cjs", logLevel: "error",
    external: ["@openclaw/fs-safe", "mammoth", "pdf-parse", "@playwright/test", "jsdom", "@mozilla/readability", "@xenova/transformers"],
  });
  assert.equal(replaced, label === "base" ? 1 : 0);
  const bytes = readFileSync(outfile);
  assert.equal(bytes.includes("beginCodexMcpHint"), label === "change");
  console.log(label, bytes.length, sha(bytes));
  for (const scenario of ["native-turn", "through-chat"]) {
    let script = read(join(fixtures, "t1507/" + scenario + ".mts"));
    script = replace(script, "../t1497/loopback.mts", "./loopback.mts");
    script = replace(script, "ai-worker/dist/execution-worker.cjs", "ai-worker/dist/" + label + "/execution-worker.cjs");
    if (scenario === "native-turn") {
      script = replace(script, "--live-default", "--live-" + wanted);
      script = replace(script, "model = defaults[0].id;", `model = "${wanted}";
      if (!catalog.data.some(m => m.id === model))
        throw Object.assign(Error("未列出指定型号"), { code: "MODEL_NOT_LISTED" });`);
      script = replace(script, "executionCalls, aiMessages", "executionCalls, executionTasks, aiMessages");
      script = replace(script, "assert.equal(ledger.length, 1);", `assert.equal(ledger.length, 1);
    const [task] = await db.select().from(executionTasks).where(eq(executionTasks.id, rec.id));
    const facts = task.payload?.codexCalls?.[ledger[0].id]?.modelFacts;
    if (facts?.model !== model || facts?.modelProvider !== "openai")
      throw Object.assign(Error("实际模型无法确认"), { code: "MODEL_NOT_CONFIRMED" });`);
    }
    writeFileSync(join(bench, scenario + "-" + label + ".mts"), script);
  }
}
