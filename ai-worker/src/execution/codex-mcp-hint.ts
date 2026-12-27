import { lstat } from "node:fs/promises";
import { isAbsolute, join, normalize } from "node:path";

// 仅供下一次启动提前禁用外部工具。没有授权、端点、项目配置或 RPC 对象。
type Hint = { file: string; stamp: string; names: readonly string[]; slowUntil?: number };
let last: Hint | undefined;
let generation = 0;

async function stamp(file: string) {
  try {
    const s = await lstat(file, { bigint: true });
    if (s.isFile() && s.ino) return [s.dev, s.ino, s.size, s.ctimeNs, s.mtimeNs].join("/");
  } catch { /* 可选的加速信息缺失，仍让 Codex 按原路径读取配置。 */ }
  return undefined;
}

const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

// 只从无提示启动的用户层学习。带参数后的 enabled 来源会变成 sessionFlags，
// 它不能证明服务来自用户层，必须另查每个服务的实际传输配置。
function fromUser(raw: unknown, file: string, names: readonly string[], disabled: boolean) {
  const origins = object(object(raw).origins);
  const user = (value: unknown) => {
    const source = object(object(value).name);
    return source.type === "user" && typeof source.file === "string" && normalize(source.file) === file;
  };
  if (!names.length || names.length > 64 || names.some(name =>
    !name || name.length > 128 || names.some(other => name.startsWith(other + ".")) ||
    !["command", "url"].some(key => user(origins[`mcp_servers.${name}.${key}`])))) return false;
  return Object.entries(origins).every(([key, value]) =>
    !(key === "mcp_servers" || key.startsWith("mcp_servers.")) || user(value) ||
    (disabled && object(object(value).name).type === "sessionFlags" &&
      names.some(name => key === `mcp_servers.${name}.enabled`)));
}

export async function beginCodexMcpHint(env: NodeJS.ProcessEnv) {
  const current = ++generation;
  const home = process.platform === "win32" ? env.USERPROFILE : env.HOME;
  const root = env.CODEX_HOME ?? (home && join(home, ".codex"));
  const file = root && isAbsolute(root) ? join(root, "config.toml") : undefined;
  const before = file && await stamp(file);
  const prior = last;
  // 只保留最近一次完成验证的结果。较早并发请求晚到时不能覆盖新配置。
  if (generation === current) last = undefined;
  if (!file || !before || generation !== current) return undefined;
  const names = prior?.file === file && prior.stamp === before ? prior.names : [];
  return {
    names,
    // 时间只决定能否尝试本机检测。用过即清除，须由本次成功读取重新确认。
    slow: names.length > 0 && (prior?.slowUntil ?? 0) > performance.now(),
    markSlow() {
      if (generation === current && last?.file === file && last.stamp === before)
        last.slowUntil = performance.now() + 5 * 60_000;
    },
    async matches(config: unknown, actual: readonly string[]) {
      return actual.length === names.length && names.every(name => actual.includes(name)) &&
        fromUser(config, file, names, true) && await stamp(file) === before;
    },
    async remember(discovery: unknown, effective: unknown, actual: readonly string[]) {
      if (generation !== current || !fromUser(discovery, file, actual, false) ||
          !fromUser(effective, file, actual, true) || await stamp(file) !== before) return;
      if (generation === current) last = { file, stamp: before, names: [...actual] };
    },
    retain() {
      if (generation === current && prior) last = { ...prior, slowUntil: undefined };
    },
  };
}
