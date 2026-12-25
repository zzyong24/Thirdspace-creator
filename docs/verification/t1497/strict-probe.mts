/** 真实本地 app-server 仅发送合成的协议样例。另统计内置模板可用性，不对外请求。 */
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { once } from "node:events";
import { resolve } from "node:path";
import { mkdir } from "node:fs/promises";
import assert from "node:assert/strict";
import { isolate, respond } from "./loopback.mts";
import { createControlledCodexSession } from "../../../ai-worker/src/execution/codex-app-server.ts";
import { runCodexNativeTurn } from "../../../ai-worker/src/execution/codex-native-turn.ts";
import { applySchemaOverride } from "../../../ai-worker/src/prompt/schema-bridge.ts";
import { codexPrompt } from "../../../ai-worker/src/runtime/codex-provider.ts";
import {
  registerAllTemplates,
  hasOutputSchema,
  listTemplates,
  resolveOutputSchema,
  exportSkillSchema,
} from "../../../ai-worker/src/prompt/registry.ts";
import { canConstrainCodexOutput } from "../../../ai-worker/src/runtime/codex-output-schema.ts";
const workerRequire = createRequire(
  resolve(import.meta.dirname, "../../../ai-worker/package.json"),
);
const { asSchema } = workerRequire("ai");
registerAllTemplates();
const report = { native: [], frozen: [], all: 0, unsupported: [], other: 0 };
for (const { id } of listTemplates()) {
  if (!hasOutputSchema(id)) {
    report.other++;
    continue;
  }
  report.all++;
  try {
    const schema = await asSchema(resolveOutputSchema(id)).jsonSchema;
    if (canConstrainCodexOutput(schema)) report.native.push(id);
    if (canConstrainCodexOutput(exportSkillSchema(id))) report.frozen.push(id);
  } catch {
    report.unsupported.push(id);
  }
}
console.log(JSON.stringify({ templates: report }));
const schema = {
  type: "object",
  properties: { value: { type: "string" } },
  required: ["value"],
  additionalProperties: false,
};

// 每个路径都复用实际模板。产出内容是固定测试数据，无法由此证明供应商的生成质量。
const examples = {
  "copilot.assist": { reply: "第一段有效答复" },
  "graphic.card-brief": {
    imagePrompt: "晴天的窗边桌面上放着一盆绿植和一本翻开的书",
    altText: "窗边的书",
  },
  "topic.query-plan": { query: "素材整理", rationale: "测试" },
  "script.voiceover.compose": {
    centralClaim: "测试",
    audienceOldBelief: "示例",
    voiceover: "测试正文",
  },
  "calibration.score": {
    dimensions: [{ key: "测试维度", score: 4, reason: "示例说明" }],
  },
  "asset.classify": { tags: ["示例"], description: "模拟素材" },
};
const extra = process.argv.includes("--templates");
if (extra)
  assert.deepEqual(Object.keys(examples).sort(), [...report.native].sort());
let text = JSON.stringify({ value: "验证通过" });
const wire = [];
const server = createServer((req, res) => {
  if (req.url !== "/v1/responses") {
    res.writeHead(404);
    res.end();
    return;
  }
  let body = "";
  req.on("data", (b) => (body += b));
  req.on("end", () => {
    const q = JSON.parse(body);
    wire.push({
      model: q.model,
      bytes: Buffer.byteLength(body),
      format: q.text?.format ?? null,
      repeated: JSON.stringify(q.input).includes("additionalProperties"),
    });
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    respond(res, text, () => {});
  });
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const close = await isolate(server.address().port);
const cwd = resolve(process.env.CODEX_HOME!, "work");
await mkdir(cwd, { mode: 0o700 });
try {
  const signal = AbortSignal.timeout(extra ? 60_000 : 30_000);
  const session = await createControlledCodexSession(cwd, signal);
  try {
    const params = {
      rpc: session.rpc,
      mcpNames: session.mcpNames,
      cwd,
      signal,
      tools: [],
      model: "gpt-5.4",
      onThread: async () => {},
      onTurn: async () => {},
      onAdmission: async () => {},
      onTool: async () => {
        throw Error("意外工具");
      },
    };
    async function roundTrip(schema, value) {
      wire.length = 0;
      text = JSON.stringify(value);
      const compiled = codexPrompt(
        {
          prompt: [
            { role: "user", content: [{ type: "text", text: "输出验证结果" }] },
          ],
          responseFormat: { type: "json", schema },
        },
        true,
      );
      assert(compiled.strictOutput);
      // 回环 provider 不声明官方身份。先核对自动兼容，再显式探测进程能否原样传递 outputSchema。
      const compat = await runCodexNativeTurn({ ...params, ...compiled });
      assert.equal(compat.text, text);
      assert.equal(wire.length, 1);
      assert(!wire[0].format || wire[0].format?.type === "text");
      assert(wire[0].repeated);
      const strict = await runCodexNativeTurn({
        ...params,
        prompt: compiled.strictOutput.prompt,
        outputSchema: compiled.strictOutput.schema,
      });
      assert.equal(strict.text, text);
      assert.equal(wire.length, 2);
      assert.equal(wire[1].format?.type, "json_schema");
      assert.equal(wire[1].format?.strict, true);
      assert.deepEqual(wire[1].format.schema, schema);
      assert.equal(wire[1].repeated, false);
      assert.equal(compat.modelProvider, "loopback");
      assert.equal(strict.modelProvider, "loopback");
      return {
        compatProvider: compat.modelProvider,
        strictProvider: strict.modelProvider,
        wire,
      };
    }
    console.log(JSON.stringify(await roundTrip(schema, { value: "验证通过" })));
    if (extra) {
      const templates = [];
      for (const [id, value] of Object.entries(examples)) {
        const validator = asSchema(resolveOutputSchema(id));
        const original = await validator.jsonSchema;
        const check = await roundTrip(original, value);
        const local = await validator.validate(JSON.parse(text));
        assert(local.success, id);
        assert.deepEqual(local.value, value, id);
        assert.deepEqual(
          original,
          await asSchema(resolveOutputSchema(id)).jsonSchema,
          id,
        );
        templates.push({
          id,
          bytes: check.wire.map((r) => r.bytes),
          strict: check.wire[1].format.strict,
          repeated: check.wire.map((r) => r.repeated),
          local: local.success,
        });
      }
      // SDK 原协议采用 draft-07，注册表快照是 2020-12，分别按各自版本核对。
      const Ajv = workerRequire("ajv");
      const draft07 = new Ajv({ strict: false });
      const counterexamples = [];
      for (const [id, value] of [
        ["asset.classify", { tags: [], description: "" }],
        ["copilot.assist", { reply: "   " }],
      ]) {
        const validator = asSchema(resolveOutputSchema(id));
        const original = await validator.jsonSchema;
        assert.equal(
          original.$schema,
          "http://json-schema.org/draft-07/schema#",
        );
        const check = await roundTrip(original, value);
        const valid = draft07.compile(check.wire[1].format.schema)(value);
        const frozen = applySchemaOverride(exportSkillSchema(id)).validate(
          value,
        ).valid;
        const accepted = (await validator.validate(JSON.parse(text))).success;
        assert(valid && frozen && !accepted, id);
        counterexamples.push({
          id,
          jsonSchema: valid,
          frozen,
          local: accepted,
        });
      }
      console.log(JSON.stringify({ templates, counterexamples }));
    }
  } finally {
    await session.rpc.close();
  }
} finally {
  server.closeAllConnections();
  server.close();
  await close();
}
