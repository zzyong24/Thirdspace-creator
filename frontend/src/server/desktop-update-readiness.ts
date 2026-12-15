import "server-only";

// Next 将路由分别打包。按进程共享正在导出的视图，避免探测接口看到另一个模块实例。
const owner = globalThis as typeof globalThis & {__creatorosUpdateRenders?: Set<symbol>};
const renders = owner.__creatorosUpdateRenders ??= new Set<symbol>();

export function trackWorkbenchRender() {
  const id = Symbol();
  renders.add(id);
  return () => { renders.delete(id); };
}

type Activity = {
  persistent: () => Promise<boolean>;
  ai: () => Promise<readonly unknown[]>;
  scheduled: () => Promise<readonly unknown[]>;
};

export async function canRestartForUpdate(activity: Activity): Promise<boolean> {
  const [executing, generating, scheduled] = await Promise.all([
    activity.persistent(), activity.ai(), activity.scheduled(),
  ]);
  return !executing && !generating.length && !scheduled.length && !renders.size;
}
