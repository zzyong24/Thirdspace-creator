import {createHash} from "node:crypto";
import {lstat} from "node:fs/promises";
import {remainingDeadlineMs} from "@creatoros/contract/timeout-policy";
import {BrowserProfilePathError, douyinProfileDirectory, resolveDouyinProfileIdentity} from "@creatoros/ai-worker/browser/profile-directory";
import {DEFAULT_LAUNCH_TIMEOUT_MS} from "./chromium-guard";

/** 只接收已验证的域名或内部目录段。先拒绝链接，再用既有档案守卫核实真实目录。 */
async function profileChild(base: string, segment: string) {
  const entry = await lstat(douyinProfileDirectory(base, segment)).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (entry && (!entry.isDirectory() || entry.isSymbolicLink())) throw new BrowserProfilePathError();
  const {authDir} = await resolveDouyinProfileIdentity(base, segment);
  return {authDir, exists: !!entry};
}

/** 旧版本的无用户标记目录只归本机主用户，其他身份仍在同一保管库下独立存放。 */
export function createWebSessionDirectories(base: string, localUserId: string) {
  async function root(userId: string) {
    if (!userId) throw new BrowserProfilePathError();
    if (userId === localUserId) return base;
    const id = createHash("sha256").update(userId).digest("hex");
    return (await profileChild(base, ".user-" + id)).authDir;
  }
  async function profiles(userId: string, domains: string[]) {
    const dir = await root(userId);
    return Promise.all(domains.map(domain => profileChild(dir, domain)));
  }
  return {root, profiles};
}

export type MaintenanceOptions = {signal?: AbortSignal; deadlineAt?: number; cleanup?: false} | {cleanup:true};

/** 只撤回还没开始的请求。已开始的写入继续独占目录，登录过期的收尾必须保留。 */
export function createWebSessionMaintenance() {
  const queues = new Map<string, Set<() => void>>();
  return async function withWebSessionMaintenance<T>(
    domain: string, run: () => Promise<T>, options: MaintenanceOptions = {},
  ): Promise<T> {
    const signal = options.cleanup ? undefined : options.signal;
    const deadline = options.cleanup ? null : Math.min(
      options.deadlineAt ?? Infinity, Date.now() + DEFAULT_LAUNCH_TIMEOUT_MS,
    );
    const timeout = () => new Error("网站登录操作等待已超时，本次操作未执行，请稍后重试。");
    const check = () => {
      signal?.throwIfAborted();
      if (remainingDeadlineMs(deadline) === 0) throw timeout();
    };
    check();
    const queue = queues.get(domain) ?? new Set<() => void>();
    if (!queues.has(domain)) {
      queues.set(domain, queue);
    } else {
      await new Promise<void>((resolve, reject) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const clear = () => {
          if (timer) clearTimeout(timer);
          signal?.removeEventListener("abort", cancel);
          queue.delete(next);
        };
        const next = () => { clear(); resolve(); };
        const cancel = () => { clear(); reject(signal?.reason ?? timeout()); };
        queue.add(next);
        signal?.addEventListener("abort", cancel, {once:true});
        const remaining = remainingDeadlineMs(deadline);
        if (remaining !== undefined) timer = setTimeout(cancel, remaining);
      });
    }
    try {
      // 前驱刚归还、下一个微任务还未开始时，信号或原截止时间仍可能已经生效。
      check();
      return await run();
    } finally {
      const next = queue.values().next().value;
      if (next) next();
      else queues.delete(domain);
    }
  };
}
