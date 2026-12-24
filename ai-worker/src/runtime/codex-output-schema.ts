// SEMANTIC_BOUNDARY_ALLOW: 只验证原协议是否属于已覆盖的严格子集，不补字段、不修改必填性。
/** 超出子集（包括开放键、默认值、组合、引用）时，仍按原完整文本协议生成。 */
export function canConstrainCodexOutput(schema: unknown): schema is Record<string, unknown> {
  let fields = 0;
  let enumValues = 0;
  const object = (x: unknown): x is Record<string, unknown> =>
    x !== null && typeof x === "object" && !Array.isArray(x);
  function supported(node: unknown, depth: number): boolean {
    if (depth > 5 || !object(node)) return false;
    const keys = Object.keys(node);
    const only = (...allowed: string[]) => keys.every(key =>
      key === "type" || allowed.includes(key) ||
      (key === "description" && typeof node.description === "string") ||
      (depth === 1 && key === "$schema" &&
        (node.$schema === "http://json-schema.org/draft-07/schema#" ||
        node.$schema === "https://json-schema.org/draft/2020-12/schema")));
    // https://developers.openai.com/api/docs/guides/structured-outputs/
    // 只透传已支持的范围，不裁去模型无法表达的约束。
    const bounds = (min: string, max: string, count = false) => {
      const lo = node[min], hi = node[max];
      const valid = (n: unknown) => typeof n === "number" && Number.isFinite(n) &&
        (!count || (Number.isSafeInteger(n) && n >= 0));
      return (lo === undefined || valid(lo)) && (hi === undefined || valid(hi)) &&
        (typeof lo !== "number" || typeof hi !== "number" || lo <= hi);
    };
    switch (node.type) {
      case "object": {
        const {properties, required} = node;
        if (!only("properties", "required", "additionalProperties") ||
          node.additionalProperties !== false || !object(properties) || !Array.isArray(required)) return false;
        const names = Object.keys(properties);
        fields += names.length;
        return fields <= 100 && names.length > 0 && names.length === required.length &&
          new Set(required).size === names.length && names.every(name =>
            name.length > 0 && required.includes(name) && supported(properties[name], depth + 1));
      }
      case "array":
        return only("items","minItems","maxItems") && bounds("minItems","maxItems",true) &&
          supported(node.items, depth + 1);
      case "string":
        if (!Object.hasOwn(node, "enum"))
          return only("minLength","maxLength") && bounds("minLength","maxLength",true);
        if (!only("enum") || !Array.isArray(node.enum)) return false;
        enumValues += node.enum.length;
        return enumValues <= 100 && node.enum.length > 0 && new Set(node.enum).size === node.enum.length &&
          node.enum.every(value => typeof value === "string");
      case "number":
      case "integer":
        return only("minimum","maximum") && bounds("minimum","maximum");
      case "boolean":
        return only();
      default:
        return false;
    }
  }
  return object(schema) && schema.type === "object" && supported(schema, 1) &&
    JSON.stringify(schema).length <= 12_000;
}
