"use client";

import { useSyncExternalStore } from "react";
import { desktopUpdateBlocker } from "./desktop-update-guard";
import { checkLatestVersion, getAppVersion, isDesktopRuntimeClient, type CheckLatestResult } from "./desktop-updater";

const phases = [
  "idle", "checking", "current", "available", "downloading", "paused", "ready", "installing", "error", "unavailable", "repair",
] as const;
export const updateModes = ["auto", "notify", "manual"] as const;
export type UpdateMode = (typeof updateModes)[number];
export interface DesktopUpdateStatus {
  phase: (typeof phases)[number];
  mode: UpdateMode;
  revision: number;
  version: string | null;
  notes: string | null;
  downloadedBytes: number;
  totalBytes: number;
  fullBytes: number;
  incremental: boolean;
  message: string | null;
  installOnExit: boolean;
  canResume: boolean;
}
type Action = "check" | "download" | "pause" | "install" | "defer" | "cancelDefer" | "cancelExit" | "setMode";
type Command = Action | "status" | "confirmInstall";

export interface UpdateSnapshot {
  desktop: boolean;
  currentVersion: string | null;
  status: DesktopUpdateStatus | null;
  legacy: CheckLatestResult | null;
  busy: Command | null;
  error: string | null;
  snoozed: boolean;
  confirming: boolean;
  speed: number | null;
  /** 预约退出因未保存内容被取消时的原因。窗口仍开着，界面必须明确告知本次没有退出。 */
  exitBlocked?: string | null;
}

const empty: UpdateSnapshot = {
  desktop: false, currentVersion: null, status: null, legacy: null, busy: null, error: null,
  snoozed: false, confirming: false, speed: null,
};

function validStatus(value: unknown): value is DesktopUpdateStatus {
  const state = value as DesktopUpdateStatus | null;
  return !!state && phases.includes(state.phase) && updateModes.includes(state.mode)
    && [state.revision, state.downloadedBytes, state.totalBytes, state.fullBytes].every(n => Number.isSafeInteger(n) && n >= 0)
    && [state.version, state.notes, state.message].every(s => s === null || typeof s === "string")
    && [state.incremental, state.installOnExit, state.canResume].every(b => typeof b === "boolean");
}

// 只镜像当前窗口的桌面状态。下载、检查间隔、安装身份和偏好都由宿主持有。
class UpdateSession {
  snapshot = { ...empty, desktop: true };
  subscribers = new Set<() => void>();
  bridges = 0;
  private invoke?: typeof import("@tauri-apps/api/core").invoke;
  private listeners: Array<() => void> = [];
  private connected = false;
  private automaticStarted = false;
  private checkingInBackground = false;
  private legacyOnly = false;
  private installRequested = false;
  private lastRequestId = 0;
  private sample: { time: number; bytes: number } | null = null;

  patch(change: Partial<UpdateSnapshot>) {
    if (session !== this) return;
    this.snapshot = { ...this.snapshot, ...change };
    for (const notify of this.subscribers) notify();
  }

  private receive(value: unknown) {
    if (this.legacyOnly || !validStatus(value) || session !== this) return;
    const previous = this.snapshot.status;
    // Rust 的状态修订号在同一进程中递增。迟到的检查、下载返回值不能覆盖后续事件。
    if (previous && value.revision <= previous.revision) return;
    const changed = previous?.phase !== value.phase || previous.version !== value.version;
    let speed = this.snapshot.speed;
    const now = performance.now();
    if (changed || value.phase !== "downloading" || previous?.incremental !== value.incremental
        || value.downloadedBytes < (previous?.downloadedBytes ?? 0)) {
      this.sample = null;
      speed = null;
    }
    if (value.phase === "downloading" && (!this.sample || now - this.sample.time >= 1000)) {
      if (this.sample) speed = Math.round(1000 * (value.downloadedBytes - this.sample.bytes) / (now - this.sample.time));
      this.sample = { time: now, bytes: value.downloadedBytes };
    }
    if (value.phase !== "installing") this.installRequested = false;
    // 只投影界面契约，原生事件中的其他字段（如下载位置）不进入共享视图。
    const {phase, mode, revision, installOnExit, canResume, version, notes, message,
      downloadedBytes, totalBytes, fullBytes, incremental} = value;
    this.patch({
      status: {phase, mode, revision, installOnExit, canResume, version, notes, message,
        downloadedBytes, totalBytes, fullBytes, incremental},
      legacy: null, speed,
      confirming: value.phase === "installing" && this.snapshot.confirming,
      ...(changed ? {snoozed: false, error: null} : {}),
    });
  }

  async connect() {
    if (session !== this) return;
    void getAppVersion().then(currentVersion => this.patch({currentVersion}));
    try {
      const { listen } = await import("@tauri-apps/api/event");
      await Promise.all([
        listen("desktop-update-state", e => this.receive(e.payload)),
        listen<number>("desktop-update-exit-request", e => this.onRequest("exit", e.payload)),
        listen<number>("desktop-update-install-request", e => this.onRequest("install", e.payload)),
      ].map(async registration => {
        const off = await registration;
        if (session === this) this.listeners.push(off);
        else off();
      }));
    } catch {
      // 无法订阅状态时，不能保证响应安装确认。仅保留原有手动检查和下载页。
      this.legacyOnly = true;
      this.patch({status: null});
      return;
    }
    if (session !== this) return;
    await this.send("status");
    this.connected = true;
    this.automaticCheck();
  }

  mounted(bridge: boolean) {
    if (!this.connected) return;
    if (bridge) this.automaticCheck();
    else void this.send("status");
  }

  private automaticCheck() {
    if (session !== this || !this.bridges || !this.snapshot.status || this.automaticStarted) return;
    this.automaticStarted = true;
    const wake = (initial = false) => {
      const {status, busy} = this.snapshot;
      if (!this.bridges || this.legacyOnly || this.checkingInBackground || busy || !status) return;
      if (!initial && (document.hidden || status.mode === "manual"
          || !["idle", "current", "unavailable", "error", "available"].includes(status.phase))) return;
      this.checkingInBackground = true;
      void this.send("check", undefined, true).finally(() => { this.checkingInBackground = false; });
    };
    // 常开窗口和休眠恢复只提醒宿主检查；间隔、偏好、重试与自动下载仍由宿主决定。
    const onVisibility = () => wake();
    const timer = window.setInterval(onVisibility, 6 * 60 * 60 * 1000);
    document.addEventListener("visibilitychange", onVisibility);
    this.listeners.push(() => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    });
    wake(true);
  }

  disconnect() {
    for (const off of this.listeners) off();
  }

  private onRequest(kind: "exit" | "install", requestId: number) {
    if (session !== this || this.legacyOnly || !this.bridges || this.snapshot.confirming) return;
    if (!Number.isSafeInteger(requestId) || requestId <= this.lastRequestId) return;
    this.lastRequestId = requestId;
    const status = this.snapshot.status;
    // 重复 Cmd+Q 或关闭通知不可再次启动安装，也不能误撤销已确认的同一次退出。
    if (this.snapshot.busy === "cancelExit"
        || (kind === "exit" && (this.installRequested || status?.phase === "installing"))) return;
    const allowed = kind === "exit" ? status?.installOnExit && status.phase === "ready" : this.installRequested;
    const blocker = allowed ? desktopUpdateBlocker() : "本次重启已取消。";
    if (blocker) {
      void this.send("cancelExit", undefined, false, requestId).then(() => this.patch({
        error: blocker, snoozed: false, ...(kind === "exit" ? {exitBlocked: blocker} : {}),
      }));
      return;
    }
    void this.send(kind === "exit" ? "install" : "confirmInstall", undefined, false, requestId);
  }

  async request(action: Action, mode?: UpdateMode) {
    const {status, busy, confirming} = this.snapshot;
    if (busy === action || confirming) return;
    if (action === "setMode" && (!mode || !updateModes.includes(mode))) return;
    if (action === "install") {
      if (status?.phase !== "ready") return;
      const blocker = desktopUpdateBlocker();
      if (blocker) {
        this.patch({error: blocker, snoozed: false});
        return;
      }
    }
    await this.send(action, mode);
  }

  private async send(action: Command, mode?: UpdateMode, automatic = false, requestId?: number) {
    if (session !== this || (this.legacyOnly && action !== "check")) return;
    const manual = action !== "status" && !automatic;
    if (action === "install") this.installRequested = true;
    if (action === "cancelExit") this.installRequested = false;
    if (manual) this.patch({
      busy: action, error: null, confirming: action === "confirmInstall",
      ...(action === "check" ? {legacy: null, snoozed: false} : {}),
      ...(action === "defer" ? {snoozed: false} : {}),
    });
    try {
      if (this.legacyOnly) return await this.checkLegacy();
      const invoke = this.invoke ??= (await import("@tauri-apps/api/core")).invoke;
      if (session !== this) return;
      const next = await invoke<unknown>("desktop_update", {
        action, ...(mode ? {mode} : {}), ...(automatic ? {automatic: true} : {}),
        ...(requestId === undefined ? {} : {requestId}),
      });
      if (!validStatus(next)) throw new Error("invalid desktop state");
      this.receive(next);
      if (action === "install" && this.snapshot.status?.phase !== "installing") this.installRequested = false;
      if (manual && action === "check" && this.snapshot.status?.phase === "unavailable") await this.checkLegacy();
    } catch {
      if (manual && action === "check" && (!this.snapshot.status || this.snapshot.status.phase === "unavailable")) {
        await this.checkLegacy();
      } else if (action === "install" || action === "cancelExit" || action === "confirmInstall") {
        // 连接丢失后停止本窗口的所有安装确认，解除弹层。宿主收不到确认会自行取消。
        this.installRequested = false;
        this.legacyOnly = true;
        this.patch({status: null, confirming: false, snoozed: false,
          error: "暂时无法连接自动更新。你可以手动检查，或重新打开软件后再试。"});
      } else if (manual) {
        this.patch({error: "暂时无法完成更新操作，请稍后重试。", snoozed: false});
      }
    } finally {
      if (manual && this.snapshot.busy === action) this.patch({busy: null});
    }
  }

  private async checkLegacy() {
    if (session !== this) return;
    const status = this.snapshot.status;
    const legacy = await checkLatestVersion().catch(() => ({
      kind: "error" as const, message: "检查更新失败，请稍后重试。",
    }));
    if (status === this.snapshot.status) this.patch({legacy});
  }
}

let session: UpdateSession | null = null;
function subscribe(bridge: boolean) {
  return (notify: () => void) => {
    if (!isDesktopRuntimeClient()) return () => {};
    const existing = session;
    const owner = session ??= new UpdateSession();
    owner.subscribers.add(notify);
    if (bridge) owner.bridges++;
    // StrictMode 挂载重放的第一次订阅在微任务前已清理，不发第二套命令。
    if (!existing) queueMicrotask(() => void owner.connect());
    else owner.mounted(bridge);
    return () => {
      owner.subscribers.delete(notify);
      if (bridge) owner.bridges--;
      if (!owner.subscribers.size) {
        session = null;
        owner.disconnect();
      }
    };
  };
}

const subscribeBridge = subscribe(true);
const subscribeCard = subscribe(false);
const read = () => session?.snapshot ?? empty;
export function useDesktopUpdate(bridge = false): UpdateSnapshot {
  return useSyncExternalStore(bridge ? subscribeBridge : subscribeCard, read, () => empty);
}
export async function requestDesktopUpdate(action: Action, mode?: UpdateMode) {
  await session?.request(action, mode);
}
export function postponeDesktopUpdate() {
  session?.patch({snoozed: true});
}
export function dismissDesktopUpdateExitNotice() {
  session?.patch({exitBlocked: null});
}
