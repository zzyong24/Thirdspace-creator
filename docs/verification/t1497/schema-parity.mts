/** 只在隔离的本地基线与新版分别加载同名模块。检查快照的校验、归一化和容错提取。 */
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
const root = resolve(import.meta.dirname, "../../..");
const before = resolve(process.argv[2] ?? root);
assert.notEqual(before, root, "请传入独立的旧版目录");
async function load(base) {
  const from = (rel) =>
    import(pathToFileURL(resolve(base, "ai-worker/src", rel)).href);
  const reg = await from("prompt/registry.ts");
  reg.registerAllTemplates();
  const { applySchemaOverride } = await from("prompt/schema-bridge.ts");
  const { extractJsonObject } = await from("nodes/structured-node.ts");
  const templates = reg
    .listTemplates()
    .filter(({ id }) => reg.hasOutputSchema(id))
    .map(({ id }) => id)
    .sort();
  return {
    templates,
    exportSkillSchema: reg.exportSkillSchema,
    applySchemaOverride,
    extractJsonObject,
  };
}
const old = await load(before),
  current = await load(root);
assert.deepEqual(current.templates, old.templates);
const summary = {
  templates: current.templates.length,
  named: 0,
  accepted: 0,
  rejected: 0,
  shapes: 0,
  values: 0,
  malformed: 0,
};
function sample(s) {
  if (!s) return null;
  if (s.const !== undefined) return s.const;
  if (s.enum) return s.enum[0];
  if (s.anyOf || s.oneOf) return sample((s.anyOf ?? s.oneOf)[0]);
  switch (s.type) {
    case "object":
      return Object.fromEntries(
        Object.entries(s.properties ?? {}).map(([k, v]) => [k, sample(v)]),
      );
    case "array":
      return Array.from(
        { length: Math.min(8, Math.max(s.minItems ?? 1, 1)) },
        () => sample(s.items),
      );
    case "string":
      if (s.pattern) return "a";
      if (s.format === "uri") return "https://example.invalid/";
      return "字".repeat(Math.min(2000, s.minLength ?? 1));
    case "boolean":
      return true;
    case "integer":
    case "number":
      return s.minimum ?? s.maximum ?? 1;
    default:
      return null;
  }
}
for (const id of current.templates) {
  const snapshot = current.exportSkillSchema(id);
  assert.deepEqual(snapshot, old.exportSkillSchema(id), id);
  if (/"\$(?:id|anchor|dynamicAnchor)":/.test(JSON.stringify(snapshot)))
    summary.named++;
  const a = old.applySchemaOverride(structuredClone(snapshot)),
    b = current.applySchemaOverride(structuredClone(snapshot));
  const example = sample(snapshot);
  const variations = [
    example,
    { ...example, extra: "unknown" },
    {},
    [],
    null,
    1,
    "",
    false,
  ];
  for (const name of Object.keys(example ?? {})) {
    const row = { ...example };
    delete row[name];
    variations.push(row, { ...example, [name]: { bad: true } });
  }
  let any = false;
  for (const v of variations) {
    const pristine = structuredClone(v),
      v1 = a.normalize(v),
      v2 = b.normalize(v);
    assert.deepEqual(v, pristine, id);
    assert.deepEqual(v2, v1, id);
    for (const x of [v, v1]) {
      const original = a.validate(x);
      assert.deepEqual(b.validate(x), original, id);
      if (original.valid) {
        summary.accepted++;
        any = true;
      } else summary.rejected++;
    }
  }
  assert(any, "没有合规样本 " + id);
  summary.shapes++;
}
let seed = 1497;
function integer(n) {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed % n;
}
const parts = [
  "{",
  "}",
  ":",
  '{"',
  '"',
  "\n",
  "\\",
  '\\\"',
  "\t",
  "[",
  "]",
  " ",
  "文字",
  ",",
  "{}",
  "1",
  "~~~",
  "\u00a0",
  "🙂",
];
const noise = () =>
  Array.from({ length: integer(40) }, () => parts[integer(parts.length)]).join(
    "",
  );
for (let i = 0; i < 20000; i++) {
  const valid = JSON.stringify({
    示例: i,
    text: noise(),
    row: [{}, { "}": noise() }],
  });
  const text = noise() + (i % 2 ? valid : "") + noise();
  const target = i % 3 ? text : "```json\n" + text + "\n```";
  const a = old.extractJsonObject(target),
    b = current.extractJsonObject(target);
  assert.deepEqual(b, a);
  if (a === null) summary.malformed++;
  else summary.values++;
}
console.log(JSON.stringify(summary));
