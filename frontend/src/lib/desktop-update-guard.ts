"use client";

import { useLayoutEffect } from "react";
import { listForegroundActivities } from "./foreground-activity";

// 草稿保护只影响更新重启，不改变已有的切号与导航行为。不保存草稿内容。
const editors = new Map<symbol, string>();

/** 在途操作独立于组件生命周期。调用者在 finally 中释放，避免切页时提前放行。 */
export function beginDesktopUpdateGuard(label: string): () => void {
  const token = Symbol();
  editors.set(token, label);
  return () => { editors.delete(token); };
}

export function useDesktopUpdateGuard(label: string, active: boolean) {
  useLayoutEffect(() => {
    if (active) return beginDesktopUpdateGuard(label);
  }, [active, label]);
}

/** 在点击重启、预约退出、安装前最后确认时分别读取，不能复用较早的空闲结论。 */
export function desktopUpdateBlocker(): string | null {
  try {
    const activity = listForegroundActivities()[0] ?? editors.values().next().value;
    if (activity) return activity + "，请先处理后再重启。";
    // 画布、剪辑等编辑器的未保存状态由各自的 beforeunload 处理器持有。
    if (!window.dispatchEvent(new Event("beforeunload", {cancelable: true}))) {
      return "有未保存的内容或正在进行的操作，请先处理后再重启。";
    }
    return null;
  } catch {
    return "暂时无法确认稿件是否已保存，请稍后再试。";
  }
}
