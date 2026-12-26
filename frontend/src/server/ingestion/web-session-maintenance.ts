import {createHash} from "node:crypto";
import {lstat} from "node:fs/promises";
import {BrowserProfilePathError, douyinProfileDirectory, resolveDouyinProfileIdentity} from "@creatoros/ai-worker/browser/profile-directory";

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

/** 仅串行化相同归属的网站档案维护。正常池读取和版本校验独立进行。 */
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
