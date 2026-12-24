/** 只连接回环地址。对旧版无限修复用独立观察上限停止，不能把它当成原有预算。 */
import { createServer } from "node:http";
import { once } from "node:events";
import assert from "node:assert/strict";
import { generateIntelligenceInWorker } from "../../../ai-worker/src/execution/intelligence-generation-worker.ts";
import { intelligenceTopicDecomposeSchema as schema } from "../../../ai-worker/src/prompt/templates/intelligence-topic-decompose.ts";
import {
  applySchemaOverride,
  exportZodToJsonSchema,
} from "../../../ai-worker/src/prompt/schema-bridge.ts";
import { extractJsonObject } from "../../../ai-worker/src/nodes/structured-node.ts";
const json = exportZodToJsonSchema(schema);
const good = {
  hook: "开头问题",
  structureSteps: ["描述场景", "提出问题"],
  coreClaims: ["依据一"],
  reusablePattern: "场景与问题",
  factRisks: [],
};
const bad = { ...good, structureSteps: [] };
const out = {
  ts: new Date().toISOString(),
  node: process.version,
  local: {},
  network: [],
};
function time(fn, n, repeat = 30) {
  for (let i = 0; i < 5; i++) fn();
  return Array.from({ length: repeat }, () => {
    const t = performance.now();
    for (let i = 0; i < n; i++) fn();
    return +((performance.now() - t) / n).toFixed(6);
  });
}
out.local.zodOk = time(() => assert(schema.safeParse(good).success), 500);
out.local.zodInvalid = time(() => assert(!schema.safeParse(bad).success), 200);
out.local.compileAndNormalize = time(() => {
  const check = applySchemaOverride(structuredClone(json));
  assert(check.validate(check.normalize(good)).valid);
}, 1);
out.local.badBraces4096 = time(
  () => assert.equal(extractJsonObject("{".repeat(4096)), null),
  1,
  12,
);
let current;
const server = createServer((req, res) => {
  const row = current;
  let bytes = 0;
  req.on("data", (chunk) => (bytes += chunk.length));
  req.on("end", () => {
    row.requests++;
    row.bytes += bytes;
    const value = row.mode === "format" ? "{invalid" : " ";
    const frame = (delta, finish_reason) =>
      "data: " +
      JSON.stringify({
        id: "local",
        object: "chat.completion.chunk",
        created: 1,
        model: "fixture",
        choices: [{ index: 0, delta, finish_reason }],
      }) +
      "\n\n";
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(
      frame({ content: value }, null) + frame({}, "stop") + "data: [DONE]\n\n",
    );
  });
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const spec = {
  apiFormat: "openai_chat",
  model: "fixture",
  token: "fixture",
  baseUrl: "http://127.0.0.1:" + server.address().port + "/v1",
};
try {
  for (const mode of ["format", "empty"])
    for (let i = 0; i < 6; i++) {
      const sid =
        mode === "format"
          ? "intelligence.topic-decompose"
          : "intelligence.topic-adapted-draft";
      const target = {
        generationMode: "strategy_backed",
        item: {
          title: "来源",
          platform: "douyin",
          canonicalUrl: "https://example.test/source",
        },
        transcript: { text: "样本" },
        ...(mode === "empty"
          ? {
              reusableDecomposition: good,
              reusableCandidate: { title: "已确认的选题" },
            }
          : {}),
      };
      const input = {
        kind: "model.structured",
        operationKey: "intelligence:local",
        capability: "topic.generate",
        skillId: sid,
        maxOutputTokens: 8192,
        facets: {
          mode: "topic_preview",
          target: JSON.stringify(target),
          continuousRecovery: "true",
        },
        skillSnapshot: {
          snapshotVersion: 1,
          userId: "u",
          accountId: "a",
          resolvedAt: "now",
          platformPolicyVersion: "1",
          platformPolicy: "候选",
          skills: [
            {
              skillId: sid,
              baseVersion: "1",
              overlayRevision: null,
              overlayVersion: null,
              effective: {
                methodSystem: "输出",
                template: "{{transcript}}",
                tools: [],
                requiredFacets: ["transcript"],
                contextRequirements: [],
                outputSchema: mode === "format" ? structuredClone(json) : null,
                completionPolicy: null,
                completionPolicyAdapter: null,
              },
            },
          ],
        },
      };
      const controller = new AbortController();
      const row = (current = {
        mode,
        warmup: i === 0,
        requests: 0,
        bytes: 0,
        settled: 0,
        saved: 0,
        reason: "",
      });
      const t = performance.now();
      try {
        await generateIntelligenceInWorker(
          input,
          spec,
          controller.signal,
          async (port, args) => {
            const callId = "call-" + (row.requests + 1);
            if (port === "reserveGenerationCall") {
              if (row.requests >= 10) {
                controller.abort(new Error("probe_limit"));
                controller.signal.throwIfAborted();
              }
              return { callId, status: "reserved" };
            }
            if (port === "startCall")
              return { callId: args.callId, status: "started" };
            if (port === "settleGenerationCall") {
              if (args.status === "settled") row.settled++;
              return {};
            }
            if (port === "saveGenerationResult") {
              row.saved++;
              return {};
            }
            throw Error("unexpected port " + port);
          },
        );
      } catch (e) {
        row.reason = controller.signal.aborted
          ? "probe_limit"
          : (e.errorCode ?? e.name);
      }
      row.ms = +(performance.now() - t).toFixed(3);
      out.network.push(row);
      assert.equal(row.saved, 0);
      assert.equal(row.requests, row.settled);
      assert(
        ["STRUCTURED_OUTPUT_INVALID", "probe_limit"].includes(row.reason),
        JSON.stringify(row),
      );
    }
  console.log(JSON.stringify(out));
} finally {
  server.closeAllConnections();
  server.close();
}
