// T-1499 客户端不处理下载 URL、路径、命令或密钥。
export type UpdateAction =
  "interactive" | "automatic" | "check" | "download" | "install" | "enable" | "disable" | "status";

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
}

export async function requestUpdate(action: UpdateAction): Promise<UpdateStatus> {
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
