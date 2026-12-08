"use client";

import * as React from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Circle,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Sparkles,
} from "lucide-react";
import type { ProjectPreparationStep, ProjectPreparationStepStatus, ProjectSource } from "@creatoros/contract";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import * as projectPreparationModule from "./project-preparation-context";
import * as draftChatRequestModule from "./draft-chat-request";

const readProjectPreparation = (() => {
  try {
    return typeof projectPreparationModule.useProjectPreparation === "function"
      ? projectPreparationModule.useProjectPreparation
      : () => null;
  } catch {
    return () => null;
  }
})();

const readDraftChatRequest = (() => {
  try {
    return typeof draftChatRequestModule.useDraftChatRequest === "function"
      ? draftChatRequestModule.useDraftChatRequest
      : () => ({ openChat: () => {} });
  } catch {
    return () => ({ openChat: () => {} });
  }
})();

const ORIGIN_LABEL: Record<ProjectSource, string> = {
  manual: "手动新建",
  topic: "来自选题",
  radar: "内容雷达来源",
  imported: "真实导入作品",
  assistant: "来自助手",
  quick_create: "快速创作",
};

const STEP_LABEL: Record<ProjectPreparationStep["name"], string> = {
  transcript: "转写正文",
  source_draft: "来源拆解与初稿",
  brief: "资料补全",
};

const ACTIVE_STATUSES: ReadonlySet<ProjectPreparationStepStatus> = new Set([
  "pending",
  "queued",
  "running",
  "waiting_user",
  "candidate_ready",
  "failed",
  "blocked",
  "unknown_result",
  "paused",
]);

const ERROR_STATUSES: ReadonlySet<ProjectPreparationStepStatus> = new Set([
  "failed",
  "blocked",
  "waiting_user",
  "unknown_result",
]);

function humanizeError(message: string | null | undefined): string {
  const raw = (message ?? "").trim();
  if (!raw) return "来源准备需要你处理";
  if (
    /DouyinNotLoggedInError|TRANSCRIBE_LOGIN_REQUIRED|DOUYIN_FAVORITES_SESSION_EXPIRED|未检测到抖音创作者中心登录态|(?:^|[^A-Z_])LOGIN_REQUIRED(?:[^A-Z_]|$)/.test(
      raw,
    ) &&
    !/\bCODEX_[A-Z_]+\b/.test(raw)
  ) {
    return "需要抖音登录态，可去「设置 → 账户」扫码登录，或直接手工补逐字稿";
  }
  return raw.replace(/^[A-Za-z][A-Za-z0-9_]*Error:\s*/, "") || raw;
}

export interface ProjectPreparationStripProps {
  readonly projectId: string;
  readonly origin?: ProjectSource;
  readonly isEmptyScript: boolean;
  readonly onOpenDetails: () => void;
}

/**
 * 3 档智能来源准备条 + 内容雷达空稿 3 步过渡引导卡：
 * - 普通手动无来源且无异常项目：主画布零占位，完全不打扰写稿；
 * - 有外部来源 / 运行中 / 待采纳 / 失败：顶栏下 1 行紧凑进度条 + 当前最紧迫动作直达；
 * - 雷达/来源项目且主脚本仍为空时：在空稿上方给 3 步清晰引导（支持一键跳过直接手写）。
 */
export function ProjectPreparationStrip({
  projectId,
  origin = "manual",
  isEmptyScript,
  onOpenDetails,
}: ProjectPreparationStripProps) {
  const state = readProjectPreparation();
  const { openChat } = readDraftChatRequest();
  const [dismissedEmptyGuide, setDismissedEmptyGuide] = React.useState(false);
  const [actionError, setActionError] = React.useState<string | null>(null);
  const [manualOpen, setManualOpen] = React.useState(false);
  const [manualText, setManualText] = React.useState("");
  const [selectedRefId, setSelectedRefId] = React.useState("");

  const preparation = state?.projectId === projectId ? state.preparation : null;
  const readError = state?.projectId === projectId ? state.error : null;

  const run = React.useCallback(async (fn: () => Promise<unknown>) => {
    setActionError(null);
    try {
      await fn();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "操作未完成，请打开详情核对。");
    }
  }, []);

  if (!state) return null;

  const refs = preparation?.sourceReferences ?? [];
  const steps = preparation?.steps ?? [];
  const hasSources = refs.length > 0;
  const isRegistered = preparation?.registration === "registered";
  const hasErrorStep = steps.some((step) => ERROR_STATUSES.has(step.status));
  const hasRunningStep = steps.some((step) => step.status === "running" || step.status === "queued");
  const hasPendingCandidate =
    (preparation?.candidates ?? []).some((candidate) => candidate.status === "pending") ||
    steps.some((step) => step.status === "candidate_ready");
  const hasActiveStep = steps.some((step) => ACTIVE_STATUSES.has(step.status));
  const doneCount = steps.filter((step) => step.status === "done" || step.status === "not_required").length;

  // 状态 A：普通手动无来源、未登记、无错误 → 主画布彻底零占用。
  if (!readError && !isRegistered && !hasSources) {
    return null;
  }

  // 已全部完成且无待采纳候选、无错误 → 静默收进资料/来源面板，不长期占主画布。
  if (!readError && isRegistered && !hasActiveStep && !hasPendingCandidate) {
    return null;
  }

  const transcriptStep = steps.find((step) => step.name === "transcript");
  const canProvideTranscript = Boolean(
    isRegistered &&
      transcriptStep?.availableActions.includes("provide_transcript") &&
      refs.length > 0,
  );
  const chosenRef =
    refs.find((ref) => ref.id === selectedRefId) ?? (refs.length === 1 ? refs[0] : null);
  const retryableStep = steps.find(
    (step) =>
      step.availableActions.includes("retry") ||
      step.availableActions.includes("resume") ||
      step.availableActions.includes("check_result"),
  );
  const currentStep =
    steps.find((step) => step.status === "running" || step.status === "queued") ??
    steps.find((step) => ERROR_STATUSES.has(step.status)) ??
    steps.find((step) => step.status === "candidate_ready") ??
    steps[0];

  const showEmptyRadarGuide =
    isEmptyScript &&
    !dismissedEmptyGuide &&
    (origin === "radar" || origin === "topic" || hasSources) &&
    (isRegistered || hasSources);

  return (
    <div data-slot="studio-preparation-strip" className="flex flex-col gap-2.5">
      {/* 1 行紧凑来源准备状态条 */}
      <div
        role={readError || hasErrorStep ? "alert" : "status"}
        className={cn(
          "flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3.5 py-2 text-xs",
          readError || hasErrorStep
            ? "border-warning/40 bg-warning-soft/50 text-foreground"
            : hasPendingCandidate
              ? "border-brand/35 bg-brand-soft/60 text-foreground"
              : "border-border bg-surface-subtle/80 text-foreground",
        )}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {readError || hasErrorStep ? (
            <AlertTriangle className="size-3.5 shrink-0 text-warning" aria-hidden="true" />
          ) : hasRunningStep ? (
            <Loader2 className="size-3.5 shrink-0 animate-spin text-brand motion-reduce:animate-none" aria-hidden="true" />
          ) : hasPendingCandidate ? (
            <Sparkles className="size-3.5 shrink-0 text-brand" aria-hidden="true" />
          ) : (
            <Circle className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          )}
          <span className="truncate font-medium">
            {readError
              ? `准备状态暂时无法读取：${readError}`
              : !isRegistered
                ? `${ORIGIN_LABEL[preparation?.origin ?? origin]}（${refs.length} 条来源）· 尚未启动准备`
                : hasPendingCandidate
                  ? `${ORIGIN_LABEL[preparation.origin]} · 候选已就绪，请在右侧编导预览采纳`
                  : hasErrorStep
                    ? humanizeError(currentStep?.lastError?.message ?? preparation.lastError?.message)
                    : currentStep
                      ? `${ORIGIN_LABEL[preparation.origin]} · ${STEP_LABEL[currentStep.name]}（已完成 ${doneCount}/${steps.length}）`
                      : `${ORIGIN_LABEL[preparation.origin]} · 处理中`}
          </span>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {readError ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 gap-1 px-2.5 text-xs"
              disabled={state.busy}
              onClick={() => void run(state.reload)}
            >
              <RefreshCw className="size-3" aria-hidden="true" />
              重新读取
            </Button>
          ) : null}

          {!readError && !isRegistered && preparation?.availableActions.includes("start") ? (
            <Button
              type="button"
              size="sm"
              className="h-7 gap-1 px-2.5 text-xs"
              disabled={state.busy}
              onClick={() => void run(() => state.start(null))}
            >
              <Play className="size-3" aria-hidden="true" />
              启动项目准备
            </Button>
          ) : null}

          {hasPendingCandidate ? (
            <Button
              type="button"
              size="sm"
              className="h-7 gap-1 px-2.5 text-xs"
              onClick={() => openChat({ prefill: "", autoSend: false })}
            >
              去编导采纳
            </Button>
          ) : null}

          {canProvideTranscript ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 px-2.5 text-xs"
              disabled={state.busy}
              onClick={() => setManualOpen((v) => !v)}
            >
              手工补逐字稿
            </Button>
          ) : null}

          {retryableStep && !hasPendingCandidate ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 px-2.5 text-xs"
              disabled={state.busy}
              onClick={() => void run(() => state.start(retryableStep.name))}
            >
              {retryableStep.availableActions.includes("check_result")
                ? "核对原任务"
                : retryableStep.availableActions.includes("resume")
                  ? "继续本步骤"
                  : "重试"}
            </Button>
          ) : null}

          {isRegistered && preparation?.availableActions.includes("pause") ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7 gap-1 px-2 text-xs text-muted-foreground"
              disabled={state.busy}
              onClick={() => void run(() => state.control("pause"))}
            >
              <Pause className="size-3" aria-hidden="true" />
              暂停
            </Button>
          ) : null}

          <button
            type="button"
            onClick={onOpenDetails}
            className="rounded-md px-2 py-1 text-xs font-medium text-brand hover:bg-brand-soft/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            详情
          </button>
        </div>
      </div>

      {actionError ? (
        <p role="alert" className="px-1 text-xs text-destructive">
          {actionError}
        </p>
      ) : null}

      {manualOpen && canProvideTranscript && transcriptStep && preparation?.preparationTaskId ? (
        <div
          data-slot="studio-manual-transcript-form"
          className="space-y-2.5 rounded-xl border border-border bg-surface p-3.5 text-xs"
        >
          <p className="font-medium text-foreground">手工补充来源逐字稿</p>
          {refs.length > 1 ? (
            <select
              aria-label="选择补充逐字稿的来源"
              value={selectedRefId}
              onChange={(e) => setSelectedRefId(e.target.value)}
              className="h-9 w-full rounded-control border border-border bg-surface px-2.5 text-xs"
            >
              <option value="">请选择原始来源</option>
              {refs.map((ref) => (
                <option key={ref.id} value={ref.id}>
                  {ref.url ?? ref.sourceKey}
                </option>
              ))}
            </select>
          ) : null}
          <textarea
            rows={4}
            aria-label="手工逐字稿内容"
            value={manualText}
            onChange={(e) => setManualText(e.target.value)}
            placeholder="粘贴该条视频的逐字稿或原文字幕，提交后自动继续拆解初稿..."
            className="w-full rounded-control border border-border bg-surface p-2.5 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
          <div className="flex items-center justify-end gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setManualOpen(false)}
            >
              取消
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={state.busy || !manualText.trim() || !chosenRef?.sourceDigest}
              onClick={() =>
                void run(async () => {
                  await state.provide({
                    inputMode: "paste",
                    parentTaskId: preparation.preparationTaskId!,
                    referenceId: chosenRef!.id,
                    expectedSourceDigest: chosenRef!.sourceDigest!,
                    expectedStepRevision: transcriptStep.revision,
                    text: manualText,
                  });
                  setManualOpen(false);
                  setManualText("");
                })
              }
            >
              提交并继续拆解
            </Button>
          </div>
        </div>
      ) : null}

      {/* 内容雷达转写 3 阶段过渡居中卡（仅空稿 + 有来源时出现；采纳进脚本后自动退场） */}
      {showEmptyRadarGuide ? (
        <div
          data-slot="studio-radar-empty-guide"
          className="rounded-2xl border border-border bg-surface-subtle/50 p-5"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <p className="text-sm font-semibold text-foreground">
                正在为你准备来自「{ORIGIN_LABEL[preparation?.origin ?? origin]}」的首稿
              </p>
              <p className="text-xs text-muted-foreground">
                转写原文保存在来源资料中；拆解改写后的初稿需要你在右侧编导确认采纳，才会正式写入下方主脚本。
              </p>
            </div>
            <button
              type="button"
              onClick={() => setDismissedEmptyGuide(true)}
              className="shrink-0 text-xs font-medium text-brand underline-offset-4 hover:underline"
            >
              直接手写主脚本 →
            </button>
          </div>

          <ol className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            {(["transcript", "source_draft", "brief"] as const).map((stepName, idx) => {
              const step = steps.find((s) => s.name === stepName);
              const status = step?.status ?? "pending";
              const isDone = status === "done" || status === "not_required";
              const isRun = status === "running" || status === "queued";
              const isReady = status === "candidate_ready";
              const isErr = ERROR_STATUSES.has(status);
              return (
                <li
                  key={stepName}
                  className={cn(
                    "flex items-center gap-2 rounded-xl border px-3 py-2.5 text-xs",
                    isReady
                      ? "border-brand/40 bg-brand-soft/50 text-foreground"
                      : isErr
                        ? "border-warning/40 bg-warning-soft/40 text-foreground"
                        : "border-border bg-surface text-muted-foreground",
                  )}
                >
                  {isDone ? (
                    <CheckCircle2 className="size-4 shrink-0 text-success" aria-hidden="true" />
                  ) : isRun ? (
                    <Loader2 className="size-4 shrink-0 animate-spin text-brand motion-reduce:animate-none" aria-hidden="true" />
                  ) : isErr ? (
                    <AlertTriangle className="size-4 shrink-0 text-warning" aria-hidden="true" />
                  ) : (
                    <span className="flex size-4 shrink-0 items-center justify-center rounded-full border border-border text-[10px] font-semibold">
                      {idx + 1}
                    </span>
                  )}
                  <span className="min-w-0 truncate font-medium text-foreground">
                    {STEP_LABEL[stepName]}
                  </span>
                </li>
              );
            })}
          </ol>
        </div>
      ) : null}
    </div>
  );
}
