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
import { UpdateNotice } from "./update-notice";
import { isDesktopRuntimeClient } from "@/lib/desktop-updater";
import { listForegroundActivities } from "@/lib/foreground-activity";
import { subscribeShellDecision } from "@/lib/shell-license";
import {
  observeUpdates,
  requestUpdate,
  updateBusy,
  type UpdateAction,
  type UpdateReminder,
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
  const [reminder, setReminder] = useState<UpdateReminder | null>(null);
  const latest = useRef<UpdateStatus | null>(null);
  const pending = useRef(false);
  const session = useRef<symbol | null>(null);
  const schedule = useRef<((delay: number) => void) | null>(null);
  const ready = useCallback(() => setMounted((count) => count + 1), []);
  const publish = useCallback((next: UpdateStatus) => {
    latest.current = next.supported ? next : null;
    setStatus(latest.current);
  }, []);

  // 下载仍在执行时也能收起卡片。延后回执可能晚于校验或安装事件，
  // 只采纳同一次操作的截止时间，绝不拿旧快照覆盖当前进度。
  async function remindLater(version: string) {
    const local = { version, untilMs: Date.now() + SIX_HOURS };
    setReminder(local);
    try {
      const { reminder: saved } = await requestUpdate({ remindLater: version });
      if (saved?.version === version) {
        setReminder((active) => (active === local ? saved : active));
      }
    } catch {
      // 较早的壳没有此动作，当前窗口仍按时提醒。
    }
  }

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
          if (action === "automatic" || action === "check") {
            schedule.current?.(next.checkAfterMs ?? SIX_HOURS);
          }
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
    let unsubscribe: (() => void) | null = null;
    let timer: number | undefined;
    let firstCheck: Promise<void> | undefined;
    const check = () => {
      const checking = act("automatic");
      firstCheck ??= checking;
    };
    // 检查返回后按原生剩余时间重新计时。隐藏或未收到回执时保留下一轮检查。
    const arm = (delay: number) => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        arm(SIX_HOURS);
        check();
      }, Math.max(1000, Math.min(delay, SIX_HOURS)));
    };
    void (async () => {
      // 旧壳没有此命令时保留原下载页。监听不可用也能从命令取得最终结果。
      try {
        const initial = await requestUpdate("interactive");
        if (session.current !== epoch || !initial.supported) return;
        if (initial.reminder) setReminder(initial.reminder);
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
        schedule.current = arm;
        arm(3000);
        window.addEventListener("online", check);
        document.addEventListener("visibilitychange", check);
        // 启动许可可能比首次检查晚。只听现有判定，等首次请求释放锁后再补查，
        // 不主动调用授权服务，下载中或已经有结果时也不重复检查。
        const stop = await subscribeShellDecision(async (decision) => {
          if (!firstCheck || !decision.licensed || decision.revoked || decision.updatesBlocked) return;
          await firstCheck;
          const current = latest.current;
          if (session.current === epoch && current &&
              ["idle", "installed", "rolledBack"].includes(current.phase)) check();
        });
        if (session.current === epoch) unsubscribe = stop;
        else stop?.();
      } catch {
        /* 旧版只支持手动检查。 */
      }
    })();
    return () => {
      session.current = null;
      schedule.current = null;
      dispose?.();
      unsubscribe?.();
      window.clearTimeout(timer);
      window.removeEventListener("online", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [act, mounted, publish]);

  useEffect(() => {
    if (!reminder) return;
    const timeout = window.setTimeout(() => {
      setReminder(null);
      // 手动安装平台重开后可能还没有可用的版本信息。沿用原生节流和权限校验。
      const current = latest.current;
      if (current && (!current.version || current.phase === "installed")) void act("automatic");
    }, Math.max(0, Math.min(SIX_HOURS, reminder.untilMs - Date.now())));
    return () => window.clearTimeout(timeout);
  }, [act, reminder]);

  return (
    <ReadyContext.Provider value={ready}>
      <Context.Provider value={status ? { status, act, notice } : null}>
        {children}
        {installing || status?.phase === "installing" ? (
          <InstallPending />
        ) : status?.version && reminder?.version !== status.version && (
          <UpdateNotice key={status.version} status={status} notice={notice} act={act} later={remindLater} />
        )}
      </Context.Provider>
    </ReadyContext.Provider>
  );
}
