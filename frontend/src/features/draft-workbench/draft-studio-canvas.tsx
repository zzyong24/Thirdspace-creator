"use client";

import * as React from "react";
import {
  BookOpen,
  Compass,
  FolderOpen,
  GitBranch,
  Send,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import type { ProjectSource, ScriptReviewReportResource } from "@creatoros/contract";
import type { DraftWorkbenchDeferred } from "./draft-workbench-data";
import { isLegacyIncompleteReview, matchesScriptReview } from "@/lib/script-review-status";
import { useLatestScriptReview } from "./use-latest-script-review";
import { cn } from "@/lib/utils";
import * as draftChatRequestModule from "./draft-chat-request";
import { ProjectPreparationStrip } from "./project-preparation-strip";

const readDraftChatRequest = (() => {
  try {
    return typeof draftChatRequestModule.useDraftChatRequest === "function"
      ? draftChatRequestModule.useDraftChatRequest
      : () => ({ openChat: () => {} });
  } catch {
    return () => ({ openChat: () => {} });
  }
})();

type ActivePanel = "topic" | "materials" | "review" | "publish" | null;

export interface DraftStudioCanvasProps {
  readonly projectId: string;
  readonly projectTitle: string;
  readonly origin?: ProjectSource;
  readonly briefSummary: string;
  readonly isPublished: boolean;
  readonly isEmptyScript: boolean;
  readonly ammoCount: number;
  readonly missingMaterialCount: number;
  readonly hasThesis: boolean;
  readonly reviewVerdict?: "pass" | "risk" | "block" | null;
  readonly reviewStale?: boolean;
  readonly scriptArtifactId?: string | null;
  readonly currentVersion?: number;
  readonly initialReport?: ScriptReviewReportResource | null;
  readonly reviewRead?: DraftWorkbenchDeferred["review"];
  readonly publishedRead?: Promise<boolean | null>;
  readonly materialCountRead?: Promise<number | null>;
  readonly topbarActionSlot?: React.ReactNode;
  readonly pipelineSlot: React.ReactNode;
  readonly topicSlot: React.ReactNode;
  readonly materialsSlot: React.ReactNode;
  readonly scriptSlot: React.ReactNode;
  readonly reviewToolsSlot: React.ReactNode;
  readonly workCreationSlot: React.ReactNode;
  readonly publishSummarySlot?: React.ReactNode;
  readonly publishSlot: React.ReactNode;
}

/**
 * 全新极简白纸创作台容器（Paper-First Studio）：
 * - 打开项目第一眼直达居中主脚本编辑器，彻底消除原先压在脚本上方的 5 块垂直大卡片；
 * - 方向 / 资料与来源准备 / 审阅诊断 / 发布准备 全部收口为顶部单行互斥面板，按需展开；
 * - 被收起的面板以 `hidden` 常驻挂载，100% 保留 React Server Component 流式 Suspense、
 *   本地未保存状态与现有测试契约；
 * - 底部提供轻盈的「AI 编导快捷指令条」，随时一句话直驱右侧常驻编导。
 */
export function DraftStudioCanvas({
  projectId,
  projectTitle,
  origin = "manual",
  briefSummary,
  isPublished,
  isEmptyScript,
  ammoCount,
  missingMaterialCount,
  hasThesis,
  reviewVerdict,
  reviewStale,
  scriptArtifactId, currentVersion, initialReport, reviewRead, publishedRead, materialCountRead,
  topbarActionSlot,
  pipelineSlot,
  topicSlot,
  materialsSlot,
  scriptSlot,
  reviewToolsSlot,
  workCreationSlot,
  publishSummarySlot,
  publishSlot,
}: DraftStudioCanvasProps) {
  const { openChat } = readDraftChatRequest();
  const [activePanel, setActivePanel] = React.useState<ActivePanel>(null);
  const [quickPrompt, setQuickPrompt] = React.useState("");
  const publishPanelRef = React.useRef<HTMLDivElement | null>(null);

  const togglePanel = React.useCallback((panel: Exclude<ActivePanel, null>) => {
    setActivePanel((current) => {
      const next = current === panel ? null : panel;
      if (next === "publish") {
        requestAnimationFrame(() => {
          publishPanelRef.current?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
        });
      }
      return next;
    });
  }, []);

  React.useEffect(() => {
    if (!activePanel) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setActivePanel(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activePanel]);

  const submitQuickPrompt = React.useCallback(
    (event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const trimmed = quickPrompt.trim();
      if (!trimmed) return;
      setQuickPrompt("");
      openChat({ prefill: trimmed, autoSend: true });
    },
    [openChat, quickPrompt],
  );

  return (
    <div
      data-slot="draft-studio-canvas"
      className="mx-auto flex w-full max-w-[820px] flex-col gap-4 pb-24"
    >
      {/* 1. 极简白纸顶栏：标题 + 1行方向摘要 + 4枚按需面板切换 */}
      <header
        data-slot="draft-studio-header"
        className="flex flex-col gap-3 border-b border-border/80 pb-4"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="truncate font-heading text-xl font-semibold tracking-tight text-foreground sm:text-2xl">
                {projectTitle}
              </h1>
              {hasThesis ? (
                <button
                  type="button"
                  onClick={() => togglePanel("materials")}
                  className="inline-flex items-center gap-1 rounded-full border border-success/30 bg-success-soft px-2 py-0.5 text-[11px] font-medium text-success"
                >
                  <GitBranch className="size-3" aria-hidden="true" />
                  论点已启用
                </button>
              ) : null}
            </div>
            <button
              type="button"
              onClick={() => togglePanel("topic")}
              aria-expanded={activePanel === "topic"}
              data-slot="studio-brief-summary-trigger"
              className="group flex max-w-full items-center gap-2 rounded-md text-left text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="truncate">
                {briefSummary || "补充一条方向摘要（给谁看、核心信息），让编导更懂你"}
              </span>
              <span className="shrink-0 font-medium text-brand group-hover:underline">
                {activePanel === "topic" ? "收起" : "编辑方向"}
              </span>
            </button>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <PanelTriggerButton
              active={activePanel === "topic"}
              onClick={() => togglePanel("topic")}
              icon={<Compass className="size-3.5" aria-hidden="true" />}
              label="方向"
              testId="studio-panel-trigger-topic"
            />
            <React.Suspense fallback={<PanelTriggerButton active={activePanel === "materials"} onClick={() => togglePanel("materials")} icon={null} label="资料…" testId="studio-panel-trigger-materials" />}>
              <MaterialTrigger active={activePanel === "materials"} onClick={() => togglePanel("materials")}
                missing={missingMaterialCount} count={ammoCount} read={materialCountRead} />
            </React.Suspense>
            <React.Suspense fallback={<PanelTriggerButton active={activePanel === "review"} onClick={() => togglePanel("review")} icon={null} label="审阅…" testId="studio-panel-trigger-review" />}>
              <ReviewTrigger active={activePanel === "review"} onClick={() => togglePanel("review")}
                projectId={projectId} scriptArtifactId={scriptArtifactId} currentVersion={currentVersion} initialReport={initialReport}
                reviewVerdict={reviewVerdict} reviewStale={reviewStale} reviewRead={reviewRead} />
            </React.Suspense>
            <React.Suspense fallback={<PanelTriggerButton active={activePanel === "publish"} onClick={() => togglePanel("publish")} icon={null} label="发布…" testId="studio-panel-trigger-publish" />}>
              <PublishTrigger active={activePanel === "publish"} onClick={() => togglePanel("publish")} published={isPublished} read={publishedRead} />
            </React.Suspense>
            {topbarActionSlot}
          </div>
        </div>

        {/* 若已有持久化发布物料，直接外露紧凑查看入口（不隐藏查看闭环 T-738） */}
        {publishSummarySlot ? (
          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            {publishSummarySlot}
          </div>
        ) : null}
      </header>

      {/* 2. 智能 3 档来源准备条（普通手动无来源项目完全零渲染；雷达导入/转写/异常自动显现） */}
      <ProjectPreparationStrip
        projectId={projectId}
        origin={origin}
        isEmptyScript={isEmptyScript}
        onOpenDetails={() => setActivePanel("materials")}
      />

      {/* 3. 按需展开的互斥工具面板（hidden 常驻挂载：既保白纸清爽，又不破坏流式 SSR 与在途状态） */}
      <div
        data-slot="studio-panel-topic"
        hidden={activePanel !== "topic"}
        className={cn(
          activePanel === "topic" &&
            "rounded-2xl border border-border bg-surface-subtle/40 p-3",
        )}
      >
        <PanelHeader title="选题方向与 Brief" onClose={() => setActivePanel(null)} />
        {topicSlot}
      </div>

      <div
        data-slot="studio-panel-materials"
        hidden={activePanel !== "materials"}
        className={cn(
          activePanel === "materials" &&
            "flex flex-col gap-3 rounded-2xl border border-border bg-surface-subtle/40 p-3",
        )}
      >
        <PanelHeader
          title="资料、来源准备与可选论点"
          onClose={() => setActivePanel(null)}
        />
        {materialsSlot}
        {pipelineSlot}
      </div>

      <div
        data-slot="studio-panel-review"
        hidden={activePanel !== "review"}
        className={cn(
          activePanel === "review" &&
            "flex flex-col gap-3 rounded-2xl border border-border bg-surface-subtle/40 p-3",
        )}
      >
        <PanelHeader title="编导诊断与合规审阅" onClose={() => setActivePanel(null)} />
        {reviewToolsSlot}
      </div>

      {/* 4. 核心主角：居中纯净主脚本白纸（进门第一眼即达） */}
      <div data-slot="studio-primary-script" className="min-w-0">
        {scriptSlot}
      </div>

      {/* 5. 紧贴主脚本的交付行动条（T-1070：一键生成文章和图文 + 按需展开的发布准备区） */}
      <div
        data-slot="studio-delivery-dock"
        className="flex flex-col gap-2.5 pt-1"
      >
        {workCreationSlot}
      </div>

      <div
        ref={publishPanelRef}
        data-slot="studio-panel-publish"
        hidden={activePanel !== "publish"}
        className={cn(
          activePanel === "publish" &&
            "flex flex-col gap-3 rounded-2xl border border-border bg-surface-subtle/40 p-3",
        )}
      >
        <PanelHeader title="发布准备、盲预测与登记" onClose={() => setActivePanel(null)} />
        {publishSlot}
      </div>

      {/* 6. 底部悬浮 AI 编导快捷指令条（收口高频指令，直接驱动右侧常驻编导并自动展开） */}
      <div
        data-slot="studio-floating-ai-bar"
        className="sticky bottom-3 z-10 mx-auto w-full max-w-[700px] rounded-2xl border border-border bg-surface/95 p-2 shadow-sm backdrop-blur"
      >
        <div className="mb-1.5 flex items-center gap-1.5 overflow-x-auto px-1">
          <QuickChip
            label="✨ 改写润色"
            onClick={() =>
              openChat({
                functionKey: "script.draft",
                prefill:
                  "请改写当前整稿：保留真实事实与核心观点，开头更快给出观众收益，表达更自然紧凑；产候选等我采纳。",
                autoSend: true,
              })
            }
          />
          <QuickChip
            label="🎯 诊断节奏"
            onClick={() => setActivePanel("review")}
          />
          <QuickChip
            label="🔍 联网找资料"
            onClick={() =>
              openChat({
                functionKey: "material.gather",
                prefill:
                  "围绕这条内容的主题，联网搜集一批可用真实素材（案例、数据、金句），并给出来源。",
                autoSend: true,
              })
            }
          />
          <QuickChip
            label="🌿 梳理观点"
            onClick={() =>
              openChat({
                functionKey: "planning.thesis",
                prefill:
                  "这次内容需要先梳理复杂观点。请基于当前项目生成可选论点骨架，先给候选，等我明确采纳后再用于写稿。",
                autoSend: true,
              })
            }
          />
        </div>
        <form onSubmit={submitQuickPrompt} className="flex items-center gap-2">
          <Sparkles className="ml-1.5 size-4 shrink-0 text-brand" aria-hidden="true" />
          <input
            type="text"
            value={quickPrompt}
            onChange={(event) => setQuickPrompt(event.target.value)}
            aria-label="向编导发送创作指令"
            placeholder="对编导说一句话：起草初稿、改写开头、查证据、补素材…"
            className="h-9 min-w-0 flex-1 bg-transparent text-xs text-foreground placeholder:text-text-subtle focus:outline-none"
          />
          <button
            type="submit"
            disabled={!quickPrompt.trim()}
            className="inline-flex h-8 shrink-0 items-center gap-1 rounded-xl bg-brand px-3 text-xs font-medium text-brand-foreground transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Send className="size-3.5" aria-hidden="true" />
            <span>发送</span>
          </button>
        </form>
      </div>
    </div>
  );
}

function PanelHeader({
  title,
  onClose,
}: {
  title: string;
  onClose: () => void;
}) {
  return (
    <div className="mb-2.5 flex items-center justify-between px-1">
      <span className="text-xs font-semibold text-foreground">{title}</span>
      <button
        type="button"
        onClick={onClose}
        aria-label={`收起${title}`}
        className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <X className="size-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}

type TriggerProps = { active: boolean; onClick(): void };

function MaterialTrigger({ missing, count, read, ...props }: TriggerProps & {
  missing: number; count: number; read?: Promise<number | null>;
}) {
  const total = read ? React.use(read) : count;
  const badge = missing > 0 ? "缺 " + missing : total === null ? "待核对" : total > 0 ? String(total) : undefined;
  return <PanelTriggerButton {...props} icon={<FolderOpen className="size-3.5" aria-hidden="true" />}
    label="资料" badge={badge} badgeTone={missing || total === null ? "warning" : "neutral"} testId="studio-panel-trigger-materials" />;
}

function PublishTrigger({ published, read, ...props }: TriggerProps & {
  published: boolean; read?: Promise<boolean | null>;
}) {
  const status = read ? React.use(read) : published;
  return <PanelTriggerButton {...props} icon={<BookOpen className="size-3.5" aria-hidden="true" />}
    label={status === null ? "发布待核对" : status ? "已发布" : "发布"} dotClass={status ? "bg-success" : undefined}
    testId="studio-panel-trigger-publish" />;
}

function ReviewTrigger({
  projectId, scriptArtifactId, currentVersion = 0, initialReport, reviewRead, reviewVerdict, reviewStale, ...props
}: TriggerProps & Pick<DraftStudioCanvasProps, "projectId" | "scriptArtifactId" | "currentVersion" | "initialReport" | "reviewRead" | "reviewVerdict" | "reviewStale">) {
  const data = reviewRead ? React.use(reviewRead) : null;
  const report = useLatestScriptReview(projectId, data ? data.scriptReview : initialReport ?? null, currentVersion, scriptArtifactId);
  const verdict = report ? report.verdict : reviewVerdict;
  const stale = report ? !matchesScriptReview(report, currentVersion, scriptArtifactId, projectId) : reviewStale;
  const label = data?.scriptReviewReadError ? "审阅待核对"
    : report && isLegacyIncompleteReview(report) ? "审阅未完成"
    : stale ? "审阅已过期"
    : verdict === "pass" ? "合规通过"
    : verdict === "risk" ? "有风险"
    : verdict === "block" ? "审阅阻断" : "审阅";
  const dotClass = data?.scriptReviewReadError || stale || (report && isLegacyIncompleteReview(report)) ? "bg-warning"
    : verdict === "pass" ? "bg-success" : verdict === "block" ? "bg-destructive" : verdict === "risk" ? "bg-warning" : "bg-border-strong";
  return <PanelTriggerButton {...props} icon={<ShieldCheck className="size-3.5" aria-hidden="true" />}
    label={label} dotClass={dotClass} testId="studio-panel-trigger-review" />;
}

function PanelTriggerButton({
  active,
  onClick,
  icon,
  label,
  badge,
  badgeTone = "neutral",
  dotClass,
  testId,
}: {
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
  badge?: string;
  badgeTone?: "neutral" | "warning";
  dotClass?: string;
  testId: string;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      aria-expanded={active}
      onClick={onClick}
      className={cn(
        "inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        active
          ? "border-brand bg-brand-soft text-brand"
          : "border-border bg-surface text-foreground hover:bg-surface-subtle",
      )}
    >
      {dotClass ? (
        <span aria-hidden="true" className={cn("size-1.5 rounded-full", dotClass)} />
      ) : (
        icon
      )}
      <span>{label}</span>
      {badge ? (
        <span
          className={cn(
            "rounded-full px-1.5 py-px text-[11px] tabular-nums",
            badgeTone === "warning"
              ? "bg-warning-soft text-warning"
              : "bg-surface-subtle text-muted-foreground",
          )}
        >
          {badge}
        </span>
      ) : null}
    </button>
  );
}

function QuickChip({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="shrink-0 rounded-full border border-border bg-surface-subtle/70 px-2.5 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:border-brand/40 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {label}
    </button>
  );
}
