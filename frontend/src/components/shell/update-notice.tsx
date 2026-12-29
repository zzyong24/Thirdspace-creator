"use client";

import { Button } from "@/components/ui/button";
import { PACKAGE_DOWNLOAD_URL } from "@/lib/desktop-updater";
import { type UpdateAction, type UpdateStatus, updateDownloadUrl } from "@/lib/native-update";

interface Props {
  status: UpdateStatus;
  notice: string | null;
  act: (action: UpdateAction) => Promise<void>;
  later: (version: string) => void;
}

const prompts = {
  manual: "请下载新版安装包，退出软件后覆盖安装。",
  available: "可先下载，安装前会请你确认。",
  downloading: "正在后台下载，你可以继续工作。",
  verifying: "正在校验更新包，请稍候。",
  ready: "请先保存作品，安装时软件会重新启动。",
  error: "更新未完成，当前版本仍可使用。",
};

export function UpdateNotice({ status, notice, act, later }: Props) {
  const { phase, version, downloaded, total, message } = status;
  if (!version || !(phase in prompts)) return null;
  const href = updateDownloadUrl(PACKAGE_DOWNLOAD_URL);
  const notes = status.notes?.trim();
  const hint = phase === "manual" && !href
    ? "请在设置的「账户」中查看下载入口，或联系软件提供方。"
    : prompts[phase as keyof typeof prompts];

  return (
    <aside
      aria-label="软件更新"
      data-slot="update-notice"
      className="fixed right-4 bottom-4 z-40 flex max-h-[calc(100dvh-2rem)] w-96 max-w-[calc(100%-2rem)] flex-col gap-3 overflow-y-auto overscroll-contain rounded-xl border bg-popover p-4 text-sm text-popover-foreground shadow-lg"
    >
      <div role="status" aria-atomic="true">
        <p className="font-semibold [overflow-wrap:anywhere]">
          {phase === "ready" ? `新版 ${version} 已准备好` : `发现新版 ${version}`}
        </p>
        <p className="mt-1 text-muted-foreground">{notice ?? message ?? hint}</p>
      </div>
      {phase === "downloading" && total > 0 && (
        <div className="flex items-center gap-2">
          <progress aria-label="新版下载进度" className="h-2 min-w-0 flex-1 accent-primary" value={downloaded} max={total} />
          <span className="text-xs tabular-nums">{Math.floor(100 * downloaded / total)}%</span>
        </div>
      )}
      {notes && (
        <details>
          <summary className="cursor-pointer text-primary">查看更新内容</summary>
          <p tabIndex={0} className="mt-2 max-h-[30dvh] overflow-y-auto overscroll-contain whitespace-pre-wrap [overflow-wrap:anywhere]">
            {notes}
          </p>
        </details>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={() => later(version)} title="6 小时后再次提醒">
          稍后提醒
        </Button>
        {phase === "manual" && href && (
          <Button asChild size="sm">
            <a href={href} target="_blank" rel="noopener noreferrer">前往下载页</a>
          </Button>
        )}
        {phase === "available" && (
          <Button size="sm" onClick={() => void act("download")}>立即更新</Button>
        )}
        {phase === "ready" && (
          <Button size="sm" onClick={() => void act("install")}>安装并重启</Button>
        )}
        {phase === "error" && (
          <Button size="sm" onClick={() => void act("check")}>重新检查</Button>
        )}
      </div>
    </aside>
  );
}
