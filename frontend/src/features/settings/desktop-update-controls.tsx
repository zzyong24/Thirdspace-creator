"use client";

import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useDesktopUpdate } from "@/components/shell/desktop-update";
import { PACKAGE_DOWNLOAD_URL } from "@/lib/desktop-updater";
import { type UpdateStatus, updateDownloadUrl } from "@/lib/native-update";

function description({ phase, version, total, downloaded, enabled }: UpdateStatus, hasLink: boolean) {
  switch (phase) {
    case "idle":
      return enabled ? "在后台下载新版，安装前会先征求你的确认。" : "可随时手动检查和下载新版。";
    case "checking":
      return "正在检查新版…";
    case "current":
      return "已是最新版本。";
    case "manual":
      return (
        "发现新版 " + version + (hasLink ? "，请前往下载页安装。" : "，请联系软件提供方获取安装包。")
      );
    case "available":
      return "发现新版 " + version + "。下载不会中断工作。";
    case "downloading":
      return (
        "正在下载 " + version + (total > 0 ? " · " + Math.floor((100 * downloaded) / total) + "%" : "")
      );
    case "verifying":
      return "正在校验更新包…";
    case "ready":
      return "新版 " + version + " 已准备好，安装前请先保存作品。";
    case "installing":
      return "正在关闭应用并安装更新…";
    case "installed":
      return "已更新至 " + version + "。";
    case "rolledBack":
      return "新版未能正常启动，已恢复原版本。";
    case "error":
      return "本次更新未完成。";
  }
}

export function DesktopUpdateControls({ channelDownloadUrl }: { channelDownloadUrl?: string | null }) {
  const downloadUrl = updateDownloadUrl(PACKAGE_DOWNLOAD_URL, channelDownloadUrl);
  const controls = useDesktopUpdate();
  if (!controls) return null;
  const { status, act, notice } = controls;
  const { enabled, phase, message, notes, total, downloaded } = status;
  const fallback = ["manual", "error", "rolledBack", "available", "ready"].includes(phase);
  return (
    <div className="flex min-w-0 flex-col gap-3" data-slot="desktop-update-controls">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label htmlFor="auto-update" className="text-sm font-medium">
          自动检查并下载更新
        </label>
        <Switch
          id="auto-update"
          checked={enabled}
          disabled={phase === "installing"}
          onCheckedChange={(on) => void act(on ? "enable" : "disable")}
        />
      </div>
      <div role="status" className="flex min-w-0 flex-col gap-2 text-sm text-muted-foreground">
        <p>{description(status, !!downloadUrl)}</p>
        {phase === "downloading" && total > 0 && (
          <progress
            aria-label="下载进度"
            className="w-full accent-primary"
            max={total}
            value={downloaded}
          />
        )}
        {notes && <p className="whitespace-pre-line [overflow-wrap:anywhere]">{notes}</p>}
        {(notice || message) && <p className="text-foreground">{notice ?? message}</p>}
      </div>
      {fallback && (
        <div className="flex flex-wrap items-center justify-end gap-2">
          {downloadUrl && (
            <Button asChild size="sm" variant="outline">
              <a
                href={downloadUrl}
                data-slot="check-update-download"
                target="_blank"
                rel="noopener noreferrer"
              >
                前往下载页
              </a>
            </Button>
          )}
          {phase === "available" && (
            <Button size="sm" onClick={() => void act("download")}>
              下载更新
            </Button>
          )}
          {phase === "ready" && (
            <Button size="sm" onClick={() => void act("install")}>
              安装并重启
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
