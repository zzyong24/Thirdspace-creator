import { executionTimeoutMs, remainingDeadlineMs } from "@creatoros/contract/timeout-policy";

/**
 * 只结束观察。用于独立读取、未交付上下文的注入以及已有独立归属的关窗。
 * 不能据此认定写入已撤销、浏览器已经退出或释放仍在使用的目录。
 */
export async function waitForBrowserStep<T>(
  run: () => Promise<T>,
  options: {signal?: AbortSignal; deadlineAt?: number} = {},
  budget = executionTimeoutMs(),
): Promise<T> {
  const {signal, deadlineAt} = options;
  signal?.throwIfAborted();
  const remaining = remainingDeadlineMs(deadlineAt ?? null);
  const timeout = () => new Error("浏览器等待已超时");
  if (remaining === 0) throw timeout();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancel: (() => void) | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(timeout()), Math.min(remaining ?? budget, budget));
    if (signal) {
      cancel = () => reject(signal.reason);
      signal.addEventListener("abort", cancel, {once:true});
    }
  });
  try {
    // 启动时可能同步抛错并触发取消。两种结果都要有人接收。
    const work = (async () => run())();
    return await Promise.race([expired, work]);
  } finally {
    if (timer) clearTimeout(timer);
    if (cancel) signal?.removeEventListener("abort", cancel);
  }
}
