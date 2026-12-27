import { isAbsolute, normalize } from "node:path";

// SEMANTIC_BOUNDARY_ALLOW: 只检查 0.159.3 的传输选项及其来源，不决定登录、模型或业务权限。
const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);
const record = (v: unknown): Record<string, unknown> => isRecord(v) ? v : {};

export function hasProxyEnvironment(env: NodeJS.ProcessEnv) {
  return env.CREATOROS_CODEX_PROXY_ENV !== undefined ||
    Object.keys(env).some(k => /^(?:https?|all|no)_proxy$/i.test(k) && env[k] !== undefined);
}

export function usesDefaultModelEndpoint(raw: unknown) {
  const config = record(record(raw).config);
  return config.openai_base_url == null && config.openaiBaseUrl == null &&
    !Object.hasOwn(record(config.model_providers), "openai") &&
    !Object.hasOwn(record(config.modelProviders), "openai");
}

/** 不能从『模型地址未覆盖』推断登录的工作区地址或代理策略。只认当前生效的官方配置。 */
export function matchesOfficialRoute(raw: unknown, direct: boolean) {
  const { config, origins } = record(raw);
  if (!isRecord(config) || !isRecord(config.features) || !isRecord(origins)) return false;
  const { features } = config;
  if ([config.model_providers, config.modelProviders, config.profiles].some(v => v != null && !isRecord(v)) ||
      !usesDefaultModelEndpoint(raw) ||
      [config.model_provider, config.modelProvider].some(v => v != null && v !== "openai") ||
      [config.chatgpt_base_url, config.chatgptBaseUrl].some(v => v != null &&
        v !== "https://chatgpt.com/backend-api" && v !== "https://chatgpt.com/backend-api/") ||
      config.profile != null || Object.keys(record(config.profiles)).length ||
      features.respect_system_proxy != null || origins["features.respect_system_proxy"] != null) return false;
  // MCP 来源已与本次用户文件核对。其他生效项也必须来自同一个文件或当前启动参数。
  let userFile: string | undefined;
  for (const value of Object.values(origins)) {
    const { type, file } = record(record(value).name);
    if (type === "sessionFlags") continue;
    if (type !== "user" || typeof file !== "string" || !isAbsolute(file)) return false;
    const path = normalize(file);
    if (userFile && userFile !== path) return false;
    userFile = path;
  }
  if (!userFile) return false;
  const flag = origins["features.system_proxy_fallback"];
  return direct
    ? features.system_proxy_fallback === false && record(record(flag).name).type === "sessionFlags"
    : features.system_proxy_fallback == null && flag == null;
}

/** 一次原生首读超过 5 秒才尝试。已加速的读取低于 4 秒就退出，避免临界值附近逐次开关。 */
export function slowPersonalRead(result: Record<string, unknown>, ms: number, direct: boolean) {
  const account = record(result.account);
  const route = record(result.workspaceRouting);
  return ms >= (direct ? 4000 : 5000) && result.requiresOpenaiAuth === true &&
    account.type === "chatgpt" && (account.email === null || typeof account.email === "string") &&
    ["free", "go", "plus", "pro", "prolite"].some(plan => account.planType === plan) &&
    route.backendOrigin === "https://chatgpt.com" && route.accountRoutingOverride === "NO_CONSTRAINT" &&
    typeof route.chatgptAccountId === "string" && route.chatgptAccountId.trim().length > 0;
}
