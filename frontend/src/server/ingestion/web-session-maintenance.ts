/** 仅串行化相同网站的档案维护，避免移除后被迟到的迁移写回。正常池读取和版本校验独立进行。 */
export function createWebSessionMaintenance() {
  const tails = new Map<string, Promise<void>>();
  return async function withWebSessionMaintenance<T>(domain: string, run: () => Promise<T>): Promise<T> {
    const result = (tails.get(domain) ?? Promise.resolve()).then(run);
    // 错误只返回给当前调用方，不能阻塞后续清理。队列中不保存登录内容。
    const tail = result.then(() => {}, () => {});
    tails.set(domain, tail);
    try {
      return await result;
    } finally {
      if (tails.get(domain) === tail) tails.delete(domain);
    }
  };
}
