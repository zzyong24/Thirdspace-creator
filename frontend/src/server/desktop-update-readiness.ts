import "server-only";

import {desktopUpdateStop} from "./desktop-update-stop";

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
