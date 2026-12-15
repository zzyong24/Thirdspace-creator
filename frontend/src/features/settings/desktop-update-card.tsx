"use client";

import { CheckCircle2, Download, Loader2, RefreshCw } from "lucide-react";
import { ProgressBar } from "@/components/project/progress-bar";
import { SectionCard } from "@/components/project/section-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  postponeDesktopUpdate,
  requestDesktopUpdate,
  updateModes,
  useDesktopUpdate,
  type DesktopUpdateStatus,
  type UpdateMode,
  type UpdateSnapshot,
} from "@/lib/desktop-update-client";
import { PACKAGE_DOWNLOAD_URL } from "@/lib/desktop-updater";

const modes: Record<UpdateMode, string> = {
  auto: "自动检查并下载",
  notify: "有新版时提醒我",
  manual: "仅手动检查",
};

function formatBytes(bytes: number) {
  const unit = bytes >= 1024 ** 3 ? 3 : bytes >= 1024 ** 2 ? 2 : bytes >= 1024 ? 1 : 0;
  return Number((bytes / 1024 ** unit).toFixed(1)) + " " + ["B", "KB", "MB", "GB"][unit];
}

function versionLabel(version: string) {
  return version.startsWith("v") ? version : "v" + version;
}

/** 手动兜底只用当前包自带的品牌页，旧清单和桌面事件都不能指定下载地址。 */
function DownloadPage({legacy = false}: {legacy?: boolean}) {
  return PACKAGE_DOWNLOAD_URL ? (
    <Button asChild variant="outline" size="sm">
      <a href={PACKAGE_DOWNLOAD_URL} data-slot="check-update-download" target="_blank" rel="noopener noreferrer">
        <Download aria-hidden="true" />
        {legacy ? "去官网下载" : "下载完整安装包"}
      </a>
    </Button>
  ) : <span className="text-xs text-muted-foreground">请联系授权方获取完整安装包。</span>;
}

function Transfer({status, speed}: {status: DesktopUpdateStatus; speed: number | null}) {
  const {phase, incremental, downloadedBytes, totalBytes, fullBytes} = status;
  const inProgress = phase === "downloading" || phase === "paused";
  return (
    <div className="flex flex-col gap-2 text-xs text-muted-foreground">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Badge variant="secondary">{incremental ? "增量更新" : "完整更新"}</Badge>
        {totalBytes > 0 && (
          <span className="tabular-nums">
            {inProgress ? formatBytes(downloadedBytes) + " / " : "下载量 "}{formatBytes(totalBytes)}
          </span>
        )}
        {speed !== null && speed > 0 && phase === "downloading" && <span>{formatBytes(speed)}/秒</span>}
        {incremental && fullBytes > totalBytes && totalBytes > 0 && (
          <span className="text-success">节省 {formatBytes(fullBytes - totalBytes)}</span>
        )}
      </div>
      {inProgress && totalBytes > 0 && (
        <ProgressBar value={downloadedBytes} max={totalBytes} label={phase === "paused" ? "已暂停" : "正在下载更新"} showValue />
      )}
    </div>
  );
}

function UpdateActions({snapshot}: {snapshot: UpdateSnapshot}) {
  const {status, busy, legacy} = snapshot;
  const action = requestDesktopUpdate;
  if (legacy?.kind === "available") return <DownloadPage legacy />;
  if (legacy?.kind === "error" || legacy?.kind === "unavailable") return <DownloadPage />;
  if (!status) return null;

  switch (status.phase) {
    case "available":
    case "paused":
      return <Button type="button" size="sm" disabled={!!busy} onClick={() => void action("download")}>
        <Download aria-hidden="true" />{status.phase === "paused" ? "继续下载" : "下载更新"}
      </Button>;
    case "downloading":
      return <Button type="button" size="sm" variant="outline" disabled={busy === "pause"} onClick={() => void action("pause")}>暂停</Button>;
    case "error":
      return <>
        <DownloadPage />
        <Button type="button" size="sm" disabled={!!busy} onClick={() => void action(status.canResume ? "download" : "check")}>
          {status.canResume ? "重试下载" : "重新检查"}
        </Button>
      </>;
    case "ready":
      return <>
        {!status.installOnExit && (
          <Button type="button" size="sm" variant="ghost" disabled={!!busy || snapshot.snoozed} onClick={postponeDesktopUpdate}>
            {snapshot.snoozed ? "已暂缓提醒" : "稍后提醒"}
          </Button>
        )}
        <Button type="button" size="sm" variant="outline" disabled={!!busy}
          onClick={() => void action(status.installOnExit ? "cancelDefer" : "defer")}>
          {status.installOnExit ? "取消预约" : "退出时安装"}
        </Button>
        <Button type="button" data-slot="check-update-install" size="sm" disabled={!!busy} onClick={() => void action("install")}>
          重启并更新
        </Button>
      </>;
    default:
      return null;
  }
}

export function DesktopUpdatePanel({snapshot}: {snapshot: UpdateSnapshot}) {
  const {desktop, currentVersion, status, legacy, error, busy, speed} = snapshot;
  if (!desktop) {
    return (
      <SectionCard title="软件更新" action={<Badge data-slot="check-update-badge" variant="outline">桌面端专属</Badge>}>
        <p data-slot="check-update-card" data-desktop="false" className="text-sm text-muted-foreground">
          网页版随页面加载最新版，无需手动更新。
        </p>
      </SectionCard>
    );
  }
  const phase = status?.phase;
  const checking = phase === "checking" || busy === "check";
  const checkable = !phase || ["idle", "unavailable", "current", "checking", "available", "ready", "paused"].includes(phase);
  const legacyAvailable = legacy?.kind === "available" ? legacy.info : null;
  const transfer = status && ["available", "downloading", "paused", "ready"].includes(status.phase);
  const version = legacyAvailable?.latestVersion ?? status?.version;
  const notes = legacyAvailable?.releaseNotes ?? status?.notes;
  const warning = error ?? (legacy?.kind === "error" ? legacy.message : legacy?.kind === "unavailable"
    ? "当前安装包暂不支持检查更新。" : phase === "error" ? status?.message || "更新失败，请重试或下载完整安装包。" : null);
  const current = phase === "current" || legacy?.kind === "uptodate";
  return (
    <SectionCard title="软件更新" action={
      <Badge data-slot="check-update-badge" data-status="desktop" variant="outline">
        <span data-slot="app-version">{currentVersion ? versionLabel(currentVersion) : "桌面端"}</span>
      </Badge>
    }>
      <div data-slot="check-update-card" data-desktop="true" className="flex min-w-0 flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          {status ? (
            <label className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
              更新方式
              <select aria-label="更新方式" value={status.mode} disabled={!!busy || phase === "installing"}
                className="h-8 max-w-full rounded-control border border-input bg-surface px-2 text-sm"
                onChange={event => void requestDesktopUpdate("setMode", event.target.value as UpdateMode)}>
                {updateModes.map(mode => <option key={mode} value={mode}>{modes[mode]}</option>)}
              </select>
            </label>
          ) : <span className="text-sm text-muted-foreground">检查是否有新版</span>}
          {checkable && !status?.installOnExit && (
            <Button type="button" variant="outline" size="sm" data-slot="check-update-action"
              disabled={checking || !!busy} onClick={() => void requestDesktopUpdate("check")}>
              {checking ? <Loader2 aria-hidden="true" className="animate-spin" /> : <RefreshCw aria-hidden="true" />}
              {checking ? "检查中…" : "检查更新"}
            </Button>
          )}
        </div>
        {status?.mode === "auto" && phase !== "ready" && (
          <p className="text-xs text-muted-foreground">新版下载完成后会提醒你，重启时间由你决定。</p>
        )}
        {(legacyAvailable || transfer) && (
          <div data-slot="check-update-available" className="flex min-w-0 flex-col gap-2 rounded-md border border-border bg-surface-subtle p-3">
            <p role="status" className="break-words font-medium">
              {phase === "ready" ? "更新已就绪" : phase === "paused" ? "下载已暂停" : phase === "downloading" ? "正在下载" : "发现新版本"}
              {version ? " " + versionLabel(version) : ""}
            </p>
            {notes && <p className="max-h-32 overflow-y-auto text-xs leading-relaxed whitespace-pre-line text-muted-foreground [overflow-wrap:anywhere]">{notes}</p>}
            {transfer && status && <Transfer status={status} speed={speed} />}
            {phase === "ready" && (
              <p className="text-xs text-muted-foreground">
                {status?.installOnExit
                  ? "已预约退出时安装。退出时将再次检查稿件和任务。"
                  : "请先保存稿件并等待任务结束。更新会重启软件。"}
              </p>
            )}
          </div>
        )}
        {warning ? (
          <p data-slot="check-update-feedback" data-tone="error" role="alert" className="text-xs text-destructive [overflow-wrap:anywhere]">{warning}</p>
        ) : current && !checking ? (
          <p data-slot="check-update-feedback" data-tone="uptodate" role="status" className="flex items-center gap-1 text-xs text-success">
            <CheckCircle2 aria-hidden="true" className="size-3.5" />{!legacy && status?.message ? status.message : "已是最新版。"}
          </p>
        ) : status?.message && !legacy ? (
          <p role="status" className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{status.message}</p>
        ) : null}
        <div className="flex flex-wrap justify-end gap-2 empty:hidden">
          <UpdateActions snapshot={snapshot} />
        </div>
      </div>
    </SectionCard>
  );
}

export function DesktopUpdateCard() {
  return <DesktopUpdatePanel snapshot={useDesktopUpdate()} />;
}
