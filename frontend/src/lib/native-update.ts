// T-1499 客户端不处理下载 URL、路径、命令或密钥。
export type UpdateAction =
  "interactive" | "automatic" | "check" | "download" | "install" | "enable" | "disable" | "status";

export interface UpdateReminder {
  version: string;
  untilMs: number;
}

export interface UpdateStatus {
  supported: boolean;
  enabled: boolean;
  phase:
    | "idle"
    | "checking"
    | "available"
    | "manual"
    | "current"
    | "downloading"
    | "verifying"
    | "ready"
    | "installing"
    | "installed"
    | "rolledBack"
    | "error";
  version: string | null;
  downloaded: number;
  total: number;
  message: string | null;
  notes?: string | null;
  reminder?: UpdateReminder;
  /** 本次自动检查命中原生冷却时，距允许再查的剩余毫秒。 */
  checkAfterMs?: number;
}

export async function requestUpdate(action: UpdateAction | { remindLater: string }): Promise<UpdateStatus> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<UpdateStatus>("desktop_update", { action });
}

export async function observeUpdates(change: (status: UpdateStatus) => void) {
  const { listen } = await import("@tauri-apps/api/event");
  return listen<UpdateStatus>("creatoros://desktop-update", (event) => change(event.payload));
}

export function updateBusy(status: UpdateStatus) {
  return ["checking", "downloading", "verifying", "installing"].includes(status.phase);
}

// 仅将官方包的默认首页定位到现有下载区。渠道入口来自包或已验签的设置，
// 不接收更新清单正文里的链接。
export function updateDownloadUrl(packageUrl: string | null, channelUrl?: string | null) {
  if (packageUrl === "https://creatoros.aitongban.cloud/") {
    return "https://buy.aitongban.cloud/creatoros/#download";
  }
  return packageUrl ?? channelUrl ?? null;
}
