// SEMANTIC_BOUNDARY_ALLOW: 仅识别当前 HTTP 连接在收到响应之前的系统错误码。
// SDK 会把坏 JSON 和连接中断包装成同一句话，不能用供应商文案判断是否重试。
const connectionCodes = new Set([
  "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EPIPE", "EAI_AGAIN", "ENOTFOUND",
  "EHOSTUNREACH", "ENETDOWN", "ENETUNREACH",
  "UND_ERR_SOCKET", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT",
]);

// 只标记本进程新建的脱敏错误。弱引用不保留调用历史或请求参数，IPC 回放不能生成标记。
const disconnected = new WeakSet<Error>();

export function isPiConnectionFailure(error: unknown): boolean {
  return error instanceof Error && disconnected.has(error);
}

export function preservePiConnectionFailure(original: unknown, sanitized: Error): Error {
  if (isPiConnectionFailure(original)) disconnected.add(sanitized);
  return sanitized;
}

/** 一个流独占一个观察器。传输原样执行一次，响应的解析在观察范围外。 */
export function piStreamTransport(signal?: AbortSignal) {
  let calls = 0, failedBeforeHeaders = false;
  const request: typeof fetch = async (input, init) => {
    calls++;
    try {
      return await fetch(input, init);
    } catch (error) {
      const cause = error instanceof TypeError ? error.cause : undefined;
      failedBeforeHeaders = cause instanceof Error && "code" in cause &&
        typeof cause.code === "string" && connectionCodes.has(cause.code);
      throw error;
    }
  };
  return {
    request,
    mark(error: Error) {
      if (calls === 1 && failedBeforeHeaders && !signal?.aborted) disconnected.add(error);
    },
  };
}
