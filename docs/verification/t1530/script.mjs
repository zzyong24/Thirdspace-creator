// 构建和回执校验使用同一组合方式。只读入隔离客户端的自测模块。
import { readFileSync } from "node:fs";

const read = name => readFileSync(new URL(name, import.meta.url), "utf8");
export function nativeScript() {
  const modules = ["layout", "journey"].map(name => {
    const body = read(name + ".mjs").replace("export async function " + name + "(", "async function " + name + "(");
    return "const " + name + "=(()=>{\n" + body + "\nreturn " + name + ";})();";
  });
  return ["(()=>{", '"use strict";', ...modules, read("native.js"), "", "})();"].join("\n");
}
