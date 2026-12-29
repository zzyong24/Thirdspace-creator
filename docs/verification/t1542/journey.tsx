// 此入口仅编进验收程序，依赖桌面 IPC。不会在产品中注册测试动作。
import { createRoot } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef } from "react";
import {
  DesktopReady,
  DesktopUpdateProvider,
  useDesktopUpdate,
} from "@/components/shell/desktop-update";
import { DesktopUpdateControls } from "@/features/settings/desktop-update-controls";
import { beginForegroundActivity } from "@/lib/foreground-activity";

const params = new URLSearchParams(location.search);
const mode = params.get("mode");
const small = params.get("size") === "small";
const view = {
  mode, width: innerWidth, height: innerHeight, visible: document.visibilityState,
  phases: [] as string[], checkpoints: [] as object[],
};
const notice = () => document.querySelector<HTMLElement>('[data-slot="update-notice"]');
const controls = () => document.querySelector<HTMLElement>('[data-slot="desktop-update-controls"]');
const pause = () => new Promise<void>(resolve => setTimeout(resolve, 40));
function requireState(ok: unknown, name: string): asserts ok {
  if (!ok) throw new Error(name);
}
function checkpoint(id: string) {
  const card = notice();
  const box = card?.getBoundingClientRect();
  const bounds = box && [box.x,box.y,box.width,box.height].map(Math.round);
  requireState(!box || (box.width > 0 && box.height > 0 && box.left >= 0 && box.top >= 0 &&
    box.right <= innerWidth && box.bottom <= innerHeight), "提醒超出窗口");
  requireState(!card || card.scrollWidth <= card.clientWidth, "提醒出现横向滚动");
  requireState(controls()?.getBoundingClientRect().height, "软件更新设置未显示");
  view.checkpoints.push({ id, bounds, card: card?.innerText ?? null, settings: controls()?.innerText });
}
async function until(check: () => unknown, reason: string) {
  const start = performance.now();
  while (!check()) {
    if (performance.now() - start > 150000) throw new Error(reason);
    await pause();
  }
}
function Journey() {
  const ui = useDesktopUpdate();
  const latest = useRef(ui);
  const began = useRef(false);
  useEffect(() => {
    latest.current = ui;
    if (!ui) return;
    const phase = ui.status.phase;
    if (phase !== view.phases.at(-1)) view.phases.push(phase);
    if (began.current) return;
    began.current = true;
    const exercise = async () => {
      // 进程启动后窗口管理器还可能调整大小。记录实际视口，在两组操作后统一验收。
      await pause();
      view.width = innerWidth;
      view.height = innerHeight;
      const reopened = mode === "reopen";
      const status = () => latest.current!.status;
      if (reopened) requireState(ui.status.reminder?.version === "1.3.2", "未读回延后版本");
      // 正常窗口走启动检查，小窗口走手动检查。重开让原生层重新判定真实清单。
      if (document.hidden || (small && !reopened)) await ui.act("check");
      await until(() => status().version, "未发现版本");
      requireState(status().version === "1.3.2", "版本不符");
      if (reopened) {
        requireState(!notice(), "重开时过早提醒");
        if (status().phase === "available") await ui.act("download");
        await until(() => ["ready","manual"].includes(status().phase), "重开后状态不明");
        requireState(!notice(), "重开后过早提醒");
        checkpoint("reopen");
      } else {
        const card = notice();
        requireState(card, "未在发现新版时即时提醒");
        const manual = status().phase === "manual";
        if (manual) {
          requireState(card.querySelector("a")?.href === "https://buy.aitongban.cloud/creatoros/#download",
            "未提供可信下载入口");
        } else {
          requireState(["downloading","available"].includes(status().phase), "提醒晚于下载");
        }
        checkpoint("offer");
        const disclosure = card.querySelector("details");
        requireState(disclosure && !disclosure.open, "说明初态不符");
        disclosure.querySelector("summary")!.click();
        await pause();
        requireState(disclosure.open && disclosure.innerText.includes("Windows 新增增量更新") &&
          !disclosure.querySelector("a"), "更新说明展示异常");
        checkpoint("details");
        disclosure.querySelector("summary")!.click();
        requireState(!disclosure.open, "无法收起更新说明");
        const click = (label: string) => {
          const button = [...card.querySelectorAll("button")].find(b => b.innerText === label);
          requireState(button, "缺少操作 " + label);
          button.click();
        };
        if (status().phase === "available") {
          click("立即更新");
          await until(() => status().phase === "downloading", "下载未启动");
        }
        if (small && !manual) {
          await until(() => status().phase === "ready", "校验未完成");
          await pause();
          requireState(card.innerText.includes("安装并重启"), "缺少安装确认入口");
          checkpoint("ready");
          const finish = beginForegroundActivity("AI 编导正在生成回复");
          try {
            click("安装并重启");
            await until(() => card.innerText.includes("请先完成当前操作再安装"), "前台任务未拦住安装");
            checkpoint("busy");
          } finally {
            finish();
          }
          window.addEventListener("beforeunload", (event) => event.preventDefault(), { once: true });
          click("安装并重启");
          await until(() => card.innerText.includes("还有未保存的编辑"), "未保存的编辑未拦住安装");
          checkpoint("unsaved");
        }
        click("稍后提醒");
        await until(() => !notice(), "延后未收起");
        await until(() => ["ready","manual"].includes(status().phase), "校验未完成");
        await until(asyncReminderSaved, "无法读回延后时间");
        requireState(!notice() && controls()?.innerText.includes("1.3.2"), "延后后没有保留设置入口");
        checkpoint("later");
      }
      return view;
    };
    let saved = false;
    function asyncReminderSaved() {
      if (!saved) void invoke<boolean>("persisted").then(value => { saved = value; });
      return saved;
    }
    void exercise().then(
      result => invoke("complete", { result }),
      error => invoke("complete", { result: { ...view, failure: String(error) } }),
    );
  }, [ui]);
  return <div className="m-6 max-w-sm"><DesktopUpdateControls /></div>;
}
createRoot(document.getElementById("root")!).render(
  <DesktopUpdateProvider><DesktopReady /><Journey /></DesktopUpdateProvider>,
);
