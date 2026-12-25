"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Button } from "@/components/ui/button";
import { isDesktopRuntimeClient } from "@/lib/desktop-updater";
import { listForegroundActivities } from "@/lib/foreground-activity";
import {
  observeUpdates,
  requestUpdate,
  updateBusy,
  type UpdateAction,
  type UpdateStatus,
} from "@/lib/native-update";

const SIX_HOURS = 6 * 60 * 60 * 1000;
const ReadyContext = createContext<(() => void) | null>(null);
interface Controls {
  status: UpdateStatus;
  act: (action: UpdateAction) => Promise<void>;
  notice: string | null;
}
const Context = createContext<Controls | null>(null);
export const useDesktopUpdate = () => useContext(Context);

// 只在主工作台或激活页真正挂载后通知壳层。加载页和错误页不提供成功回据。
export function DesktopReady() {
  const signal = useContext(ReadyContext);
  useEffect(() => {
    signal?.();
  }, [signal]);
  return null;
}

// 原生确认对话框返回后还会复验文件与后台任务。期间避免输入新内容或误触发送。
function InstallPending() {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const current = dialog.current;
    current?.showModal?.();
    return () => {
      if (current?.open) current.close();
    };
  }, []);
  return (
    <dialog
      ref={dialog}
      aria-label="安装软件更新"
      onCancel={(event) => event.preventDefault()}
      className="m-auto rounded-xl border bg-popover p-5 text-sm text-popover-foreground shadow-lg backdrop:bg-black/20"
    >
      <p role="status">正在准备安装，请稍候…</p>
    </dialog>
  );
}

export function DesktopUpdateProvider({ children }: { children: ReactNode }) {
  const [mounted, setMounted] = useState(0);
  const [installing, setInstalling] = useState(false);
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [later, setLater] = useState<string | null>(null);
  const latest = useRef<UpdateStatus | null>(null);
  const pending = useRef(false);
  const session = useRef<symbol | null>(null);
  const ready = useCallback(() => setMounted((count) => count + 1), []);
  const publish = useCallback((next: UpdateStatus) => {
    latest.current = next.supported ? next : null;
    setStatus(latest.current);
  }, []);

  const act = useCallback(
    async function perform(action: UpdateAction): Promise<void> {
      const current = latest.current;
      const toggle = action === "enable" || action === "disable";
      if (!current || (!toggle && (pending.current || updateBusy(current)))) return;
      if (action === "automatic" && (!current.enabled || document.visibilityState === "hidden")) return;
      if (action === "install") {
        // 脚本保存、分镜和 AI 流式生成已登记在前台操作表中，无需等到窗口真的退出。
        const [active] = listForegroundActivities();
        if (active) {
          setNotice(`${active}，请先完成当前操作再安装。`);
          return;
        }
        if (!window.dispatchEvent(new Event("beforeunload", { cancelable: true }))) {
          setNotice("还有未保存的编辑，请保存后再安装。");
          return;
        }
      }
      if (!toggle) pending.current = true;
      if (action === "install") setInstalling(true);
      const epoch = session.current;
      setNotice(null);
      try {
        const next = await requestUpdate(action);
        if (session.current === epoch) {
          publish(next);
          if (action === "enable" && next.enabled) await perform("automatic");
        }
      } catch {
        if (session.current === epoch) setNotice("连接更新服务失败，可稍后重新检查。");
      } finally {
        if (action === "install") setInstalling(false);
        if (!toggle) pending.current = false;
      }
    },
    [publish],
  );

  useEffect(() => {
    if (!mounted || !isDesktopRuntimeClient()) return;
    const epoch = Symbol();
    session.current = epoch;
    let dispose: (() => void) | undefined;
    let first: number | undefined;
    let interval: number | undefined;
    const check = () => {
      void act("automatic");
    };
    void (async () => {
      // 旧壳没有此命令时保留原下载页。监听不可用也能从命令取得最终结果。
      try {
        const initial = await requestUpdate("interactive");
        if (session.current !== epoch || !initial.supported) return;
        publish(initial);
        try {
          const stop = await observeUpdates((next) => {
            if (session.current === epoch) publish(next);
          });
          if (session.current !== epoch) {
            stop();
            return;
          }
          dispose = stop;
        } catch {
          /* 稍旧的壳仍返回命令的最终状态。 */
        }
        if (session.current !== epoch) return;
        first = window.setTimeout(check, 3000);
        interval = window.setInterval(check, SIX_HOURS);
        window.addEventListener("online", check);
        document.addEventListener("visibilitychange", check);
      } catch {
        /* 旧版只支持手动检查。 */
      }
    })();
    return () => {
      session.current = null;
      dispose?.();
      window.clearTimeout(first);
      window.clearInterval(interval);
      window.removeEventListener("online", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [act, mounted, publish]);

  const prepared = status?.phase === "ready" && status.version && status.version !== later;
  return (
    <ReadyContext.Provider value={ready}>
      <Context.Provider value={status ? { status, act, notice } : null}>
        {children}
        {(installing || status?.phase === "installing") && <InstallPending />}
        {prepared && (
          <aside
            role="status"
            aria-label="软件更新"
            data-slot="update-notice"
            className="fixed right-4 bottom-4 z-40 w-80 max-w-[calc(100%-2rem)] rounded-xl border bg-popover p-4 text-sm text-popover-foreground shadow-lg"
          >
            <p className="font-semibold">新版 {status.version} 已准备好</p>
            <p className="mt-1 text-muted-foreground">
              {notice ?? status.message ?? "可先保存作品，稍后在设置里安装。"}
            </p>
            <div className="mt-3 flex flex-wrap justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={() => setLater(status.version)}>
                稍后
              </Button>
              <Button size="sm" onClick={() => void act("install")}>
                安装并重启
              </Button>
            </div>
          </aside>
        )}
      </Context.Provider>
    </ReadyContext.Provider>
  );
}
