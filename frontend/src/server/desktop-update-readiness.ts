import "server-only";

import {desktopUpdateStop} from "./desktop-update-stop";

// 预检和关闭只读进程现有的服务入口，不能通过导入装配层触发建库或初始化后台任务。
type UpdateService = {canRestartForUpdate: () => Promise<boolean>};
export type UpdateHost<Bundle extends UpdateService = UpdateService> = {
  __creatorosPersistence?: Promise<Bundle>;
  __creatorosDisposePersistence?: () => Promise<void>;
};
const host = globalThis as UpdateHost;

export async function isDesktopUpdateIdle() {
  const bundle = host.__creatorosPersistence;
  if (!bundle || !host.__creatorosDisposePersistence) throw new Error("本地服务尚未就绪");
  if (desktopUpdateStop.paused()) return false;
  const idle = await (await bundle).canRestartForUpdate();
  return idle && host.__creatorosPersistence === bundle && !desktopUpdateStop.paused();
}

export async function closeForDesktopUpdate(): Promise<boolean> {
  const bundle = host.__creatorosPersistence;
  const dispose = host.__creatorosDisposePersistence;
  if (!bundle || !dispose) throw new Error("尚未确认本地服务状态");
  return desktopUpdateStop.close(async () => {
    const idle = await (await bundle).canRestartForUpdate();
    return idle && host.__creatorosPersistence === bundle && host.__creatorosDisposePersistence === dispose;
  }, dispose);
}

export function trackWorkbenchRender() {
  const finish=desktopUpdateStop.tryBegin();
  if (!finish) throw new Error("正在准备更新，请稍后再导出");
  return finish;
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
  return !executing && !generating.length && !scheduled.length && !desktopUpdateStop.writing();
}
