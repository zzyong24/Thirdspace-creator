"use client";

/**
 * 执行结果确认卡(T-255a,SPEC 2026-07-11 execution-layer §2 确认门)。
 *
 * 一个 execution 任务(taskType `exec.*`,存储复用 ai_tasks)的全生命周期卡:
 *   queued/running → 轮询 execution.tasks.get + 最新步骤(ai.tasks.steps.list 共 taskId);
 *   awaiting_confirmation → 渲产物清单(文件名/大小/类型;视频缩略后续)+ 三动作:
 *     - 采纳:execution.tasks.confirm —— out/ 产物经 createGeneratedAsset 真入资产库
 *       (产物落 workspaces 不算落库,采纳才入,铁律②);
 *     - 重试:带修改意见重建任务(同 spec + params.retryFeedback/retryOf),卡切换跟踪新 taskId;
 *     - 丢弃:execution.tasks.discard —— 中止 executor + cancelled + 清沙箱;
 *   succeeded → 已采纳(N 个产物入库);failed/cancelled → 诚实错误 + 可重试。
 *
 * 渲染范式对齐 ChatGenerateCard(轮询 task → 确认门 → 终态),挂进 copilot 任务 feed
 * (ai-copilot-content 对 exec.* 任务渲本卡)。
 */

import * as React from "react";
import { BrowserTaskAuthorizationCard } from "./browser-task-authorization-card";
import type { AgenticProposal } from "@creatoros/contract";
import { TaskPartialNotice } from "@/components/ai/task-partial-notice";

import { client } from "@/lib/contract-client";

const POLL_INTERVAL_MS = 4000;
function isPollingTask(task: WireExecutionTask) {
  if(task.authorizationStatus) return false;
  return task.executionTaskId && task.runtimeStatus
    ? ["queued", "running", "retry_wait", "pause_requested", "cancel_requested"].includes(task.runtimeStatus)
    : task.status === "queued" || task.status === "running";
}
const MAX_POLLS = 450; // ~30 分钟 —— 渲染类 executor 可达分钟级(3 分钟成片≈3-10 分钟)
const MAX_READ_FAILURES = 3;

interface WireArtifact {
  path: string;
  fileName: string;
  size: number;
  mimeType: string | null;
}

interface WireExecutionTask {
  id: string;
  executionTaskId?: string;
  runtimeStatus?: string;
  authorizationStatus?: "awaiting_authorization" | "authorized_pending";
  status:
    | "queued"
    | "running"
    | "awaiting_confirmation"
    | "succeeded"
    | "failed"
    | "cancelled"
    | "partial";
  execType: string;
  spec: {
    taskType: string;
    goal: string;
    inputs: { assetId: string; mountAs: string }[];
    params: Record<string, unknown>;
    constraints: Record<string, unknown>;
  };
  manifest: {
    taskType: string;
    artifacts: WireArtifact[];
    proposals?: AgenticProposal[];
    summary: string;
    meta?: Record<string, unknown>;
  } | null;
  adoptedAssetIds: string[];
  errorMessage: string | null;
}

export type ExecutionTaskUpdate = Pick<
  WireExecutionTask,
  "id" | "status" | "adoptedAssetIds" | "spec" | "errorMessage"
>;

/** 字节数 → 人话(B/KB/MB;诚实保留一位小数)。 */
export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function kindLabel(mimeType: string | null): string {
  const base = (mimeType ?? "").split(";", 1)[0]!.trim().toLowerCase();
  if (base.startsWith("video/")) return "视频";
  if (base.startsWith("image/")) return "图片";
  if (base.startsWith("audio/")) return "音频";
  if (base === "application/x-subrip" || base === "text/vtt") return "字幕";
  if (base === "application/json") return "JSON";
  if (base.startsWith("text/")) return "文本";
  return "文件";
}

interface ExecutionTaskCardProps {
  taskId: string;
  /** 重试新建执行任务时继续保留项目归属，避免新任务脱离制作页恢复查询。 */
  projectId?: string;
  /** 卡片内部重试会换 taskId；通知外层一起改跟踪目标。 */
  onTaskIdChange?: (taskId: string) => void;
  /** 长渲染任务沿用外层退避策略，由任务卡统一跟踪到终态。 */
  pollDelay?: (attempt: number) => number;
  /** 制作方式切换时保留同一个跟踪器，隐藏期间不读取步骤或加载媒体。 */
  trackingOnly?: boolean;
  /** 轮询和动作的状态回传，页面只消费结果。 */
  onTaskUpdate?: (task: ExecutionTaskUpdate) => void;
}

export function ExecutionTaskCard(props: ExecutionTaskCardProps) {
  // 外层切换 taskId 时以 key 物理重建内部跟踪状态，避免旧任务状态滞留。
  return <ExecutionTaskCardBody key={props.taskId} {...props} />;
}

function ExecutionTaskCardBody({
  taskId: initialTaskId,
  projectId,
  onTaskIdChange,
  onTaskUpdate,
  pollDelay,
  trackingOnly = false,
}: ExecutionTaskCardProps) {
  // 仅历史未映射任务重建后切换 taskId；持久任务沿用原执行。
  const [taskId, setTaskId] = React.useState(initialTaskId);
  const [task, setTask] = React.useState<WireExecutionTask | null>(null);
  const [lastStep, setLastStep] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState<"" | "confirm" | "discard" | "retry">(
    "",
  );
  const [actionError, setActionError] = React.useState<string | null>(null);
  const [readError, setReadError] = React.useState<string | null>(null);
  const [pollEpoch, setPollEpoch] = React.useState(0);
  const commandKey = React.useRef<{command:string;key:string} | null>(null);
  const [retryOpen, setRetryOpen] = React.useState(false);
  const [retryFeedback, setRetryFeedback] = React.useState("");

  const notify = React.useRef(onTaskUpdate);
  const skipSteps = React.useRef(trackingOnly);
  React.useLayoutEffect(() => {
    notify.current = onTaskUpdate;
    skipSteps.current = trackingOnly;
    return () => { notify.current = undefined; };
  }, [onTaskUpdate, trackingOnly]);

  // 父组件重绘不重启轮询。每次只安排一轮，任务切换或重新发命令后忽略过期回包。
  React.useEffect(() => {
    let abandoned = false;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function refresh(attempt: number) {
      let current: WireExecutionTask | undefined;
      try {
        current = (await client.getExecutionTask({
          params: { taskId }, query: undefined, body: undefined,
        })) as unknown as WireExecutionTask;
      } catch (cause) {
        if (abandoned) return;
        const denied = cause && typeof cause === "object" && "status" in cause &&
          [401, 403, 404].includes(Number(cause.status));
        if (denied || ++failures >= MAX_READ_FAILURES) {
          if (denied) {
            setTask(null);
            setLastStep(null);
          }
          setReadError(denied ? "任务不存在或当前工作区无权访问。" : "暂时无法读取任务进度，请稍后重新核对。");
          return;
        }
      }
      if (abandoned) return;
      if (current) {
        failures = 0;
        setTask(current);
        notify.current?.(current);
        if (!isPollingTask(current)) return;
        if (attempt > 0 && !skipSteps.current) {
          try {
            const steps = await client.listTaskSteps({
              params: { taskId }, query: undefined, body: undefined,
            });
            const last: unknown = Array.isArray(steps) ? steps.at(-1) : null;
            if (!abandoned && last && typeof last === "object" && "text" in last && typeof last.text === "string") {
              setLastStep(last.text);
            }
          } catch {
            // 步骤文案读取失败不能中断正在运行的任务。
          }
        }
      }
      if (abandoned || (!pollDelay && attempt >= MAX_POLLS)) return;
      timer = setTimeout(() => void refresh(attempt + 1), pollDelay?.(attempt) ?? POLL_INTERVAL_MS);
    }
    void refresh(0);
    return () => {
      abandoned = true;
      clearTimeout(timer);
    };
  }, [taskId, pollDelay, pollEpoch]);

  const adopt = React.useCallback(async () => {
    setBusy("confirm");
    setActionError(null);
    try {
      const t = (await client.confirmExecutionTask({
        params: { taskId },
        query: undefined,
        body: undefined,
      })) as unknown as WireExecutionTask;
      setTask(t);
      notify.current?.(t);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : "采纳失败,请重试",
      );
    } finally {
      setBusy("");
    }
  }, [taskId]);

  const discard = React.useCallback(async () => {
    setBusy("discard");
    setActionError(null);
    try {
      const t = (await client.discardExecutionTask({
        params: { taskId },
        query: undefined,
        body: undefined,
      })) as unknown as WireExecutionTask;
      setTask(t);
      notify.current?.(t);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : "丢弃失败,请重试",
      );
    } finally {
      setBusy("");
    }
  }, [taskId]);

  const command = React.useCallback(async (action: "resume" | "retry" | "cancel") => {
    if (!task?.executionTaskId) return;
    setBusy(action === "cancel" ? "discard" : "retry");
    setActionError(null);
    if (commandKey.current?.command !== action) commandKey.current = {command:action,key:crypto.randomUUID()};
    try {
      await client.commandExecutionTasks({params:undefined,query:undefined,body:{taskIds:[task.executionTaskId],command:action,idempotencyKey:commandKey.current.key}});
      commandKey.current = null;
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "操作未完成，请重试");
    } finally {
      setPollEpoch(value => value + 1);
      setBusy("");
    }
  }, [task]);

  // 重试 = 带修改意见重建任务(同 spec + retryFeedback/retryOf 进 params),卡切换跟踪新任务。
  const retry = React.useCallback(async () => {
    if (!task || task.executionTaskId) return;
    setBusy("retry");
    setActionError(null);
    try {
      const created = (await client.createExecutionTask({
        params: undefined,
        query: undefined,
        body: {
          // wire 层 spec 的 taskType 是 string(服务端已按契约枚举收口),此处原样回传
          // 重建 —— 收窄由服务端 zod 再校验,前端不复刻枚举(单一真值在契约)。
          spec: {
            ...task.spec,
            params: {
              ...task.spec.params,
              ...(retryFeedback.trim()
                ? { retryFeedback: retryFeedback.trim() }
                : {}),
              retryOf: taskId,
            },
          } as never,
          ...(projectId ? { projectId } : {}),
        },
      })) as unknown as WireExecutionTask;
      setRetryOpen(false);
      setRetryFeedback("");
      setTask(created);
      setLastStep(null);
      setTaskId(created.id);
      onTaskIdChange?.(created.id);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : "重试失败,请稍后再试",
      );
    } finally {
      setBusy("");
    }
  }, [task, taskId, retryFeedback, projectId, onTaskIdChange]);

  const runtimeStatus = task?.executionTaskId ? task.runtimeStatus : undefined;
  const status = task?.authorizationStatus ? task.authorizationStatus : runtimeStatus && ["paused", "waiting_user", "unknown_result", "blocked", "pause_requested", "cancel_requested", "partial"].includes(runtimeStatus) ? runtimeStatus : task?.status ?? "queued";
  const artifacts = task?.manifest?.artifacts ?? [];
  const proposals = task?.manifest?.proposals ?? [];
  const videoArtifacts = artifacts.filter((artifact) =>
    (artifact.mimeType ?? "").toLowerCase().startsWith("video/"),
  );
  const visualReview = React.useMemo(() => {
    const raw = task?.manifest?.meta?.visualReview;
    if (!raw || typeof raw !== "object") return null;
    const value = raw as Record<string, unknown>;
    if (value.status !== "reviewed" && value.status !== "unavailable" && value.status !== "skipped") return null;
    const issues = Array.isArray(value.issues)
      ? value.issues.filter(
          (item): item is Record<string, unknown> =>
            !!item && typeof item === "object" && typeof (item as Record<string, unknown>).message === "string",
        )
      : [];
    return {
      status: value.status,
      verdict: value.status === "reviewed" ? value.verdict === "warn" ? "warn" : "pass" : null,
      summary: typeof value.summary === "string" ? value.summary : value.status === "reviewed" ? "视觉审核已完成。" : "尚未取得完整视觉审核结果；成片已保留。",
      issues,
    };
  }, [task?.manifest?.meta]);
  if (trackingOnly) return null;
  if (readError) {
    return (
      <div role="alert" className="text-sm text-destructive">
        {readError}
        <button type="button" className="ml-2 underline" onClick={() => {
          setReadError(null);
          setPollEpoch(value => value + 1);
        }}>重新读取任务</button>
      </div>
    );
  }
  const previewUrl = (artifact: WireArtifact) =>
    `/api/v1/local/execution-preview/${encodeURIComponent(taskId)}/${artifact.path
      .split("/")
      .map(encodeURIComponent)
      .join("/")}`;

  return (
    <div
      data-slot="execution-task-card"
      data-status={status}
      className="mt-1 flex w-full flex-col gap-1.5 rounded-[10px] border border-border bg-surface p-2.5"
    >
      <span className="text-[10px] font-medium uppercase tracking-wide text-brand">
        执行任务 · {task?.execType ?? "…"}
      </span>
      {task?.spec.goal ? (
        <p className="text-[12px] leading-snug text-foreground">
          {task.spec.goal}
        </p>
      ) : null}

      {status === "queued" || status === "running" ? (
        <div
          data-slot="execution-task-running"
          className="flex items-center gap-2 text-[12px] text-muted-foreground"
        >
          <span className="size-3.5 shrink-0 animate-spin rounded-full border-2 border-brand border-t-transparent" />
          {lastStep ?? (status === "queued" ? "排队中…" : "执行中…")}
        </div>
      ) : null}

      <TaskPartialNotice visible={status === "partial"} />
      {status === "partial" && task?.manifest?.summary ? <p className="whitespace-pre-wrap break-words text-sm text-foreground">{task.manifest.summary}</p> : null}

      {status === "awaiting_confirmation" ? (
        <div data-slot="execution-task-review" className="flex flex-col gap-1.5">
          {task?.manifest?.summary ? (
            <p className="text-[11px] text-muted-foreground">
              {task.manifest.summary}
            </p>
          ) : null}
          {proposals.length > 0 ? (
            <div data-slot="execution-task-proposals" className="flex flex-col gap-2">
              <p className="text-[11px] text-muted-foreground">以下 {proposals.length} 条建议尚未生效，采纳后才会写入知识库或修改素材标签。</p>
              {proposals.map((proposal) => (
                <article key={proposal.proposalId} className="min-w-0 rounded-md border border-border bg-surface-subtle p-2 text-[11px]">
                  {proposal.kind === "knowledge.create" ? (
                    <>
                      <p className="font-medium text-foreground">知识建议 · {proposal.content.title}</p>
                      <div className="mt-1 whitespace-pre-wrap break-words text-foreground">{proposal.content.note}</div>
                      <p className="mt-2 whitespace-pre-wrap break-words text-muted-foreground">来源说明：{proposal.content.sourceNote || "未提供"}</p>
                    </>
                  ) : (
                    <>
                      <p className="font-medium text-foreground">素材标签建议 · {proposal.tag}</p>
                      <p className="mt-1 text-muted-foreground">目标素材 ID：</p>
                      <ul className="list-disc pl-4 text-foreground">
                        {proposal.targets.map(target => <li key={target.assetId} className="break-all">{target.assetId}</li>)}
                      </ul>
                    </>
                  )}
                  <p className="mt-2 text-muted-foreground">来源证据：</p>
                  <ul className="list-disc pl-4 text-muted-foreground">
                    {proposal.source.evidenceRefs.map((ref, index) => <li key={`${index}:${ref}`} className="whitespace-pre-wrap break-all">{ref}</li>)}
                  </ul>
                </article>
              ))}
            </div>
          ) : null}
          {visualReview ? (
            <div
              data-slot="execution-task-visual-review"
              className={`rounded-md border p-2 text-[11px] ${
                visualReview.status !== "reviewed" || visualReview.verdict === "warn"
                  ? "border-warning/40 bg-warning/10 text-foreground"
                  : "border-success/40 bg-success/10 text-foreground"
              }`}
            >
              <p className="font-medium">
                {visualReview.status !== "reviewed" ? "视觉审核未完成" : visualReview.verdict === "warn" ? "视觉审核发现可优化项" : "视觉审核通过"}
              </p>
              <p className="mt-0.5 text-muted-foreground">{visualReview.summary}</p>
              {visualReview.issues.length > 0 ? (
                <ul className="mt-1 list-disc space-y-0.5 pl-4">
                  {visualReview.issues.map((issue, index) => (
                    <li key={`${String(issue.code ?? "issue")}:${index}`}>
                      {String(issue.message)}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
          {videoArtifacts.map((artifact) => (
            <div key={`preview:${artifact.path}`} className="flex flex-col gap-1">
              <video
                data-slot="execution-task-video-preview"
                src={previewUrl(artifact)}
                controls
                preload="metadata"
                className="max-h-[420px] w-full rounded-md bg-black object-contain"
              />
              <p className="text-[10px] text-muted-foreground">
                先预览，再决定是否采纳；预览不会把文件写入素材库。
              </p>
            </div>
          ))}
          {artifacts.length === 0 ? (proposals.length > 0 ? null : (
            <p className="text-[11px] text-muted-foreground">
              (本次执行没有产出文件)
            </p>
          )) : (
            <ul
              data-slot="execution-task-artifacts"
              className="flex flex-col gap-1 rounded-md border border-border bg-surface-subtle p-1.5"
            >
              {artifacts.map((a) => (
                <li
                  key={a.path}
                  data-slot="execution-task-artifact"
                  className="flex items-center justify-between gap-2 text-[11px]"
                >
                  <span
                    className="min-w-0 truncate text-foreground"
                    title={a.path}
                  >
                    {a.fileName}
                  </span>
                  <span className="shrink-0 text-muted-foreground">
                    {kindLabel(a.mimeType)} · {formatSize(a.size)}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {artifacts.length > 0 || proposals.length === 0 ? (
            <p className="text-[10px] text-muted-foreground">
              产物暂存沙箱,未入素材库 —— 采纳才落库(可重试/丢弃)。
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              data-slot="execution-task-adopt"
              disabled={busy !== "" || (artifacts.length === 0 && proposals.length === 0)}
              onClick={() => void adopt()}
              className="inline-flex h-7 items-center rounded-control bg-brand px-3 text-[11px] font-medium text-brand-foreground hover:bg-brand/90 disabled:opacity-50"
            >
              {busy === "confirm" ? "采纳中…" : proposals.length > 0 ? "采纳建议" : "采纳进素材库"}
            </button>
            {!task?.executionTaskId ? <button
              type="button"
              data-slot="execution-task-retry"
              disabled={busy !== ""}
              onClick={() => setRetryOpen((v) => !v)}
              className="inline-flex h-7 items-center rounded-control border border-border px-3 text-[11px] font-medium text-foreground hover:bg-surface-subtle disabled:opacity-50"
            >
              重试
            </button> : null}
            <button
              type="button"
              data-slot="execution-task-discard"
              disabled={busy !== ""}
              onClick={() => void discard()}
              className="inline-flex h-7 items-center rounded-control border border-border px-3 text-[11px] font-medium text-destructive hover:bg-surface-subtle disabled:opacity-50"
            >
              {busy === "discard" ? "丢弃中…" : "丢弃"}
            </button>
          </div>
        </div>
      ) : null}

      {!task?.executionTaskId && retryOpen &&
      (status === "awaiting_confirmation" ||
        status === "failed" ||
        status === "cancelled") ? (
        <div data-slot="execution-task-retry-form" className="flex flex-col gap-1">
          <textarea
            data-slot="execution-task-retry-feedback"
            value={retryFeedback}
            onChange={(e) => setRetryFeedback(e.target.value)}
            placeholder="修改意见(可选):这次哪里不对、想怎么改…"
            rows={2}
            className="w-full resize-none rounded-md border border-border bg-surface p-1.5 text-[11px] text-foreground"
          />
          <button
            type="button"
            data-slot="execution-task-retry-submit"
            disabled={busy !== ""}
            onClick={() => void retry()}
            className="inline-flex h-7 w-fit items-center rounded-control bg-brand px-3 text-[11px] font-medium text-brand-foreground hover:bg-brand/90 disabled:opacity-50"
          >
            {busy === "retry" ? "重建任务中…" : "按意见重跑"}
          </button>
        </div>
      ) : null}

      {status === "succeeded" ? (
        <p data-slot="execution-task-done" className="text-[12px] text-success">
          {task?.manifest?.meta?.dryRun === true ? "✓ 预演完成，未写入知识或素材标签。" : proposals.length > 0 ? `✓ 已采纳 ${proposals.length} 条建议。` : `✓ 已把 ${task?.adoptedAssetIds.length ?? 0} 个成果收进素材库。`}
          {task?.manifest?.meta?.dryRun === true && task.manifest.summary ? <span className="mt-1 block whitespace-pre-wrap text-muted-foreground">{task.manifest.summary}</span> : null}
          {task?.manifest?.meta?.dryRun !== true && proposals.length > 0 && (task?.adoptedAssetIds.length ?? 0) > 0 ? `另有 ${task!.adoptedAssetIds.length} 个成果已收进素材库。` : null}
        </p>
      ) : null}

      {status === "failed" || status === "cancelled" ? (
        <div data-slot="execution-task-error" className="flex flex-col gap-1">
          <p className="text-[12px] leading-relaxed text-destructive">
            {status === "cancelled"
              ? "任务已取消。"
              : "这一步没跑成，可以重试。"}
          </p>
          {(!task?.executionTaskId || status === "failed") ? <button
            type="button"
            data-slot="execution-task-retry"
            disabled={busy !== ""}
            onClick={() => task?.executionTaskId ? void command("retry") : setRetryOpen((v) => !v)}
            className="inline-flex h-6 w-fit items-center rounded-control border border-border px-2.5 text-[11px] font-medium text-foreground hover:bg-surface-subtle disabled:opacity-50"
          >
            重试
          </button> : null}
        </div>
      ) : null}

      {["paused", "waiting_user", "unknown_result", "blocked", "pause_requested", "cancel_requested"].includes(status) ? (
        <div data-slot="execution-task-recovery" className="flex flex-col gap-2 text-[12px]">
          <p>{status === "unknown_result" ? "上一步可能已经执行，结果待核对。为避免重复操作，当前不能重跑。" : status === "paused" ? "任务已暂停，继续后沿用原进度和剩余预算。" : status === "waiting_user" ? "任务需要你处理登录、模型配置或权限问题后才能继续。" : status === "pause_requested" ? "正在暂停，等待当前操作结束。" : status === "cancel_requested" ? "正在结束任务。" : "任务被阻断，暂时无法继续。"}</p>
          {status === "waiting_user" ? <a href="/settings?highlight=web-session-vault" className="underline">管理网站登录</a> : null}
          <div className="flex gap-2">
            {["paused", "waiting_user"].includes(status) ? <button disabled={busy !== ""} onClick={() => void command("resume")} className="rounded-control border border-border px-3 py-1">继续任务</button> : null}
            {["paused", "waiting_user", "unknown_result"].includes(status) ? <button disabled={busy !== ""} onClick={() => void command("cancel")} className="rounded-control border border-border px-3 py-1">结束任务</button> : null}
          </div>
        </div>
      ) : null}

      {["awaiting_authorization","authorized_pending"].includes(status) ? <BrowserTaskAuthorizationCard authorized={status === "authorized_pending"} taskId={taskId} suggestion={task?.spec.params.browserAuthorization} onSettled={async()=>{setPollEpoch(value=>value+1);}}/> : null}
      {actionError ? (
        <p
          data-slot="execution-task-action-error"
          className="text-[11px] text-destructive"
        >
          {actionError}
        </p>
      ) : null}
    </div>
  );
}
