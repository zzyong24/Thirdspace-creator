"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { usePathname } from "next/navigation";
import { Download, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { PACKAGE_DOWNLOAD_URL } from "@/lib/desktop-updater";
import { dismissDesktopUpdateExitNotice, requestDesktopUpdate, useDesktopUpdate, type UpdateSnapshot } from "@/lib/desktop-update-client";

// 只在用户打开详情时载入设置面板，不为检查更新阻塞创作页首屏。
const UpdatePanel = React.lazy(async () => ({
  default: (await import("@/features/settings/desktop-update-card")).DesktopUpdatePanel,
}));

function UpdateNotice({snapshot, pathname}: {snapshot: UpdateSnapshot; pathname: string | null}) {
  const [open, setOpen] = React.useState(false);
  const [footer, setFooter] = React.useState<Element | null>(null);
  const phase = snapshot.status?.phase;
  const visible = !!snapshot.error || (!!phase && ["available", "downloading", "paused", "ready", "error"].includes(phase));
  React.useEffect(() => {
    if (!visible) return;
    // 页面切换可能重新挂载侧栏。使用已有布局留出空间，不悬浮遮住创作操作。
    const frame = requestAnimationFrame(() => setFooter(document.querySelector('[data-slot="sidebar-identity-footer"]')));
    return () => cancelAnimationFrame(frame);
  }, [pathname, visible]);
  // 用户在面板里重新检查时，保留弹层直到用户关闭，让检查结果原地可见。
  if (!visible && !open) return null;
  const label = snapshot.error ? "更新暂缓，查看原因"
    : phase === "ready" ? snapshot.status?.installOnExit ? "已预约退出时更新" : "更新已就绪"
    : phase === "paused" ? "更新已暂停"
    : phase === "downloading" ? "正在下载更新"
    : phase === "available" ? "发现新版本" : "更新失败，查看详情";
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {visible && footer && createPortal(
        <DialogTrigger asChild>
          <Button data-slot="desktop-update-notice" type="button" variant="secondary" size="sm"
            title={label} aria-label={label} className="max-w-full shrink-0 text-brand">
            <Download aria-hidden="true" />
            <span className="truncate [[data-collapsed=true]_&]:sr-only">{label}</span>
          </Button>
        </DialogTrigger>, footer,
      )}
      <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-lg">
        <DialogTitle className="sr-only">软件更新详情</DialogTitle>
        <DialogDescription className="sr-only">查看新版内容与下载进度，选择安装时间。</DialogDescription>
        <React.Suspense fallback={<p role="status">正在读取更新信息…</p>}>
          <UpdatePanel snapshot={snapshot} />
        </React.Suspense>
      </DialogContent>
    </Dialog>
  );
}

export function DesktopUpdateBridge() {
  const snapshot = useDesktopUpdate(true);
  const pathname = usePathname();
  const {status, confirming, busy} = snapshot;
  if (!snapshot.desktop) return null;
  if (status?.phase === "repair") {
    return (
      <Dialog open>
        <DialogContent showCloseButton={false} onInteractOutside={event => event.preventDefault()}
          onEscapeKeyDown={event => event.preventDefault()}>
          <DialogTitle>更新已停止，请先退出软件</DialogTitle>
          <DialogDescription>{status.message}</DialogDescription>
          {PACKAGE_DOWNLOAD_URL ? (
            <Button asChild variant="outline">
              <a href={PACKAGE_DOWNLOAD_URL} target="_blank" rel="noopener noreferrer">获取完整安装包</a>
            </Button>
          ) : <p className="text-sm text-muted-foreground">请联系原安装包提供方获取完整安装包。</p>}
        </DialogContent>
      </Dialog>
    );
  }
  if (status?.phase === "installing" || busy === "install" || confirming) {
    return (
      <Dialog open>
        <DialogContent className="pointer-events-auto z-[100]" showCloseButton={false}
          onInteractOutside={event => event.preventDefault()}
          onEscapeKeyDown={event => {
            event.preventDefault();
            if (!confirming) void requestDesktopUpdate("cancelExit");
          }}>
          <DialogTitle className="flex items-center gap-2">
            <Loader2 aria-hidden="true" className="size-4 animate-spin" />
            {confirming ? "正在安装更新" : "正在准备安装"}
          </DialogTitle>
          <DialogDescription>
            {status?.phase === "installing" && status.message
              ? status.message
              : confirming ? "正在等待本地任务结束，请稍候。" : "正在检查稿件和任务。安装前你可以取消本次重启。"}
          </DialogDescription>
          {!confirming && (
            <Button type="button" variant="outline" disabled={busy === "cancelExit"} onClick={() => void requestDesktopUpdate("cancelExit")}>
              取消本次重启
            </Button>
          )}
        </DialogContent>
      </Dialog>
    );
  }
  if (snapshot.exitBlocked) {
    // 用户按了退出但窗口没关。只在侧栏亮小按钮会让人以为退出失灵，这里直接说明原因和接下来会怎样。
    return (
      <Dialog open onOpenChange={open => { if (!open) dismissDesktopUpdateExitNotice(); }}>
        <DialogContent className="sm:max-w-md">
          <DialogTitle>这次没有退出</DialogTitle>
          <DialogDescription>{snapshot.exitBlocked}</DialogDescription>
          <p className="text-sm text-muted-foreground">
            已取消退出时安装，下载好的更新会保留。处理完后再次退出会直接退出、不安装；想现在更新，可以在更新详情里点「重启并更新」。
          </p>
          <Button type="button" onClick={dismissDesktopUpdateExitNotice}>知道了</Button>
        </DialogContent>
      </Dialog>
    );
  }
  if (snapshot.snoozed || pathname === "/settings") return null;
  return <UpdateNotice snapshot={snapshot} pathname={pathname} />;
}
