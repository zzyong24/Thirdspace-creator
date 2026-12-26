"use client";

import { displayUserMessageText } from "./user-message-display";
import { cn } from "@/lib/utils";
import { PositioningConversationStart, SCRATCH_POSITIONING_PROMPT } from "./positioning-conversation";
import positioningStyles from "./positioning-conversation.module.css";
import {useAssistantEngine} from "./use-assistant-engine";
import {getLiveChatSession,acquireLiveChatSession} from "./live-chat-session";
import { ChatToolTrace } from "./chat-tool-trace";
import { PositioningLookupStatus, PositioningLookupDetails, positioningLookupIssue, type LookupIssue } from "./positioning-lookup";
import {readChatToolOutcome,ChatToolOutcomeNotice} from "./chat-tool-outcome";
import {ChatSystemActionCard,appendCandidateReviewPrompt,rememberAssistantSourceScope,isLiveAssistantTask,readAssistantSourceScope} from "./chat-system-action-card";
import {CanvasChatResult} from "@/features/creative-canvas/canvas-chat-result";

/**
 * Copilot 页面负责输入、流式消息、候选卡与原任务控制。
 * `/api/chat` 只提交持久 chat.run 并订阅事件，模型和工具循环由独立 Worker 执行。
 * useChat 保留为消息协议与 UI 状态适配；停止订阅与取消后台任务分别处理。
 * 候选经用户采纳后由 backend 落库，完成消息也由 backend 持久化。
 * 最近任务读取真实 ai.tasks.list，恢复与取消使用原 executionTaskId；空列表显示空态。
 */

import {TaskRuntimeActions,taskRuntimeStatus} from "@/components/ai/task-runtime-actions";
import {ExecutionTaskCard} from "./execution-task-card";
import {WorkbenchPlanCard} from "./workbench-plan-card";
import {WorkbenchArtifactCard} from "./workbench-artifact-card";
import {WorkbenchArtifactHistory} from "./workbench-artifact-history";
import * as React from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { Chat, useChat } from "@ai-sdk/react";
import { useForegroundActivity } from "@/lib/foreground-activity";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  DefaultChatTransport,
  isToolUIPart,
  getToolName as sdkGetToolName,
  lastAssistantMessageIsCompleteWithApprovalResponses,
  type ChatTransport,
  type UIMessage,
} from "ai";
import { ChatCandidateCard, type ChatTopicCandidate } from "./chat-candidate-card";
import { ChatEnrichCard, type ChatEnrichCardData } from "./chat-enrich-card";
import { ChatHookCard, type ChatHookItem } from "./chat-hook-card";
import {
  ChatScriptPatchCard,
  type ChatScriptPatchCandidate,
} from "./chat-script-patch-card";
import { ChatScriptDraftCard } from "./chat-script-draft-card";
import { ChatVideoEditCard, type ChatVideoEditCandidate } from "./chat-video-edit-card";
import { ChatPublishPackageCard } from "./chat-publish-package-card";
import { ChatGatherCard, type ChatGatherItem } from "./chat-gather-card";
import { joinCopilotMessageText } from "./copilot-message-text";
import { CopilotUserMessageText } from "./copilot-user-message";
// [T-084b/c] 截图卡(公开页真截图 → 加入弹药)+ 生成卡(dispatch asset.generate → 轮询采纳)。
import {
  ChatScreenshotCard,
  type ChatScreenshotAsset,
} from "./chat-screenshot-card";
// [T-217c] 网页正文读取卡(带登录态读正文 → 逐字稿素材确认门 / 需登录引导 / 失败态)。
import {
  ChatWebReadCard,
  type ChatWebReadAsset,
} from "./chat-web-read-card";
// [T-253] 本机文件读取卡(运行时确认卡「允许一次/总是允许该目录/拒绝」/ 文本窗口 / 目录清单 / 拒读态)。
import {
  ChatLocalReadCard,
  type LocalReadApproval,
  type LocalReadFile,
  type LocalReadListing,
  type LocalReadFoundByName,
  type LocalReadCandidates,
} from "./chat-local-read-card";
import { ChatGenerateCard } from "./chat-generate-card";
import {
  registerGeneratedAssetAlias,
  type GeneratedAssetAliasRegistry,
} from "./asset-aliases";
import { ChatDouyinShareCard } from "./chat-douyin-share-card";
import {
  ChatLearningCard,
  type ChatLearningSuggestion,
} from "./chat-learning-card";
import { ChatBriefCard } from "./chat-brief-card";
// [T-094] 蒸馏工具卡:知识原子候选 → 批量确认门(共享 KnowledgeAtomGate),错误人话化渲错误卡。
import { ChatDistillCard, type ChatDistillResult } from "./chat-distill-card";
import type {
  BriefFillSuggestion,
  BriefCurrentDetail,
} from "@creatoros/backend/modules/ai-runtime";
// [T-098] context.* 数据卡统一走注册表分发(素材卡也归入,行为不变)。
import { renderContextCard } from "./context-card-registry";
// [T-103b] 对话内审核报告卡:review.script 工具结果 → 轮询报告 + verdict/findings + 逐条改写门。
import { ChatReviewReportCard } from "./chat-review-report-card";
import { ChatThesisCard } from "./chat-thesis-card";
import {
  ChatDiagnosisCard,
  ChatLearningsCard,
  ChatPositioningCard,
  type ChatDiagnosis,
  type ChatLearningItem,
  type ChatPositioningSuggestion,
} from "./chat-result-cards";
import {
  ArrowUp,
  ChartLine,
  Clock3,
  Crosshair,
  FileSearch,
  FolderOpen,
  Plus,
  Sparkles,
  Video,
  Wand2,
  Image as ImageIcon,
} from "lucide-react";

import {
  Card,
  CardContent,
} from "@/components/ui/card";
import {
  buildCopilotViewModel,
  IMAGE_MATERIAL_PREFILL,
  VIDEO_MATERIAL_PREFILL,
} from "@/fixtures/selectors";
import {copilotImageEnginePrefill} from "@/fixtures/selectors/copilot";
import {
  CHAT_TOOL_LABELS,
  SCHEDULED_TASK_TYPE_LABELS,
} from "@creatoros/contract";
import {workbenchArtifactSchema,workbenchPlanSchema,workbenchResultSchema} from "@creatoros/contract/agent-workbench";

/**
 * [T-439 配套] 工具名还原 —— **卡片能不能渲出来全靠它**。
 *
 * 后端在发给模型前把工具名的 `.` 换成 `_`(DeepSeek/OpenAI/Anthropic 对
 * `tools[].function.name` 一律要求 `^[a-zA-Z0-9_-]+$`,点号会被 400 秒拒),于是 AI SDK 回传的
 * ToolUIPart 类型变成 `tool-topic_enrich`,SDK 的 getToolName 取出来就是 `topic_enrich`。
 * 而本文件下面有 **22 处**按原名比对(`name === "topic.enrich"` 等)—— 不还原就全部比不上,
 * 表现为「工具明明调用成功了,卡片却渲不出来」(2026-07-20 用户真机反馈,是 T-439 的回归)。
 *
 * 安全性:工具名注册表里 **0 个**名字含下划线(后端有测锚钉住这条不变式),故 `_`→`.` 无歧义。
 * 更彻底的做法是在 provider 中间件层做名字转换、让 SDK 上层始终看到原名(见 T-444)。
 */
function getToolName(part: Parameters<typeof sdkGetToolName>[0]): string {
  return String(sdkGetToolName(part)).replace(/_/g, ".");
}

function positioningLookupFailures(parts: UIMessage["parts"]) {
  let issues: Map<number, LookupIssue> | undefined;
  for (const [index, part] of parts.entries()) {
    if (!isToolUIPart(part) || part.state !== "output-available") continue;
    const issue = positioningLookupIssue(getToolName(part), part.output);
    if (issue) (issues ??= new Map()).set(index, issue);
  }
  return issues;
}

function workbenchResultOf(output:unknown){
 if(!output||typeof output!=="object"||Array.isArray(output))return null;
 const record=output as Record<string,unknown>;
 const data=record.data&&typeof record.data==="object"&&!Array.isArray(record.data)?record.data as Record<string,unknown>:null;
 const parsed=workbenchResultSchema.safeParse(record.result??record.workbench??data?.workbench);
 return parsed.success?parsed.data:null;
}
function workbenchPayload(result:ReturnType<typeof workbenchResultOf>):unknown{
 if(!result||result.status!=="succeeded")return null;
 const text=result.content.find(part=>part.type==="text")?.text;
 if(!text)return null;
 try{return JSON.parse(text);}catch{return null;}
}
function visibleWorkbenchProgress(parts:readonly unknown[]){
 const latest=new Map<string,string>();
 for(const part of parts){
  if(!part||typeof part!=="object"||Array.isArray(part))continue;
  const item=part as Record<string,unknown>;
  if(item.type!=="data-workbench-progress"||!item.data||typeof item.data!=="object"||Array.isArray(item.data))continue;
  const data=item.data as Record<string,unknown>;
  if(typeof data.operationId!=="string"||!data.operationId||data.operationId.length>160||!Array.isArray(data.content))continue;
  const line=data.content.find(entry=>entry&&typeof entry==="object"&&!Array.isArray(entry)&&
   (entry as Record<string,unknown>).type==="text"&&typeof (entry as Record<string,unknown>).text==="string") as {text:string}|undefined;
  if(line){latest.delete(data.operationId);latest.set(data.operationId,line.text.slice(0,240));}
 }
 return [...latest].slice(-3);
}

/**
 * T-716:局部改稿不是“请求发出去”就算完成，必须等到 script.patch 候选真正回到前端。
 * 这样 provider 中断、工具参数不合法或用户点停止时，都不会提前消费当前段落锚点。
 */
function hasCompletedScriptPatch(messages: readonly UIMessage[]): boolean {
  return messages.some(
    (message) =>
      message.role === "assistant" &&
      message.parts.some((part) => {
        if (!isToolUIPart(part) || getToolName(part) !== "script.patch") {
          return false;
        }
        if (part.state !== "output-available") return false;
        const output = part.output as { kind?: unknown } | undefined;
        return output?.kind === "script.patch";
      }),
  );
}
// [T-094] AI 链路错误 → 人话共享映射(与服务端同一张表;客户端兜底二次转译)。
import {
  chatExecutionHint,
  humanizeAiErrorMessage,
  describeUserError,
} from "@/lib/ai-error-humanize";
import { CHAT_MODEL_RETRY_PAUSED, isCodexTurnStopCode } from "@creatoros/contract/provider-error-detail";
import { openAiCreditCenter } from "@/lib/open-ai-credit-center";
import { client } from "@/lib/contract-client";
import {useDraftChatRequest,type PreparedEditorTurn} from "@/features/draft-workbench/draft-chat-request";
import {workCreationProposalResult,type WorkEditorTarget,type WorkCreationTarget} from "@creatoros/contract";
import {ChatWorkEditorCard} from "./chat-work-editor-card";
import {ChatWorkCreationCard} from "./chat-work-creation-card";
import { creatorApiHeaders, readCurrentAccountId } from "@/lib/http-transport";
import { createCreationWorkspace, creationScopeKey, readCreationScope, useCreationScope } from "@/lib/creation-workspace-scope";
import { TranscribeTaskReceipt } from "./transcribe-task-progress";
import type { BasePageViewModel } from "@/types/view-models";
import {
  readStoredConversationId,
  conversationStorageOwner,
  writeStoredConversationId,
  toUIMessages,
  // [T-239e] 会话成本角标:历史底数(落库行的 token 列)+ 流式增量(metadata.usage)分账相加。
  sumUsageTokens,
  sumStreamedUsage,
  type WireAIMessage,
} from "./conversation-persistence";
// [T-096] 会话作用域:入口参数 → scope(纯函数),历史/恢复/新对话全按它分桶。
import { resolveChatScope, scopeHistoryLabel } from "./chat-scope";
// [T-239g] 长任务完成 → 对话内通知卡:纯检测逻辑(轮询 feed 检出「新到终态」的任务)。
import {
  detectTaskNotifications,
  mergeTaskNotifications,
  type TaskNotification,
} from "./task-notifications";
import {
  detectMentionQuery,
  filterProjectOptions,
  applyProjectMention,
  type ProjectOption,
  type MentionedProject,
} from "./project-mention";
import { ProjectMentionMenu } from "./project-mention-menu";
import { shouldResumeToolApprovalOnce } from "./tool-approval-resume-guard";
import {
  CopilotAttachmentPicker,
  type CopilotAttachmentPickerHandle,
  type CopilotAttachmentDraft,
  type CopilotAttachmentState,
} from "./copilot-attachment-picker";
import {
  extractChatApiPublicError,
  isModelBenefitRefreshPending,
  isTerminalScriptSelectionError,
} from "./chat-api-error";

// ---------------------------------------------------------------------------
// ViewModel — shaped by the `buildCopilotViewModel` selector. The Copilot
// dialog carries richer per-row presentation hints (icon kinds, tones,
// progress) than the shared `AICopilotViewModel`, so the dialog owns this
// extended page-local projection. The selector imports it type-only.
// ---------------------------------------------------------------------------

export interface CopilotContentViewModel extends BasePageViewModel {
  readonly kind: "ai-copilot";
  readonly prompt: string;
  readonly chips: ReadonlyArray<{
    readonly id: string;
    readonly label: string;
    readonly icon:
      | "crosshair"
      | "wand"
      | "file-search"
      | "sparkles"
      | "image"
      | "video"
      | "line-chart";
    // [T-231⑨] 真预调:点 chip = 完整话术预填输入框 + 该工具置顶(下一次发送的
    // chatContext.functionKey)。缺省(老数据)退化为填 label 的字条,不置顶工具。
    readonly functionKey?: string;
    readonly prefill?: string;
  }>;
  readonly recommendedCommands: ReadonlyArray<{
    readonly id: string;
    readonly icon: "crosshair" | "file" | "file-search" | "sparkles" | "line-chart";
    readonly tone: "pink" | "violet" | "mint" | "orange" | "indigo";
    readonly title: string;
    readonly description: string;
    // [T-231⑨] 推荐指令同机制升级(缺省退化为填 title)。
    readonly functionKey?: string;
    readonly prefill?: string;
  }>;
  readonly recentTasks: ReadonlyArray<{
    readonly id: string;
    readonly title: string;
    readonly project: string;
    readonly meta: string;
  }>;
  readonly continuingTasks: ReadonlyArray<{
    readonly id: string;
    readonly title: string;
    readonly description: string;
    readonly status: "进行中" | "排队中" | "已完成";
    readonly progress: number | null;
    readonly tone: "violet" | "amber" | "emerald";
  }>;
  readonly quickEntries: ReadonlyArray<{
    readonly id: string;
    readonly icon: "plus" | "folder" | "search" | "image" | "send" | "book";
    readonly title: string;
  }>;
  readonly smartRecommendations: ReadonlyArray<{
    readonly id: string;
    readonly title: string;
    // [T-231⑨] 快速开始同机制升级(缺省退化为填 title)。
    readonly functionKey?: string;
    readonly prefill?: string;
  }>;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export interface AICopilotContentProps {
  /** Override hook for tests; defaults to the production selector. */
  readonly viewModel?: CopilotContentViewModel;
  /**
   * [T-055b] 内嵌模式(稿面右栏常驻):上下文由宿主注入而非 URL —— surface/selection
   * 直接给值,会话持久化按 persistKey 隔离(如 `project:<id>`,各项目独立会话)。
   * 内嵌时隐藏全局次区(推荐指令/最近任务/快捷入口),头部标题可换文案。
   */
  readonly embed?: {
    readonly surface: string;
    readonly selection?: {
      readonly kind: string;
      readonly id: string;
      readonly title?: string;
    };
    readonly persistKey?: string;
    readonly title?: string;
    readonly subtitle?: string;
    /**
     * [T-103a] 稿面盲预测锁定上下文 —— 稿面右栏(surface=project)常驻,让对话内的
     * calibration.diagnosis 卡长出「锁定为盲预测」确认门(铁律②)。带项目的 content_output
     * 挂点(null=还没铸,锁定时先自愈)+ 项目 id/标题(铸 output 兜底)。仅稿面注入;
     * 其他 surface 的诊断卡不带 → 只读展示。
     */
    readonly blindPredict?: {
      readonly outputId: string | null;
      readonly projectId: string;
      readonly projectTitle: string;
    };
    /**
     * [T-108] 外部对话请求(方案 A · lift state)—— 稿面 AI 按钮(盲预测/审核)点击后,由
     * DraftChatRequestProvider 提上来的一次请求:置顶 functionKey(review.script /
     * calibration.diagnose)+ 话术 + selection(content_output)。embed 监听 `request.nonce`
     * 变化 → 置 functionKey + 应用 selection + **autoSend=true 时自动 sendMessage 那句话术**
     * (稿面常驻 rail + 用户显式点按钮,直接发;autoSend 缺省则只预填输入框,延续 T-055b)。
     * **不开全局弹层**(根治 T-108:稿面开不出 `?copilot=open` + 消息进不了常驻 rail)。
     * null/nonce=0 = 还没发起(首帧),不动。nonce 天然去重(重渲不重复发)。
     */
    readonly request?: {
      readonly functionKey?: string;
      readonly prefill: string;
      readonly autoSend?: boolean;
      readonly selection?: {
        readonly kind: string;
        readonly id: string;
        readonly title?: string;
        readonly artifactId?: string;
        readonly versionId?: string;
        readonly sectionIndex?: number;
        readonly excerpt?: string;
      };
      readonly nonce: number;
      readonly preparedEditorTurn?:PreparedEditorTurn;
      readonly creationTarget?:WorkCreationTarget;
      readonly onCreationSettled?:()=>void;
      readonly onCreationSubmission?:(state:"not-submitted"|"submitted-unknown")=>void;
    } | null;
  };
}

type EmbeddedDraftChatRequest = Exclude<
  NonNullable<AICopilotContentProps["embed"]>["request"],
  null | undefined
>;

// The wire shape of an AITask as returned by the global feed op (ai.tasks.list). Cast
// structurally so the island has no contract-package type dependency (mirrors other
// list call sites). The chat thread itself is now driven by useChat's UIMessage (T-004).
interface WireTask {
  readonly id: string;
  readonly projectId: string | null;
  readonly taskType: string;
  readonly status:
    | "queued"
    | "running"
    | "awaiting_confirmation"
    | "succeeded"
    | "failed"
    | "cancelled"
    | "partial";
  readonly executionTaskId?:string|null;
  readonly runtimeStatus?:string|null;
  readonly errorCode?:string|null;
  readonly inputData?: Readonly<Record<string, unknown>>;
  readonly requestedAt: string;
  // [T-239g] 失败通知需诚实带原因 —— ai.tasks.list 返回 aiTaskResource 已含 errorMessage,
  // 此前 WireTask cast 未取(feed 用不到);通知卡要读它,故在此补齐(老调用侧零影响)。
  readonly errorMessage?: string | null;
}

// 已有任务列表按时间倒序。每条原始消息只认最新一次执行，防止已修正的任务复活旧错误。
function chatTurnReceipts(rows: readonly WireTask[]) {
  const seen = new Set<string>();
  const receipts = [];
  for (const row of rows) {
    const data = row.inputData;
    if (row.taskType !== "copilot.assist" || data?.kind !== "chat.run" ||
        typeof data.conversationId !== "string" || typeof data.sourceMessageId !== "string") continue;
    if (seen.has(data.sourceMessageId)) continue;
    seen.add(data.sourceMessageId);
    if (!row.executionTaskId) continue;
    const stopped = (row.runtimeStatus === "waiting_user" && row.errorCode === CHAT_MODEL_RETRY_PAUSED) ||
      (row.runtimeStatus === "unknown_result" && isCodexTurnStopCode(row.errorCode)) ||
      (row.runtimeStatus === "failed" && row.errorCode === "STRUCTURED_OUTPUT_INVALID");
    receipts.push({
      conversationId:data.conversationId, sourceId:data.sourceMessageId,
      taskId:row.executionTaskId, businessId:row.id, status:row.runtimeStatus, code:stopped ? row.errorCode : undefined,
      observe:["queued","running","retry_wait","succeeded","partial"].includes(row.runtimeStatus ?? ""),
    });
  }
  return receipts;
}

function savedChatTaskId(source: UIMessage | undefined) {
  if (source?.role !== "user") return;
  const id = (source.metadata as {chatTaskId?:unknown} | undefined)?.chatTaskId;
  return typeof id === "string" && id ? id : undefined;
}

function checkedTaskStatus(status: string | null | undefined) {
  switch (status) {
    case "cancelled": return "原任务已取消。";
    case "cancel_requested": return "已请求取消，正在等待原任务停止。";
    case "succeeded": return "原任务已完成。可从历史记录打开原对话查看结果。";
    case "partial": return "原任务已部分完成。可从历史记录查看已有结果。";
    case "failed": return "原任务未完成。已保留原对话。";
    case "queued": return "原任务正在排队。";
    case "running": return "原任务正在执行。";
    case "retry_wait": return "原任务正在等待重试。";
    case "waiting_user": return "原任务正在等待你处理。";
    case "paused": return "原任务已暂停。";
    case "blocked": return "原任务暂时无法继续。";
    default: return "原任务结果尚未确认，请稍后再核对。";
  }
}

function streamingTaskHint(status: unknown) {
  switch (status) {
    case "queued": return "任务已排队，正在等待执行…";
    case "retry_wait": return "正在等待重试，到时会自动继续…";
    case "running": return "正在处理本轮请求…";
    default: return "编导思考中…";
  }
}

// ai_conversations 的一行(契约 aiConversationResource 的子集)—— 历史记录面板只需
// id/title/createdAt。结构化 cast,与本 island 其它 list 调用一致(不引 contract 类型依赖)。
interface WireConversation {
  readonly id: string;
  readonly title: string;
  readonly createdAt: string;
}

// projects.list 的一行(契约 projectResource 的子集)—— @项目引用下拉只需 id/title。结构化 cast,
// 与本 island 其它 list 调用一致(不引 contract 类型依赖)。数据源复用现有只读 op client.listProjects。
interface WireProject {
  readonly id: string;
  readonly title: string;
}

// @项目引用下拉一次展示的最大候选数(过滤后截断,避免长列表)。
// 快捷 chip(composer 下方一排)图标 —— [T-354] 次区已删,本组件是 chips 专用、保留。
function ChipIcon({
  kind,
}: {
  kind:
    | "crosshair"
    | "wand"
    | "file-search"
    | "sparkles"
    | "image"
    | "video"
    | "line-chart";
}) {
  switch (kind) {
    case "crosshair":
      return <Crosshair className="size-3.5" aria-hidden="true" />;
    case "wand":
      return <Wand2 className="size-3.5" aria-hidden="true" />;
    case "file-search":
      return <FileSearch className="size-3.5" aria-hidden="true" />;
    case "sparkles":
      return <Sparkles className="size-3.5" aria-hidden="true" />;
    case "image":
      return <ImageIcon className="size-3.5" aria-hidden="true" />;
    case "video":
      return <Video className="size-3.5" aria-hidden="true" />;
    case "line-chart":
      return <ChartLine className="size-3.5" aria-hidden="true" />;
  }
}

const MENTION_MAX_OPTIONS = 8;


// bug #6:taskType(如 "calibration.diagnose")是机器枚举,用户看不懂。这里给一张中文 label +
// 一句简短副文映射,任务卡显中文标题 + 副文。未知 taskType 回退到原串(诚实兜底,不编一个假中文)。
const TASK_TYPE_LABEL: Record<string, { label: string; sub: string }> = {
  "topic.preference": { label: "更新选题偏好", sub: "从淘汰原因中提炼偏好" },
  "script.source_similarity": { label: "检查稿件原创性", sub: "与引用来源核对相似程度" },
  "asset.classify": { label: "识别图片素材", sub: "补充描述与用途标签" },
  "material.extract": { label: "提取文档资料", sub: "读取全文并整理摘要" },
  "video.decisions": { label: "编排视频", sub: "规划场景、字幕和素材" },
  "benchmark.transcribe": { label: "转写对标作品", sub: "读取作品音频并保存逐字稿" },
  "calibration.diagnose": { label: "编导诊断", sub: "逐维度盲评内容" },
  "topic.generate": { label: "AI 出题", sub: "生成选题候选" },
  "topic.enrich": { label: "选题补全", sub: "补全成完整选题卡" },
  "planning.thesis": { label: "梳理观点", sub: "生成可选论点骨架" },
  "cover.generate": { label: "生成封面", sub: "结构化封面方案 + 生图" },
  "intelligence.douyin.share": {
    label: "抖音分享建档",
    sub: "持久归档，可选明确授权的转写",
  },
  "review.analyze": { label: "复盘分析", sub: "提炼可复用爆款要素" },
  "script.review": { label: "文案审核", sub: "违禁词 lint + 语义审" },
  "positioning.generate": { label: "定位策略", sub: "生成结构化定位提案" },
  "script.draft": { label: "脚本初稿", sub: "起草口播脚本" },
  "script.patch": { label: "局部改稿", sub: "只改选中的段落" },
  "script.rewrite": { label: "脚本改写", sub: "按反馈重写脚本" },
  "material.match": { label: "素材匹配", sub: "为脚本匹配素材" },
  "publish.platform_adapt": { label: "发布适配", sub: "适配多平台发布物料" },
  "research.gather_material": { label: "找素材", sub: "收集研究素材" },
  "research.gather": { label: "找素材", sub: "收集研究素材" },
  "research.analyze": { label: "研究分析", sub: "分析研究结论" },
  "copilot.assist": { label: "AI 助手", sub: "对话式创作建议" },
  // 持久任务 kind（不是 chat tool 名）；通知/任务状态按 execution 真值显示。
  share_import: { label: "抖音内容建档", sub: "读取并归档分享作品" },
  transcribe: { label: "语音转写", sub: "提取逐字稿" },
  "reconstruct.project": { label: "历史作品重建", sub: "依据逐字稿还原创作结构" },
  // [T-255a] 执行层任务(exec.* 命名空间,脑手分离)。
  "exec.echo.manifest": { label: "执行自检", sub: "沙箱执行框架演示" },
  "exec.video.render": { label: "渲染成片", sub: "模板确定性渲染视频" },
};

// taskType → 中文标题(bug #6)。命中映射用中文 label;否则回退到原 taskType 串(诚实,不伪造)。
// [T-095] 调度采集任务(scheduled.*)走统一词表 SCHEDULED_TASK_TYPE_LABELS(lib/chat-tool-labels),
// 不再满屏渲内部 op id。[T-239g] 抽出 taskTypeLabel(纯 taskType 入参)供通知卡复用同一词表。
function taskTypeLabel(taskType: string): string {
  return (
    TASK_TYPE_LABEL[taskType]?.label ??
    SCHEDULED_TASK_TYPE_LABELS[taskType]?.label ??
    taskType
  );
}

// [T-286] token 计数紧凑显示(1,191,893 → 1.2M / 26,262 → 26.3K)—— 会话成本角标里的原始
// toLocaleString 长串(百万级)在窄栏(制作视频右栏)把标题挤成竖排;紧凑后大幅省宽。
function formatCompactTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 10_000) return `${Math.round(n / 1_000)}K`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

// [T-276] 取路径的直接父目录字符串(纯字符串,不 realpath)—— 供「一次目录授权批量放行同目录
// 兄弟卡」匹配。读文件夹的多文件读,各卡的原始路径共享同一父目录,据此收敛为一次授权。
function parentDirOf(p: string): string {
  const trimmed = p.replace(/\/+$/, "");
  const idx = trimmed.lastIndexOf("/");
  return idx > 0 ? trimmed.slice(0, idx) : "";
}



// [T-095③] Copilot 首屏「最近任务/继续任务」只显与创作直接相关的 AI 任务 —— 调度采集任务
// (scheduled.*)是后台巡航噪音,已有自动化页承载,这里过滤掉,避免首屏被
// 「作品明细采集 ×N」刷屏、真正的创作任务(出题/诊断/复盘…)被挤出视野。
function isCreativeTask(t: WireTask): boolean {
  // 聊天回合的进度和错误由当前对话展示，不再重复通知用户去后台刷新核对。
  // SEMANTIC_BOUNDARY_ALLOW: 按服务端任务协议 kind 分配展示位置，不判断内容语义。
  return !t.taskType.startsWith("scheduled.") && t.inputData?.kind !== "chat.run";
}

// 历史会话的时间戳 → 简洁本地时间(YYYY-MM-DD HH:mm)。非法/空串回退原串,不抛。
function formatConvTime(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(
    d.getHours(),
  )}:${pad(d.getMinutes())}`;
}

// In-progress statuses that belong in the 「继续任务」 feed. A user can resume any
// task that is queued / running / awaiting their confirmation; terminal states
// (succeeded/failed/cancelled) live in the 最近任务 feed instead.
const CONTINUING_STATUSES: ReadonlySet<WireTask["status"]> = new Set([
  "queued",
  "running",
  "awaiting_confirmation",
]);

// [T-239g] 在途任务存在时,以此间隔轮询 ai.tasks.list 检测其到终态 → 推通知(无在途则不轮询,
// 见下方 effect)。8s 比 ExecutionTaskCard 的 4s 宽松 —— 通知不追求秒级实时,省网络。
const TASK_FEED_POLL_MS = 8000;

// [T-239g] 通知卡按状态选文案 + 配色 token(复用全站 success/destructive/amber 语义,不手搓颜色)。
const NOTIFY_STATUS_META: Record<
  TaskNotification["status"],
  { verb: string; hint: string; dot: string; text: string }
> = {
  waiting_user:{verb:"等待处理",hint:"处理原任务提示后可继续。",dot:"bg-warning",text:"text-warning"},
  unknown_result:{verb:"结果待核对",hint:"调用可能已发生，请保留原任务核对结果。",dot:"bg-warning",text:"text-warning"},
  paused:{verb:"已暂停",hint:"可以继续原任务。",dot:"bg-warning",text:"text-warning"},
  partial:{verb:"已完成部分",hint:"已保存实际完成的结果。",dot:"bg-warning",text:"text-warning"},
  succeeded: {
    verb: "已完成",
    hint: "任务跑完了，结果可在任务列表查看。",
    dot: "bg-success",
    text: "text-success",
  },
  awaiting_confirmation: {
    verb: "待确认",
    hint: "已跑完初稿，等待你确认结果。",
    dot: "bg-amber-500",
    text: "text-amber-600",
  },
  failed: {
    verb: "执行失败",
    hint: "",
    dot: "bg-destructive",
    text: "text-destructive",
  },
};




// 一键岛预调(SPEC §3.4)—— 工作台「出题/诊断/分析」等按钮打开 ChatBox 时,在 URL 上带
// surface(页面层)+ fn(按钮层 functionKey)。Copilot 面板读它们装配 ChatContext + 预调该工具。
// functionKey → 一句中文「预调话术」,打开即自动发一轮让模型优先调置顶的专用工具(预调闭环)。
const FUNCTION_KEY_PREFILL: Record<string, string> = {
  "topic.generate": "基于我的定位和真实信号,出一批选题候选。",
  "topic.enrich": "把我刚选的选题补全成完整选题卡。",
  "calibration.diagnose": "对我这条发布前的内容做编导诊断,逐维度盲评并指出优先修改。",
  "review.analyze": "帮我复盘,提炼可复用的爆款要素沉淀成经验。",
  // [T-103b] 稿面文案审核进对话:填不发(T-055b),编导据此优先调 review.script。
  "review.script": "审核这份文案:跑一遍违禁词/合规诊断,命中给逐条改写建议。",
  "positioning.generate": "结合我的账号画像,生成/进化一份结构化定位提案。",
  "script.draft": "帮我为这条内容起草一版完整的分镜口播脚本。",
  "planning.thesis":
    "这条内容需要先梳理观点。请为当前项目生成一份可选的论点骨架；我确认采用后再用于生成式写稿。",
  "script.patch": "请按我的要求只改选中的这一段，先给我修改前后对照，我确认后再写入稿面。",
  "material.gather": "围绕这条内容的主题帮我搜一批可用素材(案例、数据、金句)。",
  // 通用 AI 素材生成(配图/B-roll;依赖设置里配好的生图/生视频模型;未配时工具卡自带「去设置」降级)。
  "material.generate":
    "帮我为这条内容生成一张配图/一个画面素材，按当前编导引擎执行。",
  "material.generate.image": IMAGE_MATERIAL_PREFILL,
  "material.generate.video": VIDEO_MATERIAL_PREFILL,
  // [T-271] 制作封面链 —— 硬锚立项核心信息 + 口播稿产结构化封面文案(过诚实门,不编数字)并生图。
  "cover.generate":
    "帮我为这条内容生成封面:先基于这条的立项核心信息和口播稿产一版封面文案方案(主标题/副标题/信息点 + 主视觉 + 构图),封面文案不许编造数字/成绩,再据此生成封面图，按当前编导引擎执行。",
};

// [T-060②→T-077c] 工具 trace 的中文名(对话内「正在调用/已调用」行;未知工具回落原名)。
// 词表抽到 lib/chat-tool-labels(纯常量)与服务端 skillsBrief 同源 —— 单一词表,防两处漂移。

// 默认页面层(无 URL 指定时)—— 选题编导是最通用的一面。
const DEFAULT_SURFACE = "topics";

// T-029:AI 文本回复用 markdown 富呈现(标题/列表/表格/代码/加粗/引用),替掉纯文本直出。
// 用户消息仍用纯文本。仅设置样式的常见标签直接用原生元素，减少长历史的组件层数。
const MD_COMPONENTS: Components = {
  ol: ({ children }) => (
    <ol className="my-1 ml-3.5 list-decimal space-y-0.5">{children}</ol>
  ),
  h1: ({ children }) => (
    <h1 className="mb-1 mt-2 text-sm font-semibold text-foreground first:mt-0">
      {children}
    </h1>
  ),
  h2: ({ children }) => (
    <h2 className="mb-1 mt-2 text-sm font-semibold text-foreground first:mt-0">
      {children}
    </h2>
  ),
  h3: ({ children }) => (
    <h3 className="mb-0.5 mt-1.5 text-[13px] font-semibold text-foreground first:mt-0">
      {children}
    </h3>
  ),
  a: ({ href, children }) => (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="text-brand underline underline-offset-2"
    >
      {children}
    </a>
  ),
  code: ({ children }) => (
    <code className="rounded bg-surface px-1 py-0.5 font-mono text-xs text-foreground">
      {children}
    </code>
  ),
  pre: ({ children }) => (
    <pre className="my-1 overflow-x-auto rounded-md bg-surface p-2 font-mono text-xs text-foreground">
      {children}
    </pre>
  ),
  blockquote: ({ children }) => (
    <blockquote className="my-1 border-l-2 border-border pl-2 text-muted-foreground">
      {children}
    </blockquote>
  ),
  table: ({ children }) => (
    <div className="my-1 overflow-x-auto">
      <table className="w-full border-collapse text-xs">{children}</table>
    </div>
  ),
  th: ({ children }) => (
    <th className="border border-border bg-surface-muted px-1.5 py-0.5 text-left font-semibold">
      {children}
    </th>
  ),
  td: ({ children }) => (
    <td className="border border-border px-1.5 py-0.5">{children}</td>
  ),
  hr: () => <hr className="my-2 border-border" />,
};

// SEMANTIC_BOUNDARY_ALLOW: 只按扩展语法的必要符号选择解析插件，不解析或判断正文含义。
// 表格至少有 | 或 :，任务和脚注有 [，删除线有 ~，自动链接有 @、: 或 .
// 涉及转义、实体或 HTML 时也走完整插件。所有路径都由 ReactMarkdown 解析。
export function copilotMarkdownPlugins(text: string) {
  return /[[~|@.:\\&<]/.test(text) ? [remarkGfm] : undefined;
}

const ChatMarkdown = React.memo(function ChatMarkdown({
  text,
  history,
}: {
  text: string;
  history: boolean;
}) {
  const pending = React.useContext(HistoryFormatting);
  if (history && pending) {
    return (
      <div data-slot="copilot-message-text" aria-busy="true" className="rounded-lg bg-surface-muted px-2.5 py-1.5 whitespace-pre-wrap text-sm leading-[1.7] text-muted-foreground">
        {text}
      </div>
    );
  }
  // [T-055b SPEC §5.3] 对话正文 14px、行高 1.7(原 11px 用户反馈「字体太小看的累」)。
  return (
    <div
      data-slot="copilot-markdown"
      className={
        "rounded-lg bg-surface-muted px-2.5 py-1.5 text-sm leading-[1.7] text-muted-foreground " +
        "[&_p]:mb-1.5 [&_p]:leading-relaxed [&_p:last-child]:mb-0 " +
        "[&_strong]:font-semibold [&_strong]:text-foreground [&_em]:italic " +
        "[&_ul]:my-1 [&_ul]:ml-3.5 [&_ul]:list-disc [&_ul]:space-y-0.5 [&_li]:leading-relaxed"
      }
    >
      <ReactMarkdown remarkPlugins={copilotMarkdownPlugins(text)} components={MD_COMPONENTS}>
        {text}
      </ReactMarkdown>
    </div>
  );
});

// Chat 不可变地替换变化的消息。输入框和面板更新时，未变的正文与进度无需重新计算。
// 审批和工具内容仍由当前宿主渲染，不缓存依赖会话、选中项目和授权状态的回调。
const CopilotMessageRow = React.memo(function CopilotMessageRow({
  message, history, children,
}: {
  message: UIMessage;
  history: boolean;
  children: React.ReactNode;
}) {
  const text = joinCopilotMessageText(message.parts, {
    dedupeConsecutive: message.role === "assistant",
  });
  return (
    <li
      data-slot="copilot-message"
      data-role={message.role}
      role="listitem"
      className={
        message.role === "user"
          ? "flex min-w-0 max-w-[92%] flex-col gap-1 self-end"
          : "flex w-full min-w-0 flex-col gap-1 self-start"
      }
    >
      {text.trim() ? message.role === "user" ? (
        <CopilotUserMessageText text={displayUserMessageText(text)} />
      ) : (
        <ChatMarkdown history={history} text={text} />
      ) : null}
      {visibleWorkbenchProgress(message.parts).map(([operationId,line])=>(
        <div key={operationId} role="status"
          className="rounded-md border border-border/60 bg-surface-subtle/40 px-2.5 py-1.5 text-xs text-muted-foreground">
          {line}
        </div>
      ))}
      {children}
    </li>
  );
});

// 固定从最早的消息分组。追加时不搬动已有的行，焦点、选区和工具卡状态都保留。
// 逐行设置 content-visibility 会让长对话滚动时每帧检查数百个边界。
const MESSAGE_GROUP_SIZE = 16;
const HistoryFormatting = React.createContext(false);
function MessageGroups({ rows, richFrom, follow }: {
  rows: React.ReactElement<{history: boolean}>[];
  richFrom: number;
  follow: () => void;
}) {
  // 只在打开或切换历史时初始化。单条追加不能把已经排好的链接、选区退回纯文本。
  const [remaining, setRemaining] = React.useState(richFrom);
  const pending = Math.min(remaining, richFrom);
  React.useEffect(() => {
    if (pending === 0) return;
    // 每次最多八组，输入可打断旧正文的排版。进度只更新列表，不重绘输入和工具栏。
    React.startTransition(() => setRemaining(Math.max(0, pending - 8 * MESSAGE_GROUP_SIZE)));
  }, [pending]);
  React.useLayoutEffect(follow, [follow, pending]);
  const groups: React.ReactNode[] = [];
  for (let index = 0; index < rows.length; index += MESSAGE_GROUP_SIZE) {
    const group = rows.slice(index, index + MESSAGE_GROUP_SIZE);
    // 只在纯文字组等待排版时跳过屏外布局。完成后必须解除，否则读屏软件会遗漏历史。
    const staging = index < pending && group.every(row => row.props.history);
    groups.push(
      <li key={group[0]!.key} role="presentation" className="min-w-0 [gap:inherit]">
        <ol
          role="presentation"
          data-slot="copilot-message-group"
          className={cn(
            "flex min-w-0 flex-col [gap:inherit]",
            staging &&
              "[content-visibility:auto] [contain-intrinsic-block-size:auto_56rem]",
          )}
        >
          <HistoryFormatting.Provider value={index < pending}>
            {group}
          </HistoryFormatting.Provider>
        </ol>
      </li>,
    );
  }
  return groups;
}

/**
 * [T-473] 深链/稿面请求里的 functionKey 是一次性命令，不是会话永久上下文。
 * 同一个 key 的普通重渲不重新武装；只有入口命令真的变化时，下一次请求才再消费一次。
 */
export function createOneShotFunctionKey(
  initial?: string,
  initialIdentity: string | undefined = initial,
): {
  sync: (next?: string, identity?: string) => void;
  consume: () => string | null;
} {
  let currentIdentity = initialIdentity;
  let pending: string | null = initial ?? null;
  return {
    sync(next, identity = next) {
      if (identity === currentIdentity) return;
      currentIdentity = identity;
      pending = next ?? null;
    },
    consume() {
      const value = pending;
      pending = null;
      return value;
    },
  };
}

export function AICopilotContent({
  viewModel,
  embed,
}: AICopilotContentProps = {}) {
  const vm = viewModel ?? buildCopilotViewModel();

  // T-004 ChatBox:useChat 驱动流式对话(替掉旧的 createMessage→轮询 listMessages)。
  // transport 把请求打到 /api/chat(Vercel AI SDK streamText),body 带 ChatContext(三层注入)。
  // slice 2:页面层 surface + 按钮层 functionKey 从 URL 读(一键岛打开时带 ?surface=&fn=),
  // 让同一个全局面板按打开来源装配不同基础 skill + 预调专用工具。回复 token 级流式;可 stop()。
  const searchParams = useSearchParams();
  const pathname = usePathname() ?? "";
  // 使用当前React路由，不能在渲染中读尚未提交的window.location。
  // 完整query保留顺序和重复键，仅规范化编码；hash仅控制页面定位，不是聊天范围。
  const settingsReturnQuery=searchParams?.toString()??"";
  const settingsReturnHref=pathname+(settingsReturnQuery?`?${settingsReturnQuery}`:"");
  // [T-055b] 内嵌模式:surface/selection 由宿主 props 注入,URL 只保留 fn(预填话术仍可
  // 从稿面内深链触发);浮层模式维持全 URL 驱动。
  const surface =
    embed?.surface ?? (searchParams?.get("surface") || DEFAULT_SURFACE);
  const positioning = !embed && surface === "positioning";
  const [positioningHasMaster, setPositioningHasMaster] = React.useState(false);
  React.useEffect(() => {
    let active = true;
    if (!positioning || typeof client.getPositioningCenter !== "function") {
      setPositioningHasMaster(false);
      return () => { active = false; };
    }
    void client.getPositioningCenter({ params: undefined, query: undefined, body: undefined })
      .then((center) => {
        if (active) setPositioningHasMaster(Boolean((center as { profile?: unknown } | null)?.profile));
      })
      .catch(() => { if (active) setPositioningHasMaster(false); });
    return () => { active = false; };
  }, [positioning]);
  const positioningStarterBaseRef = React.useRef<string | null>(null);
  // 用户在本次会话里点了「继续深入当前账号」时记下当时的消息数：只有之后新产生的定位提案
  // 才自动采纳。只存内存，刷新/重放历史对话不会对旧卡片自动写入。
  const [positioningAutoAdoptFrom, setPositioningAutoAdoptFrom] = React.useState<number | null>(null);
  // [T-108] embed.request(稿面 AI 按钮发起)优先于 URL:functionKey/selection 从 request 读,
  // 让常驻 rail 无需 `?copilot=open` 深链就置顶专用工具 + 注入选中态(根治 T-108)。request 为
  // null(首帧/未发起)时回落 URL(浮层深链)/ embed.selection(常驻项目上下文),行为不变。
  // [T-716] “输入框里的话术”和“这句话对应的工具/段落锚点”必须是一个原子命令。
  // 旧实现直接在 render 时读取 Provider 的单一 request 槽，但预填为了保护用户已输入内容
  // 又可能保留上一条话术；一旦随后有另一个 openChat 覆盖 request，就会出现：输入框仍写着
  // “只改这一段”，发送体却已经没有 script_section 锚点。服务端只能按普通对话处理，模型便
  // 会猜工具甚至误走 video_edit_render。这里把已预填、尚未发送的 request 固定为
  // pendingComposerRequest，直到该轮发送结束才消费；新按钮是用户的明确动作，整条原子替换。
  const [consumedRequestNonce, setConsumedRequestNonce] = React.useState(0);
  const [pendingComposerRequest, setPendingComposerRequest] =
    React.useState<EmbeddedDraftChatRequest | null>(null);
  const pendingComposerRequestRef =
    React.useRef<EmbeddedDraftChatRequest | null>(null);
  // [T-732] 局部改稿按钮包含两个不同生命周期：functionKey 是只消费一次的明确命令；
  // script_section 是可供后续对话继续使用的轻量锚点。首轮候选成功后保留锚点，但自由文本
  // 不再强制走 script.patch——同一个对话模型会按本轮完整语义在局改、整稿或其他能力间选择。
  // 真正的 version/originalText 不信任这里的旧快照，route 每轮都会重读服务端当前稿面。
  const [stickyScriptPatchRequest, setStickyScriptPatchRequest] =
    React.useState<EmbeddedDraftChatRequest | null>(null);
  const stickyScriptPatchRequestRef =
    React.useRef<EmbeddedDraftChatRequest | null>(null);
  // 明确局部命令失败后只允许“重试”按钮复用，普通发送永远不读取这里，避免旧命令劫持新意图。
  const [retryableScriptPatchRequest, setRetryableScriptPatchRequest] =
    React.useState<EmbeddedDraftChatRequest | null>(null);
  const retryableScriptPatchRequestRef =
    React.useRef<EmbeddedDraftChatRequest | null>(null);
  const localComposerNonceRef = React.useRef(-1);
  const [composerLifecycleError, setComposerLifecycleError] =
    React.useState<string | null>(null);
  const inFlightComposerRequestRef = React.useRef<{
    nonce: number;
    functionKey?: string;
    messageCountBefore: number;
    mode: "required" | "available";
  } | null>(null);
  const providerRequest = embed?.request ?? null;
  const activeRequest =
    providerRequest && providerRequest.nonce > consumedRequestNonce
      ? providerRequest
      : null;
  const contextRequest =
    pendingComposerRequest ?? activeRequest ?? stickyScriptPatchRequest;
  const functionKey =
    contextRequest ? contextRequest.functionKey : searchParams?.get("fn") || undefined;
  const functionKeyCommandIdentity = contextRequest
    ? `request:${contextRequest.nonce}:${functionKey ?? ""}`
    : functionKey
      ? `url:${surface}:${functionKey}`
      : undefined;
  const entryFunctionKeyRef = React.useRef<
    ReturnType<typeof createOneShotFunctionKey> | null
  >(null);
  if (!entryFunctionKeyRef.current) {
    entryFunctionKeyRef.current = createOneShotFunctionKey(
      functionKey,
      functionKeyCommandIdentity,
    );
  } else {
    entryFunctionKeyRef.current.sync(functionKey, functionKeyCommandIdentity);
  }
  // T-027:选中态从 URL 读(一键岛带 ?selKind=&selId=&selTitle=),装进 ChatContext.selection →
  // 后端注入 system + 工具入参兜底,让 Copilot 知道用户"这条"指哪条,不再瞎答/反复索要标题。
  // [T-108] request.selection(稿面按钮带的 content_output)优先,其次 embed.selection(常驻项目),
  // 最后 URL(浮层深链)。
  const selKind =
    contextRequest?.selection?.kind ??
    embed?.selection?.kind ??
    (searchParams?.get("selKind") || undefined);
  const selId =
    contextRequest?.selection?.id ??
    embed?.selection?.id ??
    (searchParams?.get("selId") || undefined);
  const selTitle =
    contextRequest?.selection?.title ??
    embed?.selection?.title ??
    (searchParams?.get("selTitle") || undefined);
  const articleOutputId = searchParams?.get("selOutputId") || undefined;
  const articleVersionId = searchParams?.get("selVersionId") || undefined;
  const articleProjectId = searchParams?.get("selProjectId") || undefined;
  // [T-096] 会话作用域(scope)—— 历史列表/恢复/新对话的归属桶,与 surface(技能装配)解耦。
  // 入口 → scope 总表见 chat-scope.ts:内嵌右栏 = project:<id>;深链选中项目(复盘岛/选题卡
  // brief.fill)归并 project:<id>;一键岛 = surface:<name>;左下角/首页显式 ?scope=global;
  // 裸 ?copilot=open(旧深链)回落 global —— 全局入口不再借 topics 桶(根因链断点 1 根治)。
  const scope = resolveChatScope({
    scopeParam: embed ? null : searchParams?.get("scope") || null,
    // 注意传 URL 原始值(可能为 null),不传回落默认的 `surface` —— 裸打开必须判成 global。
    urlSurface: embed ? null : searchParams?.get("surface") || null,
    selKind: embed ? null : searchParams?.get("selKind") || null,
    selId: embed ? null : searchParams?.get("selId") || null,
    embed: embed
      ? {
          surface: embed.surface,
          persistKey: embed.persistKey,
          selection: embed.selection
            ? { kind: embed.selection.kind, id: embed.selection.id }
            : undefined,
        }
      : null,
  });
  const [sessionOwner,setSessionOwner]=React.useState(()=>conversationStorageOwner());
  React.useEffect(()=>{const sync=()=>setSessionOwner(conversationStorageOwner());window.addEventListener("creatoros:accounts-changed",sync);window.addEventListener("storage",sync);return ()=>{window.removeEventListener("creatoros:accounts-changed",sync);window.removeEventListener("storage",sync);};},[]);
  const liveSessionKey = JSON.stringify([sessionOwner, scope]);
  const assistantEngine = useAssistantEngine(positioning ? "positioning.generate" : "copilot.assist");
  const sessionAccountId = readCurrentAccountId();
  const creationScope = useCreationScope();
  const hasCreationWorkspace = Boolean(creationScope.groupId || creationScope.accountId);
  const [workspaceReturnDraft] = React.useState(()=>typeof window!=="undefined"?workspaceReturnDrafts.get(scope):undefined);
  React.useEffect(()=>{if(workspaceReturnDraft&&workspaceReturnDrafts.get(scope)===workspaceReturnDraft)workspaceReturnDrafts.delete(scope);},[scope,workspaceReturnDraft]);
  const liveSession = getLiveChatSession<Chat<UIMessage>, ChatTransport<UIMessage>, UIMessage>(
    liveSessionKey,
    session => new Chat<UIMessage>({
      id: liveSessionKey,
      transport: {
        sendMessages: options => {
          if (!session.transport) throw new Error("聊天连接尚未就绪");
          return session.transport.sendMessages(options);
        },
        reconnectToStream: options => {
          if (!session.transport) throw new Error("聊天连接尚未就绪");
          return session.transport.reconnectToStream(options);
        },
      },
      sendAutomaticallyWhen: input => session.shouldResume?.(input) ?? false,
    }),
  );
  const [settingsReturnDraft,setSettingsReturnDraft] = React.useState(()=>{
    const draft=modelSettingsReturnDraft;
    return draft&&draft.owner===sessionOwner&&draft.scope===scope&&draft.href===settingsReturnHref&&draft.session===liveSession&&draft.epoch===liveSession.epoch&&draft.conversationId===liveSession.conversationId?draft:null;
  });
  // 一次设置往返只消费一次；StrictMode 初始化阶段只读取，提交后再清除全局快照。
  React.useEffect(()=>{discardModelSettingsReturnDraft();},[]);
  // 新消息取当前设置；sourceEngines 仍冻结旧消息的执行器，transport 不重建。
  liveSession.executionEngine = assistantEngine.engine;
  const requestedEngineRef=React.useRef<"pi"|"codex"|undefined>(undefined);
  requestedEngineRef.current=assistantEngine.v2?undefined:assistantEngine.engine;
  const modelAdmissionRef=React.useRef<(ids:readonly string[])=>boolean>(()=>assistantEngine.available);
  modelAdmissionRef.current=ids=>assistantEngine.v2?(ids.length>0?(assistantEngine.canSubmitVision||assistantEngine.canSubmitText):assistantEngine.canSubmitText):assistantEngine.available;
  React.useLayoutEffect(() => acquireLiveChatSession(liveSessionKey,liveSession), [liveSessionKey,liveSession]);
  const liveSessionRef = React.useRef(liveSession);
  liveSessionRef.current = liveSession;
  const [historyTransitionError,setHistoryTransitionError]=React.useState<string|null>(null);
  React.useEffect(()=>setHistoryTransitionError(null),[liveSession]);
  // [T-055b] 上下文可摘:用户点掉 chip 后,本面板实例不再注入这份选中态(会话继续,
  // 只是后续轮次不带 selection/projectId)。
  const [selectionDismissed, setSelectionDismissed] = React.useState(false);
  // [T-716] 点一次新的稿面按钮就是一次新的明确选择。用户曾经摘掉过旧 chip，不能让那个
  // 面板级 dismissed 状态把新来的 script_section 一并吞掉，否则按钮看似有效、服务端却收不到
  // 段落锚点，模型只能反问 sectionId。nonce 每次点击单调递增，因此这里不会误复活旧选择。
  React.useEffect(() => {
    if ((activeRequest?.nonce ?? 0) > 0) setSelectionDismissed(false);
  }, [activeRequest?.nonce]);
  React.useEffect(() => {
    if (selKind === "article_section" && articleOutputId && articleVersionId && selId) setSelectionDismissed(false);
  }, [selKind, articleOutputId, articleVersionId, selId]);
  React.useEffect(() => {
    if (!activeRequest) return;
    if (
      activeRequest.functionKey === "script.patch" &&
      activeRequest.selection?.kind === "script_section"
    ) {
      retryableScriptPatchRequestRef.current = null;
      setRetryableScriptPatchRequest(null);
      stickyScriptPatchRequestRef.current = activeRequest;
      setStickyScriptPatchRequest(activeRequest);
      return;
    }
    // 用户显式点击了另一个功能，旧段落不应暗中污染新的工具调用。
    retryableScriptPatchRequestRef.current = null;
    setRetryableScriptPatchRequest(null);
    stickyScriptPatchRequestRef.current = null;
    setStickyScriptPatchRequest(null);
    if (pendingComposerRequestRef.current?.functionKey === "script.patch") {
      pendingComposerRequestRef.current = null;
      setPendingComposerRequest(null);
    }
  }, [activeRequest]);
  // [T-354] 次区(推荐指令 / 最近任务 / 继续任务 三卡)已整体下架 —— 用户真机反馈冗余(对话 +
  // 快捷 chip 已覆盖其功能;任务进度经对话区顶部完成通知卡呈现)。底层任务轮询保留(喂通知卡)。
  // 会话持久化(本切片):前端持一个 conversationId,放进 transport body(和 chatContext 并列)
  // 让后端续接同一会话;并从 /api/chat 的响应头 `x-conversation-id` 捕获后端 lazy 建/复用的
  // 会话 id 存起来。conversationId 随 scope 切换重置(不同入口各自独立会话)。
  const [conversationId, setConversationId] = React.useState<string | null>(
    liveSession.conversationId,
  );
  // conversationId 放 ref 供 transport 的 body(Resolvable 函数)读最新值,避免因 body 变化
  // 重建 transport(重建会打断进行中的流)。fetch 包装层用 ref 里的 setter 回写捕获到的 id。
  const conversationIdRef = React.useRef<string | null>(null);
  conversationIdRef.current = conversationId;
  const assetAliasRegistryRef = React.useRef<GeneratedAssetAliasRegistry>({
    activeBatchKey: null,
    activeBatchRank: -1,
    aliases: {},
  });
  React.useEffect(() => {
    const onAlias = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          alias?: string;
          assetId?: string;
          batchKey?: string;
          batchRank?: number;
        }>
      ).detail;
      const alias = detail?.alias?.trim() ?? "";
      const assetId = detail?.assetId?.trim() ?? "";
      const batchKey = detail?.batchKey?.trim() ?? "";
      const batchRank = detail?.batchRank;
      if (!alias || !assetId || !batchKey || typeof batchRank !== "number") return;
      assetAliasRegistryRef.current = registerGeneratedAssetAlias(
        assetAliasRegistryRef.current,
        { alias, assetId, batchKey, batchRank },
      );
    };
    window.addEventListener("creatoros:asset-alias-ready", onAlias);
    return () => window.removeEventListener("creatoros:asset-alias-ready", onAlias);
  }, []);
  // 捕获到 x-conversation-id 时:更新 state + 持久化。[T-096] 持久化桶 = scope(global /
  // project:<id> / surface:<name>,入口级隔离);ref 读最新值,让 fetch 包装闭包不随
  // key 变(避免重建 transport 打断流)。
  const scopeRef = React.useRef(scope);
  scopeRef.current = scope;
  const captureConversationId = React.useCallback((id: string) => {
    if (!id) return;
    liveSession.conversationId = id;
    writeStoredConversationId(scope, id,sessionOwner);
    if (liveSessionRef.current !== liveSession || conversationIdRef.current === id) return;
    conversationIdRef.current = id;
    setConversationId(id);
  }, [liveSession, scope,sessionOwner]);

  // 历史读取归属仅在本组件内存中使用；恢复整链与显式选择共享同一意图代次。
  const historyContext = React.useMemo(() => ({
    scope, owner: sessionOwner, key: liveSessionKey, session: liveSession,
    mounted: false, revision: 0, intent: 0,
  }), [scope, sessionOwner, liveSessionKey, liveSession]);
  const historyContextRef = React.useRef(historyContext);
  historyContextRef.current = historyContext;
  React.useLayoutEffect(() => {
    historyContext.mounted = true;
    historyContext.revision += 1;
    let observedOwner = conversationStorageOwner();
    const changed = () => {
      const owner = conversationStorageOwner();
      if (owner !== observedOwner) historyContext.revision += 1;
      observedOwner = owner;
    };
    window.addEventListener("creatoros:accounts-changed", changed);
    window.addEventListener("storage", changed);
    return () => {
      historyContext.mounted = false;
      historyContext.revision += 1;
      window.removeEventListener("creatoros:accounts-changed", changed);
      window.removeEventListener("storage", changed);
    };
  }, [historyContext]);
  const captureHistoryContext = React.useCallback(() => ({
    context: historyContext, revision: historyContext.revision, epoch: liveSession.epoch,
  }), [historyContext, liveSession]);
  type HistoryContextSnapshot = ReturnType<typeof captureHistoryContext>;
  const ownsHistoryContext = React.useCallback((snapshot: HistoryContextSnapshot) => {
    const current = snapshot.context;
    return historyContextRef.current === current && current.mounted &&
      current.revision === snapshot.revision && scopeRef.current === current.scope &&
      conversationStorageOwner() === current.owner && liveSessionRef.current === current.session &&
      current.session.epoch === snapshot.epoch;
  }, []);
  const invalidateHistoryReads = React.useCallback(() => {
    historyContext.intent += 1;
  }, [historyContext]);
  const beginHistoryRead = React.useCallback(() => {
    invalidateHistoryReads();
    return {...captureHistoryContext(), intent: historyContext.intent,
      messages: liveSession.chat.messages,
      blocked: preparationPending.current.has(liveSession) || ["submitted", "streaming"].includes(liveSession.chat.status)};
  }, [captureHistoryContext, historyContext, invalidateHistoryReads, liveSession]);
  type HistoryRead = ReturnType<typeof beginHistoryRead>;
  const ownsHistoryRead = React.useCallback((read: HistoryRead) =>
    !read.blocked && ownsHistoryContext(read) && read.context.intent === read.intent &&
    read.context.session.chat.messages === read.messages &&
    !preparationPending.current.has(read.context.session) &&
    !["submitted", "streaming"].includes(read.context.session.chat.status), [ownsHistoryContext]);

  // @项目引用(T-039b):输入框 @ 选中的项目。存在时等价「选中态项目」注入后端(见下 chatContextBody)。
  // 与 URL 带来的选中态(一键岛)并存时,URL 选中态优先(它是打开来源的强上下文);@ 只在无 URL
  // 选中态时生效,避免"面板从复盘岛打开、用户又 @ 了别的项目"两者打架。
  const [mentionedProject, setMentionedProject] =
    React.useState<MentionedProject | null>(null);

  const chatContextBody = React.useMemo(() => {
    const chatContext: {
      surface: string;
      // [T-096] 作用域声明(必带):服务端据它落 lazy 建会话的归属,并在续接时与库中会话
      // 的 scope 比对(不一致 4xx)—— 隔离锁在服务端。
      scope: string;
      projectId?: string;
      selection?: {
        kind: string;
        ids: string[];
        label?: string;
        artifactId?: string;
        versionId?: string;
        outputId?: string;
        sectionIndex?: number;
        excerpt?: string;
      };
      assetAliases?: Record<string, string>;
    } = { surface, scope };
    // [T-108] 稿面常驻 rail:embed.selection 是项目(kind=project),始终把它的 id 当 projectId 注入,
    // 让后端项目 facet 恒能读到本项目材料 —— 即使本轮 selection 主题被 request 换成 content_output
    // (稿面按钮带的 subject),项目上下文也不丢(overlay 深链路径原来没带 projectId,这里更完整)。
    if (embed?.selection?.kind === "project" && embed.selection.id) {
      chatContext.projectId = embed.selection.id;
    }
    if (!selectionDismissed && selKind && selId) {
      chatContext.selection = {
        kind: selKind,
        ids: [selId],
        ...(selTitle ? { label: selTitle } : {}),
        ...(contextRequest?.selection?.artifactId
          ? { artifactId: contextRequest.selection.artifactId }
          : {}),
        ...(contextRequest?.selection?.versionId
          ? { versionId: contextRequest.selection.versionId }
          : {}),
        ...(selKind === "article_section" && articleOutputId && articleVersionId
          ? { outputId: articleOutputId, versionId: articleVersionId }
          : {}),
        ...(Number.isInteger(contextRequest?.selection?.sectionIndex)
          ? { sectionIndex: contextRequest!.selection!.sectionIndex }
          : {}),
        ...(contextRequest?.selection?.excerpt
          ? { excerpt: contextRequest.selection.excerpt }
          : {}),
      };
      // T-039a:选中态 kind=project 时,selId 就是当前项目 id —— 顺带装进 chatContext.projectId,
      // 让后端复盘/项目相关 facet 能读到「这一条作品」的真文案/标题/数据/评论(原来没带 projectId →
      // 后端恒 null → 复盘只能账号级泛论)。复盘一键岛(review-analyze-island)正是以 kind=project 打开。
      if (selKind === "project") {
        chatContext.projectId = selId;
      } else if (selKind === "article_section" && articleProjectId) {
        chatContext.projectId = articleProjectId;
      }
    } else if (mentionedProject) {
      // T-039b @项目引用:无 URL 选中态时,把 @ 选中的项目当「选中态项目」注入 —— 复用 T-039a 机制
      // (kind=project → selection.label 进 system + projectId 让后端项目 facet 读到这条作品的真材料)。
      chatContext.selection = {
        kind: "project",
        ids: [mentionedProject.id],
        label: mentionedProject.title,
      };
      chatContext.projectId = mentionedProject.id;
    }
    return { chatContext };
  }, [
    surface,
    scope,
    selKind,
    selId,
    selTitle,
    articleOutputId,
    articleVersionId,
    articleProjectId,
    mentionedProject,
    selectionDismissed,
    embed?.selection?.kind,
    embed?.selection?.id,
    contextRequest?.selection?.artifactId,
    contextRequest?.selection?.versionId,
    contextRequest?.selection?.sectionIndex,
    contextRequest?.selection?.excerpt,
  ]);
  // [T-716] DefaultChatTransport 会被 useChat 的对话实例在首次挂载时持有。
  // 如果 transport.body 只闭包首帧 chatContextBody，后续在稿面点「AI 改写本段」时，
  // 界面 chip 虽然已经显示 script_section，真实网络请求却仍会发送首帧的 project
  // selection。用 ref 作为每轮请求的真值口：transport 可以保持稳定，body()
  // 在实际发送瞬间仍读到最新段落锚点。服务端随后还会再重读当前稿面版本与正文。
  const chatContextBodyRef = React.useRef(chatContextBody);
  chatContextBodyRef.current = chatContextBody;
  // [T-231⑨] 快捷 chip / 推荐指令的一次性 functionKey:点按钮只**预填**完整话术(T-055b
  // 铁律:绝不自动发),同时把语义对应的专用工具记在 ref 里;下一次发送时注入
  // chatContext.functionKey(服务端 applyFunctionKey 置顶 + forcedTool 第 0 步强制),
  // **读后即清**(一次性)—— 不污染后续自由对话轮次。放 ref 不放 state:body 是
  // Resolvable(每次请求求值),ref 更新不重建 transport(重建会打断进行中的流)。
  const draftEditor=useDraftChatRequest();
  const currentEditorState = draftEditor.readEditorState();
  const currentPreparation = currentEditorState?.preparation;
  const embeddedContentOwner = embed?.selection?.kind === "project" && currentPreparation &&
    (currentPreparation.owner === "wechat_article" || currentPreparation.owner === "graphic_post") &&
    currentPreparation.projectId === embed.selection.id &&
    currentPreparation.scopeKey === creationScopeKey(creationScope) &&
    currentEditorState.outputId && currentEditorState.outputId === currentPreparation.outputId
      ? currentPreparation.owner : null;
  React.useEffect(()=>()=>draftEditor.discardPreparedEditorTurn(embed?.request?.preparedEditorTurn),[draftEditor.discardPreparedEditorTurn,embed?.request?.preparedEditorTurn,liveSessionKey]);
  const preparedTargets=React.useRef<{editorTarget?:WorkEditorTarget;creationTarget?:WorkCreationTarget}>({});
  const workMessageSources=React.useRef(new Map<string,{conversationId:string;sourceMessageId:string;toolCallId?:string}>());
  const workSourceTurn=React.useRef<{conversationId:string;sourceMessageId:string;clientUserId:string;session:typeof liveSession;epoch:number}|null>(null);
  const preparedReceipt=React.useRef<{sourceMessageId?:string;conversationId?:string;sourceText?:string;attachmentIds?:string[];chatContext:Record<string,unknown>;executionEngine?:string}|null>(null);
  const receiptStorageKey=`creatoros:t1070:turn:${liveSessionKey}`;
  React.useEffect(()=>{try{const stored=sessionStorage.getItem(receiptStorageKey);preparedReceipt.current=stored?JSON.parse(stored):null;}catch{preparedReceipt.current=null;}},[receiptStorageKey]);
  const preparationPending=React.useRef(new WeakSet<typeof liveSession>());
  const [preparationRevision,refreshPreparation]=React.useReducer((revision:number)=>revision+1,0);
  const submissionAttempt=React.useRef<{
    text:string;
    request?:EmbeddedDraftChatRequest|null;
    session:typeof liveSession;
    epoch:number;
    attachmentIds:string[];
    networkStarted:boolean;
    preparationFailure:"workspace_required"|"engine_unavailable"|"preparation_failed"|null;
    taskNotCreated:boolean;
  }|null>(null);
  const submittedDraft=React.useRef(false);
  const recoveryMounted=React.useRef(true);
  React.useLayoutEffect(()=>{recoveryMounted.current=true;return()=>{recoveryMounted.current=false;};},[]);
  const ownsSubmissionAttempt=React.useCallback((attempt:NonNullable<typeof submissionAttempt.current>)=>
    recoveryMounted.current&&submissionAttempt.current===attempt&&liveSessionRef.current===attempt.session&&
    attempt.session.epoch===attempt.epoch&&conversationStorageOwner()===sessionOwner,[sessionOwner]);
  const currentSubmissionAttempt=submissionAttempt.current&&ownsSubmissionAttempt(submissionAttempt.current)?submissionAttempt.current:null;
  React.useLayoutEffect(()=>{
    if(submissionAttempt.current&&!ownsSubmissionAttempt(submissionAttempt.current)){
      submissionAttempt.current=null;
      setComposerLifecycleError(null);
    }
  },[liveSessionKey,liveSession,ownsSubmissionAttempt]);
  const sendPreparedRef=React.useRef<(text:string,request?:EmbeddedDraftChatRequest|null)=>Promise<void>>(async()=>{});
  const quickFunctionKeyRef = React.useRef<string | null>(null);
  // [T-813] 搜索卡「阅读全文」的一次性执行锚。和 functionKey 同轮消费，服务端在浏览器
  // 抓取前把 web.read 绑定到这个 URL，模型不能换成另一条搜索结果。
  const quickWebReadUrlRef = React.useRef<string | null>(null);
  // 附件只把素材 id 放进本轮 transport body。字节由服务端按当前用户/账号重新验属主后临时读取，
  // 不进对话 JSON、URL、localStorage 或日志。ref 持有“正在发出的这一轮”，避免 picker 清空后丢失。
  const requestAttachmentIdsRef = React.useRef<string[]>([]);
  const attachmentPickerRef = React.useRef<CopilotAttachmentPickerHandle | null>(null);
  const [attachmentState, setAttachmentState] = React.useState<CopilotAttachmentState>({
    ids: [],
    uploading: false,
    count: 0,
  });
  const selectedEngineAvailable=modelAdmissionRef.current(attachmentState.ids);
  const handleAttachmentStateChange = React.useCallback(
    (next: CopilotAttachmentState) => setAttachmentState(next),
    [],
  );
  const taskControl=React.useRef(liveSession.control);
  taskControl.current=liveSession.control;
  const [pendingStop,setPendingStop]=React.useState<{session:typeof liveSession;turnKey:string|undefined}|null>(null);
  const stopPending=pendingStop?.session===liveSession&&pendingStop.turnKey===liveSession.control.turnKey;
  const transport = React.useMemo(
    () =>
      new DefaultChatTransport<UIMessage>({
        api: "/api/chat",
        prepareSendMessagesRequest:({body,id,messages,trigger,messageId})=>{
          const source=messages.findLast(message=>message.role==="user");
          let engine=source?liveSession.sourceEngines.get(source.id):undefined;
          if(!engine&&trigger!=="regenerate-message"){
            engine=requestedEngineRef.current;if(source&&engine)liveSession.sourceEngines.set(source.id,engine);
          }
          const {executionEngine:_requested,...withoutEngine}=body??{};
          return {body:{...(trigger!=="regenerate-message"&&requestedEngineRef.current===undefined?withoutEngine:body),id,messages,trigger,messageId,...(engine?{executionEngine:engine}:{})}};
        },
        // [T-220] 每次请求注入当前选中号 header(与 dispatch 同源 localStorage 真值)。chat route
        //   据此 stamp 工具产的 asset(截图/封面)当前号 —— 此前漏注入 → chat 全程无号 → asset
        //   account_id=NULL → blob 取回 404 破图。未选号 → 不带(server 退化全局)。
        // [T-691] 复用统一入口；除账号 header/握手外，会在发请求前同步账号 cookie，
        // 避免切号瞬间 header 与 RSC cookie 差一拍而读到另一个项目空间。
        headers: (): Record<string, string> => creatorApiHeaders(),
        // body 是 Resolvable(每次发请求求值):把当前 conversationId(ref 读最新)和 chatContext
        // 一起带上。首轮 conversationId 为 null → 不带,后端 lazy 建;拿到响应头后续轮带上续接。
        body: () => {
          if (liveSession.control.observingHistory) return {conversationId:liveSession.conversationId};
          // [T-231⑨/T-473] chip 与入口 command 都是 one-shot；chip 是更晚的用户显式动作，
          // 本轮覆盖入口 command。二者读后即清，后续自由对话不再强制重复工具。
          const quickFn = quickFunctionKeyRef.current;
          quickFunctionKeyRef.current = null;
          const requestedFn =
            quickFn ?? entryFunctionKeyRef.current?.consume() ?? null;
          const webReadUrl =
            requestedFn === "web.read" ? quickWebReadUrlRef.current : null;
          quickWebReadUrlRef.current = null;
          const latestChatContext = chatContextBodyRef.current.chatContext;
          const frozenTargets=preparedTargets.current;
          const chatContext = requestedFn
            ? { ...latestChatContext, functionKey: requestedFn }
            : latestChatContext;
          return {
            chatContext: {
              ...chatContext,
              ...frozenTargets,
              ...(webReadUrl ? { webReadUrl } : {}),
              ...(Object.keys(assetAliasRegistryRef.current.aliases).length
                ? { assetAliases: assetAliasRegistryRef.current.aliases }
                : {}),
            },
            ...(liveSession.conversationId
              ? { conversationId: liveSession.conversationId }
              : {}),
            ...(requestAttachmentIdsRef.current.length > 0
              ? { attachmentIds: requestAttachmentIdsRef.current }
              : {}),
          };
        },
        // useChat 不直接暴露响应头 → 在 transport 的 fetch 层包一层,读 `x-conversation-id`
        // 后原样把 Response 交回给 SDK(不改流)。这是本 SDK 版本捕获会话 id 最稳的办法。
        fetch: async (input, init) => {
          const epoch = liveSession.epoch;
          const attempt=submissionAttempt.current;
          if(attempt&&attempt.session===liveSession&&attempt.epoch===epoch&&liveSessionRef.current===liveSession&&conversationStorageOwner()===sessionOwner&&!attempt.networkStarted){attempt.networkStarted=true;submittedDraft.current=true;attempt.request?.onCreationSubmission?.("submitted-unknown");}
          const sourceHeaders=new Headers(init?.headers);
          const clientUserId=liveSession.chat.messages.filter(message=>message.role==='user').at(-1)?.id;
          const res = await liveSession.control.fetch(input as RequestInfo, init);
          try {
            const sourceTaskId=res.headers.get("x-ai-task-id");
            if(sourceTaskId&&liveSession.epoch===epoch&&liveSessionRef.current===liveSession)rememberAssistantSourceScope(sourceTaskId,sourceHeaders);
            const cid = res.headers.get("x-conversation-id");
            const sourceMessageId=res.headers.get("x-source-message-id");
            if(cid&&sourceMessageId&&clientUserId&&liveSessionRef.current===liveSession&&liveSession.epoch===epoch)workSourceTurn.current={conversationId:cid,sourceMessageId,clientUserId,session:liveSession,epoch};
            if((sourceMessageId||cid)&&preparedReceipt.current&&liveSession.epoch===epoch){preparedReceipt.current={...preparedReceipt.current,...(sourceMessageId?{sourceMessageId}:{}),...(cid?{conversationId:cid}:{})};sessionStorage.setItem(receiptStorageKey,JSON.stringify(preparedReceipt.current));const executionEngine=preparedReceipt.current.executionEngine;if(sourceMessageId&&(executionEngine==="codex"||executionEngine==="pi"))liveSession.sourceEngines.set(sourceMessageId,executionEngine);}
            if (cid && liveSession.epoch === epoch) captureConversationId(cid);
          } catch {
            /* 读头失败不影响流式 */
          }
          // SEMANTIC_BOUNDARY_ALLOW: only the exact own persistence-stage error envelope; no provider or content classification.
          // This route returns before durable.submit. Generic 500/503, transport loss, and regenerate remain UNKNOWN/original recovery.
          if(res.status===500&&!res.headers.get("x-ai-task-id")&&!res.headers.get("x-source-message-id")&&attempt&&ownsSubmissionAttempt(attempt)){
            try{const wire=typeof init?.body==="string"?JSON.parse(init.body):null;const payload=await res.clone().json();
              if(wire?.trigger==="submit-message"&&wire?.messages?.at(-1)?.role==="user"&&payload?.error==="消息保存失败，请重试。"){attempt.taskNotCreated=true;setPrompt(attempt.text);setComposerLifecycleError("消息保存未完成，本轮尚未启动任务。");}
            }catch{/* Unconfirmed response stays unconfirmed; never manufacture a source/task identity. */}
          }
          return res;
        },
      }),
    [captureConversationId],
  );
  // [T-673] 每个 approval id 只允许自动续跑一次。正常流会推进为 output-available；若服务端/
  // provider 流畸形而仍停在 approval-responded，本 Set 会熔断自动重发，避免同一调用无限转圈。
  const resumedApprovalIdsRef = React.useRef(new Set<string>());
  const resumeApprovedToolsOnce = React.useCallback(
    ({ messages: currentMessages }: { messages: UIMessage[] }) =>
      shouldResumeToolApprovalOnce(
        currentMessages,
        resumedApprovalIdsRef.current,
        lastAssistantMessageIsCompleteWithApprovalResponses,
      ),
    [],
  );

  // [T-231⑩] regenerate:@ai-sdk/react 现成的「重发最后一轮」API(对话出错时的重试通路)。
  // [T-263] addToolApprovalResponse:HITL 授权卡「允许/拒绝」的回执口。sendAutomaticallyWhen 挂
  // lastAssistantMessageIsCompleteWithApprovalResponses —— local.read 的授权响应齐了就
  // **同回合自动 resume** execute,无新 user 消息、无第二回合叙述(根治「点了还得手动发」)。
  liveSession.transport = transport;
  liveSession.shouldResume = input => conversationStorageOwner() === sessionOwner && resumeApprovedToolsOnce(input);
  const {
    messages,
    sendMessage,
    status,
    stop,
    setMessages,
    error,
    clearError,
    regenerate,
    addToolApprovalResponse,
  } = useChat({
    chat: liveSession.chat,
    experimental_throttle: 50,
  });
  function workSourceLocation(message:(typeof messages)[number],toolCallId:string){
    const metadata=message.metadata as {sourceMessageId?:unknown}|undefined;
    if(typeof metadata?.sourceMessageId==='string'&&conversationId)return {conversationId,sourceMessageId:metadata.sourceMessageId,toolCallId};
    let known=workMessageSources.current.get(message.id);
    if(!known){const turn=workSourceTurn.current,index=messages.findIndex(row=>row.id===message.id),prior=messages.slice(0,index).filter(row=>row.role==='user').at(-1);if(turn&&turn.session===liveSession&&turn.epoch===liveSession.epoch&&message.role==='assistant'&&prior?.id===turn.clientUserId){known={conversationId:turn.conversationId,sourceMessageId:turn.sourceMessageId};workMessageSources.current.set(message.id,known);}}
    return known?{...known,toolCallId}:null;
  }
  React.useEffect(() => {
    if (liveSession.conversationId && conversationIdRef.current !== liveSession.conversationId) {
      conversationIdRef.current = liveSession.conversationId;
      setConversationId(liveSession.conversationId);
    }
  }, [liveSession, messages, status]);
  const [stoppedObservation,setStoppedObservation]=React.useState<{session:typeof liveSession;epoch:number}|null>(null);
  const stopTask=async()=>{
    if(stopPending)return;
    draftEditor.discardPreparedEditorTurn(embed?.request?.preparedEditorTurn);
    const session=liveSessionRef.current,epoch=++session.epoch;
    setRecoveryStalled(true); // 先使原轮计时/异步回调失效，再等待取消回执。
    const intent={session,turnKey:session.control.turnKey};
    setPendingStop(intent);
    try{
      const accepted=await session.control.cancel();
      if(accepted&&session.epoch===epoch&&session.control.turnKey===undefined){
        if(session.control.stopOutcome==="waiting_stopped"&&liveSessionRef.current===session){setStoppedObservation({session,epoch});setComposerLifecycleError("原请求提交结果尚待确认");}
        session.chat.stop();
        session.chat.clearError?.();
        if(session.control.stopOutcome!=="waiting_stopped"){
          session.control.release?.();setComposerLifecycleError(null);setStoppedObservation(null);
        }
      }
    }catch{
      if(liveSessionRef.current===session&&session.epoch===epoch&&session.control.turnKey===intent.turnKey)setComposerLifecycleError("停止请求尚未确认，请重试停止，或到任务中心核对原任务。");
    }finally{setPendingStop(current=>current===intent?null:current);}
  };
  const streaming = status === "streaming" || status === "submitted";
  React.useLayoutEffect(() => {
    if (streaming) invalidateHistoryReads();
  }, [streaming, invalidateHistoryReads]);
  const recoveryAttemptsRef = React.useRef(0);
  const recoveryTurnKeyRef = React.useRef("");
  const [recoveryStalled, setRecoveryStalled] = React.useState(false);
  const recoveryTurnKey = messages.findLast((message) => message.role === "user")?.id ?? "";
  const currentTaskId = taskControl.current.currentTaskId();
  const hasDurableTaskReceipt = currentTaskId !== null;
  const resetRecoveryBudget = React.useCallback(() => {
    recoveryAttemptsRef.current = 0;
    setRecoveryStalled(false);
  }, []);
  React.useEffect(() => {
    if (recoveryTurnKeyRef.current === recoveryTurnKey) return;
    recoveryTurnKeyRef.current = recoveryTurnKey;
    resetRecoveryBudget();
  }, [recoveryTurnKey, resetRecoveryBudget]);
  React.useEffect(() => {
    if (!error && !composerLifecycleError && status === "ready") {
      resetRecoveryBudget();
    }
  }, [composerLifecycleError, error, resetRecoveryBudget, status]);
  // [T-332 S4] AI 流式生成中 = 进行中的前台操作:登记进 foreground-activity 注册表,
  // 账号切换器切号前会据此弹确认「有进行中的操作,切号会离开当前页面」(SPEC §6.1)。
  useForegroundActivity("AI 编导正在生成回复", streaming);

  // [T-276] 待决的 local.read 授权(approval-requested)—— 支撑两件事:
  //   ① 一次「总是允许该目录」批量放行同目录其它待决卡(读文件夹别逐个弹);
  //   ② 有待授权时提交排队(不并发触发新一轮,仿 Claude Code 的权限门)。
  const pendingLocalReads = React.useMemo(() => {
    const out: Array<{ approvalId: string; path: string }> = [];
    for (const m of messages) {
      if (m.role !== "assistant") continue;
      for (const p of m.parts) {
        if (!isToolUIPart(p)) continue;
        if (getToolName(p) !== "local.read") continue;
        if (p.state !== "approval-requested") continue;
        const id = p.approval?.id ?? "";
        const path = ((p.input ?? {}) as { path?: string }).path ?? "";
        if (id) out.push({ approvalId: id, path });
      }
    }
    return out;
  }, [messages]);
  const hasPendingApproval = pendingLocalReads.length > 0;
  const visibleArtifactRefs=React.useMemo(()=>{
    const refs=new Set<string>();
    for(const message of messages)for(const part of message.parts){
      if(!isToolUIPart(part)||part.state!=="output-available"||!["artifact.register","artifact.copy"].includes(getToolName(part)))continue;
      const result=workbenchResultOf(part.output),artifact=workbenchArtifactSchema.safeParse(workbenchPayload(result));
      if(artifact.success&&result?.status==="succeeded")refs.add(`${artifact.data.artifactId}@${artifact.data.version}`);
    }
    return refs;
  },[messages]);

  // [T-276] 目录授权批量放行:一张卡点「总是允许该目录」→ 服务端已把该文件所在目录落进授权表,
  //   把**直接父目录相同**的其它待决 local.read 卡一并批准(读文件夹的多文件读共享父目录)。
  //   只匹配同一层目录(不递归、不跨目录),稳妥;匹配不到的保持独立待决。全部批准后
  //   sendAutomaticallyWhen 一次性 resume 续跑各读取。
  const approveDirBatch = React.useCallback(
    (approvalId: string) => {
      void addToolApprovalResponse({ id: approvalId, approved: true });
      const self = pendingLocalReads.find((x) => x.approvalId === approvalId);
      const dir = self?.path ? parentDirOf(self.path) : "";
      if (!dir) return;
      for (const pr of pendingLocalReads) {
        if (pr.approvalId === approvalId || !pr.path) continue;
        if (parentDirOf(pr.path) === dir) {
          void addToolApprovalResponse({ id: pr.approvalId, approved: true });
        }
      }
    },
    [pendingLocalReads, addToolApprovalResponse],
  );

  // 只在打开长历史时推迟较早消息的 Markdown 排版。直接读取新消息，不复用上一会话的内容。
  // 最近 16 条始终完整排版，较早的纯文字消息保留 DOM，避免每次打开和拖宽都为全量历史重新布局。
  const richFrom = messages.length > 48 ? messages.length - MESSAGE_GROUP_SIZE : 0;
  const messagesScrollRef = React.useRef<HTMLDivElement | null>(null);
  const autoFollowRef = React.useRef(true);
  const followAfterFormatting = React.useCallback(() => {
    const el = messagesScrollRef.current;
    if (el && autoFollowRef.current) el.scrollTop = el.scrollHeight;
  }, []);
  const scrollOwner = React.useRef<{first?: string; turn: string}>({turn:""});
  const handleMessagesScroll = React.useCallback(() => {
    const el = messagesScrollRef.current;
    if (!el) return;
    autoFollowRef.current =
      el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  }, []);
  React.useLayoutEffect(() => {
    const el = messagesScrollRef.current;
    if (!el) return;
    // 切换会话和主动追问时跟随到最新。上翻后，助手分多条回答也不能抢走阅读位置。
    const first = messages[0]?.id;
    if (scrollOwner.current.first !== first || scrollOwner.current.turn !== recoveryTurnKey) {
      autoFollowRef.current = true;
      scrollOwner.current = { first, turn: recoveryTurnKey };
    }
    if (positioning && messages.length === 0) el.scrollTop = 0;
    else if (autoFollowRef.current) el.scrollTop = el.scrollHeight;
  }, [messages, streaming, positioning, recoveryTurnKey]);

  // [T-094] 本轮流式错误 → 人话气泡:服务端 onError 已转人话;若客户端拿到的仍是原始机器码
  // (装配期 4xx 等路径),这里再过一次共享映射兜底。命中「换模型可解」类附「去设置」链接。
  const terminalScriptSelectionError = isTerminalScriptSelectionError(error);
  const receiptForRecovery=preparedReceipt.current;
  type TurnReceipt = ReturnType<typeof chatTurnReceipts>[number];
  // 最近任务只含一页。另保留正在阅读的那一轮，后续同一条消息的新回执优先。
  const [turnIndex,setTurnIndex] = React.useState<{recent:TurnReceipt[]; checked?:TurnReceipt}>({recent:[]});
  type TaskCheck = {read:HistoryRead} & (
    {state:"checking"|"unavailable"|"mismatch"} | {state:"verified";turn:TurnReceipt}
  );
  const [taskCheck,setTaskCheck] = React.useState<TaskCheck | null>(null);
  const check = taskCheck && ownsHistoryRead(taskCheck.read) ? taskCheck : null;
  // 失效即释放读取快照，避免切换会话后继续持有原消息数组。
  React.useEffect(() => {
    if (taskCheck && !check) setTaskCheck(null);
  }, [taskCheck,check]);
  const verified = check?.state === "verified" ? check.turn : undefined;
  const latest = messages.at(-1);
  // 等待提示和终态处理只信末条助手消息与当前响应头一致的执行回执。
  const execution = (latest?.metadata as {execution?:{executionTaskId?:unknown;status?:unknown;attempt?:unknown}}|undefined)?.execution;
  const currentExecution = currentTaskId && latest?.role === "assistant" && execution?.executionTaskId === currentTaskId
    ? execution : undefined;
  const matchesLatest = (row:TurnReceipt) =>
    row.conversationId === conversationId && row.sourceId === latest?.id;
  const latestTurn = verified ?? (!streaming && !error && !composerLifecycleError && latest?.role === "user"
    ? turnIndex.recent.find(matchesLatest) ?? (turnIndex.checked && matchesLatest(turnIndex.checked) ? turnIndex.checked : undefined)
    : undefined);
  const original = !streaming && currentTaskId ? liveSession.control.originalTask : null;
  const savedId = savedChatTaskId(latest);
  const inspectionTarget = currentTaskId && original?.executionTaskId === currentTaskId && liveSession.control.originalBusinessTaskId
    ? {businessId:liveSession.control.originalBusinessTaskId,conversationId:original.conversationId,
       sourceId:original.sourceMessageId,taskId:currentTaskId}
    : !currentTaskId && conversationId && latest && savedId
      ? {businessId:savedId,conversationId,sourceId:latest.id,taskId:latestTurn?.taskId}
      : null;
  // 仅重读原消息关联的任务。核对按钮没有订阅、提交或继续执行的权限。
  const inspectOriginalTask = async () => {
    if (!inspectionTarget || check?.state === "checking") return;
    const read = beginHistoryRead();
    if (!ownsHistoryRead(read)) return;
    setTaskCheck({read,state:"checking"});
    try {
      const {businessId,taskId,sourceId,conversationId} = inspectionTarget;
      const task = await client.getTask({params:{taskId:businessId},query:undefined,body:undefined});
      if (!ownsHistoryRead(read)) return;
      const turn = task && chatTurnReceipts([task as unknown as WireTask])[0];
      if (!turn || turn.businessId !== businessId || turn.conversationId !== conversationId ||
          turn.sourceId !== sourceId || (taskId && turn.taskId !== taskId)) {
        setTaskCheck({read,state:"mismatch"});
        return;
      }
      setTaskCheck({read,state:"verified",turn});
    } catch {
      if (ownsHistoryRead(read)) setTaskCheck({read,state:"unavailable"});
    }
  };
  // 手动继续涉及执行授权。除会话、末条消息，还要核对该消息保存的原任务身份。
  const restoredPause = latestTurn?.code === CHAT_MODEL_RETRY_PAUSED && !currentTaskId &&
    latestTurn.businessId && latestTurn.businessId === savedChatTaskId(latest)
      ? latestTurn : undefined;
  const restoredStop = verified?.code ?? (latestTurn?.code === CHAT_MODEL_RETRY_PAUSED ? restoredPause?.code :
    !currentTaskId || latestTurn?.taskId === currentTaskId ? latestTurn?.code : undefined);
  const chatError = React.useMemo<{
    title:string;message:string;suggestSwitchModel:boolean;suggestOpenCredits:boolean;suggestOpenPositioning:boolean;
    resumableTask?:{executionTaskId:string;status:"waiting_user"|"paused";epoch:number;history?:TurnReceipt;errorCode?:string;attempt?:number};
    suggestOpenEngine?:boolean;suggestOpenWorkspace?:boolean;suggestInspectTasks?:boolean;suggestNewPositioningConversation?:boolean;canRetry:boolean;autoRecover:boolean;retryLabel?:string;retryDisabled?:boolean;canRetryWithoutMessages?:boolean;
  }|null>(() => {
    const waitingStopped=stoppedObservation?.session===liveSession&&stoppedObservation.epoch===liveSession.epoch&&liveSession.control.stopOutcome==="waiting_stopped";
    if(waitingStopped||isModelBenefitRefreshPending(error))return {
      title:waitingStopped?"已停止等待，原请求结果待核对":"官方模型暂未核对完成",
      message:waitingStopped?"本轮仅停止等待，原请求可能已经建立任务。请先查看原对话的历史记录，再决定是否继续。系统不会自动重发。":"刚才输入和原对话已保留。请先查看历史记录，再决定是否继续。也可以切换自配模型，系统不会自动重发。",
      suggestSwitchModel:true,suggestInspectTasks:true,suggestOpenCredits:false,suggestOpenPositioning:false,canRetry:false,autoRecover:false,
    };
    if(historyTransitionError)return {title:"历史记录未切换",message:historyTransitionError,suggestSwitchModel:false,suggestOpenCredits:false,suggestOpenPositioning:false,canRetry:false,autoRecover:false};
    if (check && !verified?.code && !(verified?.status === "unknown_result" && error?.message === "CHAT_MODEL_RESPONSE_INTERRUPTED")) {
      const message = check.state === "checking" ? "正在核对原任务…" :
        check.state === "mismatch" ? "无法确认原任务与当前对话的对应关系，请查看历史记录。" :
        check.state === "unavailable" ? "暂时无法核对原任务，请稍后再试。" : checkedTaskStatus(verified?.status);
      return {
        title:"原任务状态",message,suggestInspectTasks:true,suggestSwitchModel:false,
        suggestOpenCredits:false,suggestOpenPositioning:false,canRetry:false,autoRecover:false,
      };
    }
    if (!error && !composerLifecycleError && !restoredStop) return null;
    if(composerLifecycleError&&currentSubmissionAttempt&&!currentSubmissionAttempt.networkStarted&&currentSubmissionAttempt.preparationFailure){
      if(currentSubmissionAttempt.preparationFailure==="workspace_required"){
        return {title:"先选择账号组",message:"本轮尚未发送，原输入和附件已保留。请先选择或创建账号组；空组也可以创作，无需先绑定平台账号。",suggestSwitchModel:false,suggestOpenCredits:false,suggestOpenPositioning:false,suggestOpenWorkspace:!hasCreationWorkspace,canRetry:hasCreationWorkspace,autoRecover:false,retryLabel:"继续本轮",retryDisabled:!hasCreationWorkspace};
      }
      const engineReady=modelAdmissionRef.current(currentSubmissionAttempt.attachmentIds)&&!assistantEngine.checking;
      const engineFailure=currentSubmissionAttempt.preparationFailure==="engine_unavailable"||!engineReady;
      return {
        title:engineFailure?(engineReady?"编导引擎已就绪":assistantEngine.checking?"正在检查编导引擎":"编导引擎尚未就绪"):"稿件尚未准备好",
        message:engineFailure?(engineReady?"本轮尚未发送，原请求和附件已保留。点击继续本轮即可按当前设置发送。":"本轮尚未发送，原请求和附件已保留。请检查编导引擎，待就绪后继续本轮。"):
          "本轮尚未发送，原话、目标和附件已保留。请先处理稿件的保存状态，再继续本轮。",
        suggestSwitchModel:false,suggestOpenCredits:false,suggestOpenPositioning:false,suggestOpenEngine:engineFailure,
        canRetry:true,autoRecover:false,retryLabel:"继续本轮",retryDisabled:!engineReady,
      };
    }
    if(currentSubmissionAttempt?.taskNotCreated){
      const canRead=Boolean(conversationIdRef.current);
      return {title:"本轮尚未启动任务",message:canRead?"消息保存未完成，输入已保留。请先核对当前对话，再决定是否重新发送。":"消息保存未完成，输入已保留。这轮尚未开始，请稍后再核对当前对话。",suggestSwitchModel:false,suggestOpenCredits:false,suggestOpenPositioning:false,canRetry:canRead,autoRecover:false,retryLabel:"核对原对话",retryDisabled:!canRead,canRetryWithoutMessages:true};
    }
    const receipt=receiptForRecovery;
    if(composerLifecycleError&&receipt&&(receipt.chatContext.editorTarget||receipt.chatContext.creationTarget)&&!receipt.sourceMessageId&&(!currentSubmissionAttempt||currentSubmissionAttempt.networkStarted)){
      const canRead=Boolean(receipt.conversationId??conversationIdRef.current);
      return {
        title:"原请求结果待确认",
        message:canRead?"原请求未重复提交。核对原对话回执后，再查看原任务与候选结果。":"原请求未重复提交，正在等待原会话回执。取得回执后，可以核对原请求。",
        suggestSwitchModel:false,suggestOpenCredits:false,suggestOpenPositioning:false,
        canRetry:true,autoRecover:false,retryLabel:"核对原请求",retryDisabled:!canRead,canRetryWithoutMessages:true,
      };
    }
    if (!error && composerLifecycleError) {
      if (recoveryStalled) {
        return {
          title: "自动恢复暂未取得进展",
          message: hasDurableTaskReceipt
            ? "后台任务和已完成内容都已保留。连接暂未恢复，你可以稍后回来，或继续恢复当前轮次。"
            : "输入和已完成内容已保留，但后台任务尚未建立。你可以继续恢复当前轮次。",
          suggestSwitchModel: false,
          suggestOpenCredits: false,
          suggestOpenPositioning: false,
          canRetry: true,
          autoRecover: false,
        };
      }
      return {
        title: "正在恢复本轮生成",
        message: "输入和已完成内容已保留，系统正在沿原任务补全结果。",
        suggestSwitchModel: false,
        suggestOpenCredits: false,
        suggestOpenPositioning: false,
        canRetry: false,
        autoRecover: true,
      };
    }
    if (!error && !restoredStop) return null;
    const raw = restoredStop ?? (error?.message || String(error));
    if(/\bCHAT_MODEL_RESPONSE_INTERRUPTED\b/.test(raw))return {
      title:"本轮生成已暂停",
      message:composerLifecycleError??"模型没有返回完整结果，输入和已有内容已保留。继续前会核对原任务；无法安全恢复时会保持暂停。",
      suggestSwitchModel:false,suggestOpenCredits:false,suggestOpenPositioning:false,suggestInspectTasks:true,
      canRetry:Boolean(liveSession.control.originalTask)&&messages.some(message=>message.role==="user"),autoRecover:false,retryLabel:"继续原任务",
    };
    const human = humanizeAiErrorMessage(raw);
    // 回执可能晚到或缺失。明确的格式终态不能被下面的断线恢复逻辑重新提交。
    if (human?.code === "structured_output_invalid") return {
      title:"本轮生成已停止",message:human.message,suggestSwitchModel:false,suggestOpenCredits:false,
      suggestOpenPositioning:false,canRetry:false,autoRecover:false,
    };
    if (human?.code === "result_unconfirmed") return {
      title:verified?"已核对原任务":"本轮对话已停止",
      message:human.message.replace("在任务中心核对原任务","核对原任务"),suggestSwitchModel:false,suggestOpenCredits:false,
      suggestOpenPositioning:false,suggestOpenEngine:human.suggestOpenEngine,
      suggestInspectTasks:true,suggestNewPositioningConversation:positioning,canRetry:false,autoRecover:false,
    };
    const state = currentExecution?.status;
    if (human?.code === "model_retry_paused") {
      const taskId = verified?.taskId ?? restoredPause?.taskId ??
        (state === "waiting_user" && liveSession.control.originalTask?.executionTaskId === currentTaskId
          ? currentTaskId : undefined);
      return {
        title:"本轮生成已暂停",message:human.message,suggestSwitchModel:false,suggestOpenCredits:false,
        suggestOpenPositioning:false,suggestInspectTasks:!taskId,canRetry:false,autoRecover:false,
        resumableTask:taskId ? {
          executionTaskId:taskId,status:"waiting_user",epoch:liveSession.epoch,history:restoredPause,
          errorCode:CHAT_MODEL_RETRY_PAUSED,
          attempt:!verified && !restoredPause && typeof currentExecution?.attempt==="number" ? currentExecution.attempt : undefined,
        } : undefined,
      };
    }
    if(state==="failed" || state==="waiting_user" || state==="paused" || state==="blocked"){
      const hint = chatExecutionHint(raw) ?? human;
      const titles = {failed:"本轮生成失败",waiting_user:"本轮需要你处理",paused:"本轮生成已暂停",blocked:"本轮生成受阻"};
      const fallback = {
        failed:"任务已结束，未能完成生成。请检查模型连接后再试。",
        waiting_user:"请检查模型配置、登录状态或待确认的操作。原对话已保留。",
        paused:"任务已暂停，已完成的内容仍在原对话中。",
        blocked:"任务暂时无法继续，请核对当前账号组和访问权限。",
      };
      return {
        title:titles[state],message:hint?.message??fallback[state],
        suggestSwitchModel:hint?.suggestSwitchModel??(state==="failed"||state==="waiting_user"),
        suggestOpenEngine:hint?.suggestOpenEngine,
        suggestOpenCredits:hint?.suggestOpenCredits??false,suggestOpenPositioning:hint?.suggestOpenPositioning??false,
        suggestNewPositioningConversation:positioning&&state==="failed",
        resumableTask:currentTaskId && liveSession.control.originalTask?.executionTaskId===currentTaskId &&
          (state==="waiting_user"||state==="paused") ? {executionTaskId:currentTaskId,status:state,epoch:liveSession.epoch} : undefined,
        canRetry:false,autoRecover:false,
      };
    }
    const chatApiPublicError = extractChatApiPublicError(error);
    const localPatchWasPreserved =
      (pendingComposerRequest?.functionKey === "script.patch" ||
        retryableScriptPatchRequest?.functionKey === "script.patch") &&
      !human?.suggestOpenCredits &&
      !chatApiPublicError;
    const publicMessage =
      (terminalScriptSelectionError
        ? "稿面版本已经变化，本次局部改写已结束。你可以继续普通对话；如需改这一段，请在当前稿面重新点一次“AI 改写本段”。"
        : null) ??
      human?.message ??
      chatApiPublicError ??
      (localPatchWasPreserved
        ? "本次局部改写中断，稿面未被修改，目标段落已保留。请直接重试。"
        : null) ??
      describeUserError(error, "出错了，请重试。");
    const suggestSwitchModel =
      human?.suggestSwitchModel ?? /在设置里换一个模型/.test(raw);
    const suggestOpenCredits = human?.suggestOpenCredits ?? false;
    const suggestOpenPositioning = human?.suggestOpenPositioning ?? false;
    const isMissingModel = human?.code === "model_not_configured";
    const autoRecover =
      messages.some(message=>message.role==="user") &&
      !recoveryStalled &&
      !terminalScriptSelectionError &&
      !suggestOpenCredits &&
      !suggestOpenPositioning &&
      !suggestSwitchModel;
    return {
      title: recoveryStalled ? "自动恢复暂未取得进展" : autoRecover ? "正在恢复本轮生成" : suggestOpenCredits
        ? "AI 额度需要补充"
        : suggestOpenPositioning
          ? "先完成账号定位"
          : isMissingModel
            ? "完成 AI 设置后继续"
            : suggestSwitchModel
              ? "检查 AI 设置后继续"
              : terminalScriptSelectionError
                ? "这次局部改写已结束"
                : "本轮生成需要处理",
      // 可恢复状态只讲用户下一步，不把版本、渠道、凭据或供应商细节露在主界面。
      message: recoveryStalled
        ? hasDurableTaskReceipt
          ? "后台任务和已完成内容都已保留。连接暂未恢复，你可以稍后回来，或继续恢复当前轮次。"
          : "输入和已完成内容已保留，但后台任务尚未建立。你可以继续恢复当前轮次。"
        : human?.code === "provider_invalid" ? publicMessage : suggestOpenCredits
        ? "刚才输入的内容已经保留。补充额度后，回来即可继续。"
        : suggestOpenPositioning
          ? "刚才输入的内容已经保留。保存一版定位后，回来即可继续。"
          : suggestSwitchModel
            ? "刚才输入的内容已经保留。完成设置后，回来即可继续。"
            : autoRecover
              ? "输入和已完成内容已保留，系统正在沿原任务自动恢复。"
            : terminalScriptSelectionError || localPatchWasPreserved || chatApiPublicError
              ? publicMessage
              : "刚才输入的内容还在，可以直接再试一次。",
      suggestSwitchModel,
      suggestOpenCredits,
      suggestOpenPositioning,
      canRetry: recoveryStalled,
      autoRecover,
    };
  }, [
    stoppedObservation,liveSession,restoredStop,restoredPause,check,verified,currentExecution,
    composerLifecycleError,
    historyTransitionError,
    currentSubmissionAttempt,
    hasCreationWorkspace,
    receiptForRecovery,
    conversationId,
    selectedEngineAvailable,
    assistantEngine.checking,
    assistantEngine.v2,
    assistantEngine.textAvailable,
    assistantEngine.visionAvailable,
    assistantEngine.canSubmitText,
    assistantEngine.canSubmitVision,
    error,
    messages,
    currentTaskId,
    hasDurableTaskReceipt,
    pendingComposerRequest?.functionKey,
    recoveryStalled,
    retryableScriptPatchRequest?.functionKey,
    terminalScriptSelectionError,
    positioning,
  ]);
  const [openingCredits, setOpeningCredits] = React.useState(false);
  const [creditOpenError, setCreditOpenError] = React.useState<string | null>(null);
  const handleOpenCredits = React.useCallback(async () => {
    if (openingCredits) return;
    setOpeningCredits(true);
    setCreditOpenError(null);
    try {
      await openAiCreditCenter();
    } catch (cause) {
      setCreditOpenError(
        describeUserError(cause, "暂时无法打开额度页面，请稍后重试。"),
      );
    } finally {
      setOpeningCredits(false);
    }
  }, [openingCredits]);

  // 受控输入(useChat v7 不再托管 input;自管 + sendMessage({text}))。
  const [prompt, setPrompt] = React.useState<string>(settingsReturnDraft?.text??workspaceReturnDraft?.text??vm.prompt);
  const discardRestoredSettingsDraft=React.useCallback(()=>{
    if(settingsReturnDraft){setSettingsReturnDraft(null);setPrompt("");attachmentPickerRef.current?.clear();}
  },[settingsReturnDraft]);
  React.useEffect(()=>{
    if(settingsReturnDraft&&(settingsReturnDraft.owner!==sessionOwner||settingsReturnDraft.scope!==scope||settingsReturnDraft.href!==settingsReturnHref))discardRestoredSettingsDraft();
  },[settingsReturnDraft,sessionOwner,scope,settingsReturnHref,discardRestoredSettingsDraft]);
  const preserveWorkspaceReturnDraft = React.useCallback(()=>{const current=readCreationScope();if(!current.groupId&&!current.accountId&&!submittedDraft.current&&!submissionAttempt.current?.networkStarted&&!preparedReceipt.current&&!liveSession.conversationId&&!liveSession.control.currentTaskId())workspaceReturnDrafts.set(scope,{text:prompt,attachments:attachmentPickerRef.current?.readDraft?.()??[]});},[scope,prompt,liveSession]);
  const preserveModelSettingsReturnDraft = React.useCallback((event:React.MouseEvent<HTMLAnchorElement>)=>{
    if(event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey||event.defaultPrevented)return;
    if(!positioning||!hasCreationWorkspace||!sessionOwner||streaming||submittedDraft.current||preparationPending.current.has(liveSession)||conversationStorageOwner()!==sessionOwner)return;
    // 离开时冻结本次输入归属：迟到的自动历史读取不能在导航间隙改变快照会话。
    // 已完成前轮的networkStarted不是新编辑草稿的提交状态；这里不恢复或发送旧请求。
    invalidateHistoryReads();
    rememberModelSettingsReturnDraft({owner:sessionOwner,scope,href:settingsReturnHref,session:liveSession,epoch:liveSession.epoch,conversationId:liveSession.conversationId,text:prompt,attachments:attachmentPickerRef.current?.readDraft?.()??[]});
  },[positioning,hasCreationWorkspace,streaming,sessionOwner,scope,settingsReturnHref,liveSession,prompt,invalidateHistoryReads]);
  const isEmpty = prompt.trim().length === 0 && attachmentState.ids.length === 0;

  const finishComposerRequest = React.useCallback((nonce: number) => {
    setConsumedRequestNonce((current) => Math.max(current, nonce));
    if (pendingComposerRequestRef.current?.nonce === nonce) {
      pendingComposerRequestRef.current = null;
    }
    setPendingComposerRequest((current) =>
      current?.nonce === nonce ? null : current,
    );
  }, []);

  // [T-732] stale/缺失锚点不是瞬时模型故障，重发上一轮只会再次命中同一个 409。这里把
  // 一次性命令、连续修订锚点和 in-flight 生命周期一起收口；项目上下文仍由 embed 保留，
  // 所以下一条普通消息可立即恢复，而新的局部改稿必须来自用户重新点击当前稿面段落。
  const recoveredTerminalSelectionErrorRef = React.useRef<unknown>(null);
  React.useEffect(() => {
    if (!terminalScriptSelectionError || !error) {
      recoveredTerminalSelectionErrorRef.current = null;
      return;
    }
    if (recoveredTerminalSelectionErrorRef.current === error) return;
    recoveredTerminalSelectionErrorRef.current = error;
    const failedRequest =
      pendingComposerRequestRef.current ??
      stickyScriptPatchRequestRef.current ??
      (activeRequest?.functionKey === "script.patch" ? activeRequest : null);
    inFlightComposerRequestRef.current = null;
    quickFunctionKeyRef.current = null;
    retryableScriptPatchRequestRef.current = null;
    setRetryableScriptPatchRequest(null);
    stickyScriptPatchRequestRef.current = null;
    setStickyScriptPatchRequest(null);
    setComposerLifecycleError(null);
    if (failedRequest) {
      finishComposerRequest(failedRequest.nonce);
    } else {
      pendingComposerRequestRef.current = null;
      setPendingComposerRequest(null);
    }
    console.warn("[T-732][script.patch] terminal selection cleared", {
      nonce: failedRequest?.nonce ?? null,
    });
  }, [activeRequest, error, finishComposerRequest, terminalScriptSelectionError]);

  const beginComposerRequest = React.useCallback(
    (request: EmbeddedDraftChatRequest) => {
      setComposerLifecycleError(null);
      pendingComposerRequestRef.current = request;
      setPendingComposerRequest(request);
      inFlightComposerRequestRef.current = {
        nonce: request.nonce,
        functionKey: request.functionKey,
        messageCountBefore: messages.length,
        mode: "required",
      };
      console.info("[T-716][script.patch] composer request started", {
        nonce: request.nonce,
        functionKey: request.functionKey,
        selectionKind: request.selection?.kind ?? null,
        sectionIndex: request.selection?.sectionIndex ?? null,
        messageCountBefore: messages.length,
      });
    },
    [messages],
  );

  // 明确按钮回合要求真实候选；自由跟进回合只把段落作为可选锚点。两者必须分别结算，
  // 否则模型正常转向整稿/回答问题也会被误报成“没有局部候选”，并把旧命令继续卡住。
  React.useEffect(() => {
    const inFlight = inFlightComposerRequestRef.current;
    if (!inFlight || error || status !== "ready") return;
    const newMessages = messages.slice(inFlight.messageCountBefore);
    if (!newMessages.some((message) => message.role === "assistant")) return;
    const completedScriptPatch = hasCompletedScriptPatch(newMessages);
    if (inFlight.mode === "available") {
      inFlightComposerRequestRef.current = null;
      setComposerLifecycleError(null);
      if (!completedScriptPatch) {
        // 模型已经按本轮语义选择了整稿、其他工具或纯对话；旧段落到此结束，避免下一轮
        // 仍携带一个用户已经转离的上下文。若模型确实继续局改，则锚点继续保留。
        stickyScriptPatchRequestRef.current = null;
        setStickyScriptPatchRequest(null);
      }
      return;
    }
    // 正常 transport 会在发请求时消费 quickFunctionKey；兼容替换式重试/测试适配器没有
    // 再求值 body 的情况，明确回合一旦结束也必须兜底清掉，不能泄漏到下一次普通发送。
    quickFunctionKeyRef.current = null;
    entryFunctionKeyRef.current?.consume();
    if (inFlight.functionKey === "script.patch" && !completedScriptPatch) {
      // 明确按钮已经结束却没有候选：结束本轮命令并保存一个仅供“重试”按钮读取的快照。
      // 普通发送永远不会从 retryable 取命令，因此用户可以立即转向整稿或其他问题。
      inFlightComposerRequestRef.current = null;
      const failedRequest = pendingComposerRequestRef.current;
      if (failedRequest?.nonce === inFlight.nonce) {
        retryableScriptPatchRequestRef.current = failedRequest;
        setRetryableScriptPatchRequest(failedRequest);
      }
      finishComposerRequest(inFlight.nonce);
      setComposerLifecycleError(
        "本轮回复没有生成可采纳的局部改稿候选，稿面未被修改，目标段落已保留，系统将沿原任务继续补全。",
      );
      console.warn("[T-716][script.patch] assistant finished without candidate", {
        nonce: inFlight.nonce,
        newMessageCount: newMessages.length,
        assistantMessageCount: newMessages.filter((message) => message.role === "assistant")
          .length,
      });
      return;
    }
    inFlightComposerRequestRef.current = null;
    retryableScriptPatchRequestRef.current = null;
    setRetryableScriptPatchRequest(null);
    finishComposerRequest(inFlight.nonce);
  }, [error, finishComposerRequest, messages, status]);

  const retryLastTurn = React.useCallback(async (recoveryIntent:"observe"|"resume"="observe") => {
    if(preparationPending.current.has(liveSession))return;
    invalidateHistoryReads();
    const attempt=submissionAttempt.current;
    if(attempt&&!attempt.networkStarted&&attempt.preparationFailure){
      if(!ownsSubmissionAttempt(attempt))return;
      // This attempt never reached transport.fetch. An explicit retry prepares
      // the original text/request/attachments, not an older receipt or new picker.
      requestAttachmentIdsRef.current=[...attempt.attachmentIds];
      const pending=sendPreparedRef.current(attempt.text,attempt.request);
      const continuedAttempt=submissionAttempt.current;
      try{await pending;}catch{/* Original preflight error stays visible. */}
      finally{if(continuedAttempt&&ownsSubmissionAttempt(continuedAttempt))requestAttachmentIdsRef.current=[];}
      return;
    }
    if(attempt?.taskNotCreated){
      if(!ownsSubmissionAttempt(attempt))return;
      const id=conversationIdRef.current;if(!id)return;
      preparationPending.current.add(liveSession);refreshPreparation();
      try{
        const rows=await client.listMessages({params:{conversationId:id},query:undefined,body:undefined}) as unknown as WireAIMessage[];
        if(!ownsSubmissionAttempt(attempt)||liveSession.chat.status==="streaming"||liveSession.chat.status==="submitted")return;
        setMessages(toUIMessages(rows));setComposerLifecycleError("已核对原对话，未自动重新提交。原输入已保留，请确认当前记录后再操作。");
      }catch(cause){if(ownsSubmissionAttempt(attempt))setComposerLifecycleError(cause instanceof Error?cause.message:"原对话尚未读回，输入已保留。");}
      finally{preparationPending.current.delete(liveSession);if(recoveryMounted.current&&liveSessionRef.current===liveSession)refreshPreparation();}
      return;
    }
    setComposerLifecycleError(null);
    const request =
      pendingComposerRequestRef.current ?? retryableScriptPatchRequestRef.current;
    if (request) {
      // entry function key 在失败的首次请求中已被 one-shot 消费；重试前重新武装，保证
      // regenerate 仍是 script.patch，而不是退化为普通闲聊或整稿生成。
      quickFunctionKeyRef.current = request.functionKey ?? null;
      const lastUserMessageIndex = messages.findLastIndex(
        (message) => message.role === "user",
      );
      inFlightComposerRequestRef.current = {
        nonce: request.nonce,
        functionKey: request.functionKey,
        // regenerate 会替换上一条 assistant，不能以重试前总条数切片，否则永远看不到结果。
        messageCountBefore:
          lastUserMessageIndex >= 0 ? lastUserMessageIndex + 1 : messages.length,
        mode: "required",
      };
    }
    const receipt=preparedReceipt.current;
    if(receipt&&(receipt.chatContext.editorTarget||receipt.chatContext.creationTarget)){
      if(preparationPending.current.has(liveSession))return;
      const id=receipt.conversationId??conversationIdRef.current;
      if(!id){setComposerLifecycleError("原请求结果尚未确认，请保留当前对话并等待原任务回执。");return;}
      preparationPending.current.add(liveSession);
      refreshPreparation();
      const epoch=liveSession.epoch,beforeMessages=liveSession.chat.messages;
      try{
        const rows=await client.listMessages({params:{conversationId:id},query:undefined,body:undefined}) as unknown as Array<WireAIMessage&{attachments?:string[]}>;
        if(!recoveryMounted.current||liveSessionRef.current!==liveSession||liveSession.epoch!==epoch||preparedReceipt.current!==receipt||liveSession.chat.messages!==beforeMessages)return;
        if(liveSession.chat.status==="streaming"||liveSession.chat.status==="submitted")return;
        const mapped=toUIMessages(rows);
        if(!receipt.sourceMessageId){setMessages(mapped);setComposerLifecycleError("已读取原对话回执。原请求未重复提交，请核对任务与候选状态。");return;}
        const source=rows.find(row=>row.id===receipt.sourceMessageId&&row.role==="user");
        // SEMANTIC_BOUNDARY_ALLOW: exact original receipt identity/content/attachment
        // equality only; this never chooses a message by wording or creates a turn.
        if(!source||!mapped.some(row=>row.id===source.id&&row.role==="user")||(receipt.sourceText!==undefined&&source.content!==receipt.sourceText)||(receipt.attachmentIds!==undefined&&JSON.stringify(source.attachments??[])!==JSON.stringify(receipt.attachmentIds))){setComposerLifecycleError("找不到这次原请求的完整回执，请保留当前对话并核对原任务。");return;}
        setMessages(mapped);captureConversationId(id);
        if(receipt.executionEngine==="pi"||receipt.executionEngine==="codex")liveSession.sourceEngines.set(source.id,receipt.executionEngine);
        await regenerate({messageId:source.id,body:{...(recoveryIntent==="resume"?{recoveryIntent}:{}),chatContext:receipt.chatContext,conversationId:id,attachmentIds:receipt.attachmentIds??source.attachments??[],...(receipt.executionEngine?{executionEngine:receipt.executionEngine}:{})}});
      }catch(cause){if(recoveryMounted.current&&liveSessionRef.current===liveSession&&liveSession.epoch===epoch&&preparedReceipt.current===receipt)setComposerLifecycleError(cause instanceof Error?`原请求恢复未完成：${cause.message}`:"原请求恢复未完成，请核对原任务。");}
      finally{preparationPending.current.delete(liveSession);if(recoveryMounted.current&&liveSessionRef.current===liveSession)refreshPreparation();}
      return;
    }
    return recoveryIntent==="resume"?regenerate({body:{recoveryIntent}}):regenerate();
  }, [messages, regenerate,setMessages,liveSession,captureConversationId,ownsSubmissionAttempt,invalidateHistoryReads]);

  const continueRecovery = React.useCallback(() => {
    resetRecoveryBudget();
    const session=liveSession,epoch=session.epoch;
    const pausedModel=/\bCHAT_MODEL_RESPONSE_INTERRUPTED\b/.test(error?.message??"");
    if(pausedModel&&!session.control.originalTask){setComposerLifecycleError("缺少原任务回执，请先核对历史记录或任务中心。");return;}
    return retryLastTurn(pausedModel?"resume":"observe").catch(cause => {
      if(liveSessionRef.current===session&&session.epoch===epoch)setComposerLifecycleError(describeUserError(cause, "恢复本轮生成失败，请核对原任务。"));
    });
  }, [resetRecoveryBudget, retryLastTurn,liveSession,error]);

  // T-1022/T-1023：regenerate 会复用后端已保存的 sourceMessageId。前端只负责把请求可靠交给
  // 持久 Agent，连续三次仍没有新流事件就结束自动请求并给出“继续恢复”；已有 executionTaskId
  // 的后台任务不会被取消，用户离开页面后仍由其自身 retry_wait/检查点推进。
  React.useEffect(() => {
    if (!chatError?.autoRecover || streaming || messages.length === 0 || preparationPending.current.has(liveSession)) return;
    let cancelled = false;
    const epoch=liveSession.epoch;
    const ownsRecovery=()=>!cancelled&&liveSessionRef.current===liveSession&&liveSession.epoch===epoch;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const continueOriginalTurn = () => {
      if (recoveryAttemptsRef.current >= 3) {
        setRecoveryStalled(true);
        return;
      }
      const delay = 1_000 * 2 ** recoveryAttemptsRef.current;
      timer = setTimeout(() => {
        if (!ownsRecovery() || preparationPending.current.has(liveSession)) return;
        recoveryAttemptsRef.current += 1;
        void Promise.resolve(retryLastTurn())
          .catch(() => undefined)
          .finally(() => {
            if (ownsRecovery()) continueOriginalTurn();
          });
      }, delay);
    };
    continueOriginalTurn();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [chatError?.autoRecover, messages.length, retryLastTurn, streaming,liveSession,preparationRevision]);

  // [T-055b SPEC §5.1] 一键岛预填 —— 面板带 fn 打开且对话尚空 → 把「预填话术」写进**输入框**,
  // 用户回车才发,**绝不自动发送**(治「点击后内容重复两遍」:旧预调自动 sendMessage 在带 ?fn
  // 重进/重渲时会重复入历史;预填只写 input value,机制上不可能重复发)。functionKey 置顶工具
  // 的白名单重排(applyFunctionKey)不受影响 —— 用户发出这条时仍优先调专用工具。
  const prefilledRef = React.useRef(false);
  const lastPrefillRef = React.useRef<string>("");
  const lastUrlPrefillIdentityRef = React.useRef<string>("");
  const urlPrefill = searchParams?.get("prefill") || "";
  const urlPrefillIdentity = JSON.stringify([urlPrefill, selKind, selId, articleOutputId, articleVersionId]);
  React.useEffect(() => {
    // 设置往返恢复的是用户草稿，包括明确清空的输入；原URL预填不具有覆盖权限。
    if(settingsReturnDraft&&settingsReturnDraft.owner===sessionOwner&&settingsReturnDraft.scope===scope&&settingsReturnDraft.href===settingsReturnHref&&settingsReturnDraft.session===liveSession&&settingsReturnDraft.epoch===liveSession.epoch){prefilledRef.current=true;lastUrlPrefillIdentityRef.current=urlPrefillIdentity;lastPrefillRef.current=urlPrefill;return;}
    // 深链也可从已有项目会话打开。每次明确的新建议只填空输入框，
    // 保留用户正在写的文字，下一次发送仍走链接指定的工具。
    if (urlPrefill && lastUrlPrefillIdentityRef.current !== urlPrefillIdentity) {
      lastUrlPrefillIdentityRef.current = urlPrefillIdentity;
      lastPrefillRef.current = urlPrefill;
      quickFunctionKeyRef.current = functionKey ?? null;
      setPrompt((prev) => prev.trim() ? prev : urlPrefill);
      return;
    }
    if (prefilledRef.current) return;
    if (messages.length > 0 || streaming) return;
    // [T-060①] 没有自定义预填时，空会话可使用 fn 的默认话术。
    const text = urlPrefill || (functionKey ? (assistantEngine.v2?(FUNCTION_KEY_PREFILL[functionKey]??""):copilotImageEnginePrefill(FUNCTION_KEY_PREFILL[functionKey]??"",functionKey,assistantEngine.engine)) : "");
    if (!text) return;
    prefilledRef.current = true;
    // 不覆盖用户已敲的字(预填只填空输入框)。
    setPrompt((prev) => (prev.trim().length > 0 ? prev : text));
    lastPrefillRef.current = text;
  }, [functionKey, messages.length, streaming, urlPrefill, urlPrefillIdentity,assistantEngine.engine,assistantEngine.v2,settingsReturnDraft,sessionOwner,scope,settingsReturnHref,liveSession]);

  // [T-108] 外部对话请求(方案 A)—— 稿面 AI 按钮点击后 embed.request.nonce 自增,本 effect
  // 据 nonce 变化处理该请求。functionKey/selection 已在上方按 request 优先重算(置顶专用工具 +
  // 注入 content_output → transport body 会带上最新 chatContext)。两种模式:
  //   ① autoSend=true(稿面审核/盲预测):**直接 sendMessage** 那句话术(常驻 rail + 用户显式
  //      点按钮,直接发;模型据 functionKey 优先调 review.script/calibration.diagnose)。
  //   ② autoSend 缺省:只预填输入框(不覆盖用户已敲的字,延续 T-055b),用户回车才发。
  // nonce 由 Provider 内部计数器生成(SSR 安全,非 Date.now/Random),天然去重(重渲不重复发)。
  React.useLayoutEffect(()=>{sendPreparedRef.current=async(text,request)=>{
    if(preparationPending.current.has(liveSession))throw Error("当前稿件仍在准备，请等待原保存结束。");
    discardModelSettingsReturnDraft();
    invalidateHistoryReads();
    preparationPending.current.add(liveSession);refreshPreparation();setComposerLifecycleError(null);setHistoryTransitionError(null);
    submittedDraft.current=false;
    const attempt:NonNullable<typeof submissionAttempt.current>={text,request,session:liveSession,epoch:liveSession.epoch,attachmentIds:[...requestAttachmentIdsRef.current],networkStarted:false,preparationFailure:null,taskNotCreated:false};submissionAttempt.current=attempt;
    const ownedWorkspace=createCreationWorkspace(readCreationScope());ownedWorkspace.activate();
    try{
      const workspace=readCreationScope();if(!workspace.groupId&&!workspace.accountId){attempt.preparationFailure="workspace_required";setPrompt(text);throw Error("请先选择或创建账号组，原输入已保留。");}
      if(!modelAdmissionRef.current(attempt.attachmentIds)||assistantEngine.checking){attempt.preparationFailure="engine_unavailable";throw Error("本轮用途的模型尚不可用，请到设置核对；原输入与附件已保留。");}
      const operation=ownedWorkspace.capture();operation.assertCurrent();
      const editorTarget=request?.creationTarget?undefined:await draftEditor.prepareEditorTurn(request?.preparedEditorTurn,creationScopeKey(workspace),request?.nonce);
      operation.assertCurrent();
      if(!ownsSubmissionAttempt(attempt))return;
      const currentWorkspace=readCreationScope();if(!currentWorkspace.groupId&&!currentWorkspace.accountId){attempt.preparationFailure="workspace_required";setPrompt(text);throw Error("请先选择或创建账号组，原输入已保留。");}
      const targets={...(editorTarget?{editorTarget}:{}),...(request?.creationTarget?{creationTarget:request.creationTarget}:{})};preparedTargets.current=targets;
      if(!targets.editorTarget&&!targets.creationTarget){preparedReceipt.current=null;sessionStorage.removeItem(receiptStorageKey);await sendMessage({text});return;}
      const requestedFn=quickFunctionKeyRef.current??entryFunctionKeyRef.current?.consume()??null;quickFunctionKeyRef.current=null;
      const webReadUrl=requestedFn==="web.read"?quickWebReadUrlRef.current:null;quickWebReadUrlRef.current=null;
      const frozenContext={...chatContextBodyRef.current.chatContext,...targets,...(requestedFn?{functionKey:requestedFn}:{}),...(webReadUrl?{webReadUrl}:{}),...(Object.keys(assetAliasRegistryRef.current.aliases).length?{assetAliases:assetAliasRegistryRef.current.aliases}:{})};
      const frozenReceipt={chatContext:frozenContext,sourceText:text,attachmentIds:[...attempt.attachmentIds],executionEngine:requestedEngineRef.current,...(liveSession.conversationId?{conversationId:liveSession.conversationId}:{})};
      preparedReceipt.current=frozenReceipt;sessionStorage.setItem(receiptStorageKey,JSON.stringify(frozenReceipt));
      await sendMessage({text},{body:{chatContext:frozenContext,attachmentIds:frozenReceipt.attachmentIds,executionEngine:frozenReceipt.executionEngine,...(frozenReceipt.conversationId?{conversationId:frozenReceipt.conversationId}:{})}});
    }catch(cause){
      if(ownsSubmissionAttempt(attempt)){
        if(!attempt.networkStarted)attempt.preparationFailure??="preparation_failed";
        setComposerLifecycleError(cause instanceof Error?cause.message:"稿件尚未准备好，本次未发送。");
      }
      throw cause;
    }finally{
      draftEditor.discardPreparedEditorTurn(request?.preparedEditorTurn);
      ownedWorkspace.dispose();
      preparationPending.current.delete(liveSession);
      if(recoveryMounted.current&&liveSessionRef.current===liveSession)refreshPreparation();
      if(ownsSubmissionAttempt(attempt)){
        if(!attempt.networkStarted)request?.onCreationSubmission?.("not-submitted");
      }
    }
  };});
  const settledCreation=React.useRef(new Set<string>());
  React.useEffect(()=>{const request=embed?.request,target=request?.creationTarget;if(!target||!request?.onCreationSettled||settledCreation.current.has(target.clientRequestId))return;const settled=messages.some(message=>message.role==="assistant"&&message.parts.some(part=>{if(!isToolUIPart(part)||getToolName(part)!=="work.creation.propose"||part.state!=="output-available")return false;const outcome=readChatToolOutcome(part.output);if(outcome.blocksData)return false;const result=workCreationProposalResult.safeParse(outcome.data);return result.success&&result.data.target.clientRequestId===target.clientRequestId;}));if(settled){settledCreation.current.add(target.clientRequestId);request.onCreationSettled();}},[messages,embed?.request]);
  const handledRequestNonceRef = React.useRef(0);
  React.useEffect(() => {
    const req = activeRequest;
    if (!req || req.nonce === 0) return;
    if (req.nonce === handledRequestNonceRef.current) return;
    const text = req.prefill;
    if (!text) {
      handledRequestNonceRef.current = req.nonce; // 空话术:标记消费,别反复触发。
      finishComposerRequest(req.nonce);
      return;
    }
    // 新请求即「用户显式发起」→ 放开首次预填守卫(URL 预填 effect 不再重复填,二者互不打架)。
    prefilledRef.current = true;
    if (req.autoSend) {
      // 流式中不打断本轮(极窄竞态:用户上一条还在流)—— 此时**不**标记消费,待 streaming 结束
      // effect 重跑(依赖 streaming)再发,不丢这条请求。functionKey/selection 已随 request 重算进
      // chatContextBody → transport 本次求值带最新上下文,模型据 functionKey 优先调专用工具。
      if (streaming || assistantEngine.checking) return;
      handledRequestNonceRef.current = req.nonce;
      beginComposerRequest(req);
      quickFunctionKeyRef.current = req.functionKey ?? null;
      setPrompt("");
      const pending = sendPreparedRef.current(text,req);
      // sendMessage Promise 只代表请求已提交，不代表流、工具和候选卡成功。附件等本轮资源
      // 可在 settle 后释放，但稿面锚点由上面的成功 effect 负责消费。
      void pending.catch(() => undefined);
      return;
    }
    handledRequestNonceRef.current = req.nonce;
    // 新按钮是一次新的、明确的用户动作。话术和锚点必须一起替换，不能保留上一条输入却暗中
    // 换成新的 selection；否则用户看到的是 A 指令，服务端收到的却是 B 上下文。
    pendingComposerRequestRef.current = req;
    setPendingComposerRequest(req);
    setPrompt(text);
    lastPrefillRef.current = text;
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
    });
  }, [activeRequest, streaming, assistantEngine.checking, sendMessage, finishComposerRequest, beginComposerRequest]);

  const submit = React.useCallback(() => {
    const value =
      prompt.trim() ||
      (attachmentState.ids.length > 0 ? "请读取并分析我附上的内容。" : "");
    // [T-276] 有待确认的本机读取授权时,提交排队(不发)—— 先处理上方授权卡,避免并发触发新一轮
    // (仿 Claude Code 权限门;与 T-274 悬空调用净化互补:那边止崩,这边治源不让它并发)。
    if (
      value.length === 0 ||
      streaming ||
      hasPendingApproval ||
      attachmentState.uploading || !selectedEngineAvailable || !hasCreationWorkspace
    ) {
      return;
    }
    if(!assistantEngine.v2&&liveSession.executionEngine==="codex"&&attachmentState.ids.length>0){
      setComposerLifecycleError("本地 Codex 当前支持文本请求；附件已保留，请到设置中将编导引擎切换为 CreatorOS 后处理附件。");return;
    }
    setComposerLifecycleError(null);
    requestAttachmentIdsRef.current = [...attachmentState.ids];
    // provider 失败后，旧的明确按钮命令仍可由“重试”复用，但用户此刻主动发送的是一条
    // 新消息。先把失败命令移入 retry-only 槽，不能让普通 submit 再次读取并强制 patch。
    const failedInFlight = error ? inFlightComposerRequestRef.current : null;
    const failedRequiredNonce =
      failedInFlight?.mode === "required" ? failedInFlight.nonce : null;
    const failedPendingRequest = pendingComposerRequestRef.current;
    if (
      failedRequiredNonce !== null &&
      failedPendingRequest?.nonce === failedRequiredNonce
    ) {
      retryableScriptPatchRequestRef.current = failedPendingRequest;
      setRetryableScriptPatchRequest(failedPendingRequest);
      inFlightComposerRequestRef.current = null;
      quickFunctionKeyRef.current = null;
      entryFunctionKeyRef.current?.consume();
      finishComposerRequest(failedPendingRequest.nonce);
    }
    const stickyRequest =
      !selectionDismissed &&
      stickyScriptPatchRequestRef.current?.functionKey === "script.patch" &&
      stickyScriptPatchRequestRef.current.selection?.kind === "script_section"
        ? stickyScriptPatchRequestRef.current
        : null;
    // 首轮显式按钮保留原 nonce；连续修订用负数本地 nonce 跟踪本轮生命周期。负数不会推进
    // provider 的 consumedRequestNonce，因此下一次真实按钮仍能正常覆盖当前上下文。
    const explicitRequest =
      pendingComposerRequestRef.current ??
      (activeRequest?.nonce !== failedRequiredNonce ? activeRequest : null);
    if (explicitRequest) {
      beginComposerRequest(explicitRequest);
      // transport.body 是发送瞬间求值；同步写 ref，避免 React state 尚未提交就退化为普通聊天。
      quickFunctionKeyRef.current = explicitRequest.functionKey ?? null;
    } else if (stickyRequest) {
      // 用户没有点“重试”而是发送了新消息，说明已经离开上一次失败命令；旧重试快照到此失效，
      // 避免将来一次无关的网络错误又被误写成“局部改写中断”。段落本身仍只是本轮可选锚点。
      retryableScriptPatchRequestRef.current = null;
      setRetryableScriptPatchRequest(null);
      // 连续对话只携带可信段落锚点，不再复用按钮的一次性 functionKey。模型可以继续 patch，
      // 也可以按“生成完整稿/回答问题”等本轮意图选择其他工具或纯文本。
      inFlightComposerRequestRef.current = {
        nonce: localComposerNonceRef.current--,
        functionKey: "script.patch",
        messageCountBefore: messages.length,
        mode: "available",
      };
    }
    // useChat 正常返回 Promise；测试 seam 或兼容适配器可能返回 void。统一包成 Promise，
    // 既保证附件 ids 活到 transport 读取本轮 body，又不让旧适配器触发 finally 崩溃。
    const pending = sendPreparedRef.current(value,explicitRequest);
    const submittedAttempt=submissionAttempt.current;
    setPrompt("");
    attachmentPickerRef.current?.clear();
    void pending.catch(()=>{if(submittedAttempt&&ownsSubmissionAttempt(submittedAttempt))setPrompt(value);}).finally(() => {
      if(submittedAttempt&&ownsSubmissionAttempt(submittedAttempt))requestAttachmentIdsRef.current = [];
    });
  }, [
    prompt,
    selectedEngineAvailable,
    hasCreationWorkspace,
    liveSession,
    ownsSubmissionAttempt,
    streaming,
    hasPendingApproval,
    sendMessage,
    attachmentState.ids,
    attachmentState.uploading,
    activeRequest,
    beginComposerRequest,
    error,
    finishComposerRequest,
    messages.length,
    selectionDismissed,
  ]);

  // [T-231⑨] 快捷按钮(composer chips / 推荐指令 / 快速开始)统一走真预调:完整话术预填
  // 输入框 + 语义工具一次性置顶(quickFunctionKeyRef,下一次发送生效)。**预填不自动发**
  // (T-055b 铁律),用户按发送才出手。无 prefill/functionKey 的老条目退化为原「填字条」。
  const applyQuickPrompt = React.useCallback(
    (item: { readonly prefill?: string; readonly functionKey?: string }, fallbackText: string) => {
      const text = (assistantEngine.v2?(item.prefill??fallbackText):copilotImageEnginePrefill(item.prefill ?? fallbackText,item.functionKey,assistantEngine.engine));
      if (!text) return;
      if (item.functionKey && item.functionKey !== "script.patch") {
        // 用户点了另一个明确功能，旧段落锚点和失败重试都不应暗中跟过去。
        stickyScriptPatchRequestRef.current = null;
        setStickyScriptPatchRequest(null);
        retryableScriptPatchRequestRef.current = null;
        setRetryableScriptPatchRequest(null);
        if (pendingComposerRequestRef.current?.functionKey === "script.patch") {
          finishComposerRequest(pendingComposerRequestRef.current.nonce);
        }
      }
      setPrompt(text);
      lastPrefillRef.current = text;
      quickFunctionKeyRef.current = item.functionKey ?? null;
      textareaRef.current?.focus();
    },
    [finishComposerRequest,assistantEngine.engine,assistantEngine.v2],
  );

  // [T-239e] 会话成本角标 —— 历史底数(读回时从落库行 token 列累计;老消息 null 兼容跳过)。
  // 流式增量另由 sumStreamedUsage(messages) 现算(route messageMetadata 注入 metadata.usage),
  // 两者相加 = 本会话累计;切会话/新对话/scope 切换时底数重置。
  const [historyUsage, setHistoryUsage] = React.useState<{
    inputTokens: number;
    outputTokens: number;
  }>({ inputTokens: 0, outputTokens: 0 });

  // 恢复运行中的回合、用户更新暂停任务后共用此入口。只订阅原任务，不能代替继续命令。
  const observeSavedTurn = React.useCallback(async (turn:TurnReceipt) => {
    const source = liveSession.chat.messages.at(-1);
    if (liveSession.conversationId !== turn.conversationId || source?.id !== turn.sourceId ||
        savedChatTaskId(source) !== turn.businessId) return;
    if (liveSession.control.observeHistory({
      executionTaskId:turn.taskId, sourceMessageId:turn.sourceId, conversationId:turn.conversationId,
    })) {
      await liveSession.chat.regenerate({messageId:turn.sourceId});
    }
  }, [liveSession]);

  // 首次读历史与最近任务可先后到达。只共享轻量身份，任务被截出列表时再定点核对。
  const recentChatTurns = React.useRef<Promise<ReturnType<typeof chatTurnReceipts>> | null>(null);
  const reconnectHistory = React.useCallback(async (
    conversation: string, source: UIMessage, read: HistoryRead,
  ) => {
    const businessId = savedChatTaskId(source);
    if (!businessId) return;
    const owns = () => ownsHistoryRead(read) && liveSession.conversationId === conversation &&
      liveSession.chat.messages.at(-1)?.id === source.id;
    // 重开已有消息的面板时，等本轮挂载的任务列表请求建立后再复用。
    if (!recentChatTurns.current) await Promise.resolve();
    const receipts = await recentChatTurns.current;
    if (!owns()) return;
    let turn = receipts?.find(item =>
      item.conversationId === conversation && item.sourceId === source.id);
    if (!turn) {
      const task = await client.getTask({params:{taskId:businessId},query:undefined,body:undefined});
      if (!task || !owns()) return;
      turn = chatTurnReceipts([task as unknown as WireTask])[0];
    }
    if (!turn || turn.businessId !== businessId || turn.conversationId !== conversation ||
        turn.sourceId !== source.id || !owns()) return;
    if (turn.code) {
      const checked = turn;
      setTurnIndex(prev => prev.recent.some(row => row.sourceId === source.id) ? prev : {...prev,checked});
      return;
    }
    if (turn.observe) await observeSavedTurn(turn);
  }, [liveSession, ownsHistoryRead, observeSavedTurn]);
  const checkSavedTurn = React.useCallback((read: HistoryRead) => {
    const source = liveSession.chat.messages.at(-1);
    if (source?.role !== "user" || !liveSession.conversationId || liveSession.control.originalTask || !ownsHistoryRead(read)) return;
    void reconnectHistory(liveSession.conversationId,source,read).catch(() => {
      if (ownsHistoryRead(read)) setTaskCheck({read,state:"unavailable"});
    });
  }, [liveSession, ownsHistoryRead, reconnectHistory]);

  // 切到某个会话:拉它的历史消息 → 映射成 UIMessage → 喂 setMessages(读回);同时把
  // conversationId 设为它 + 按 surface 持久化(后续发言续接这个会话)。读回失败(会话被删/
  // 网络错)→ 静默降级(不清空当前对话、不弹错),只在控制台留日志。既服务「二次进入读回」,
  // 也服务「历史记录点某条切过去」。
  const loadConversation = React.useCallback(
    async (id: string, read: HistoryRead): Promise<boolean> => {
      if (!id || !ownsHistoryRead(read)) return false;
      const messagesBeforeRead = liveSession.chat.messages;
      try {
        // 注意:契约 listMessages 只声明 params(conversationId),未声明分页 query(与 listConversations
        // 不同)—— 故 query 传 undefined,拿该会话全部消息(读回历史)。
        const rows = (await client.listMessages({
          params: { conversationId: id },
          query: undefined,
          body: undefined,
        })) as unknown as ReadonlyArray<WireAIMessage> | null | undefined;
        if (!ownsHistoryRead(read)) return false;
        if (liveSession.chat.messages !== messagesBeforeRead) return true;
        if (liveSession.chat.status === "streaming" || liveSession.chat.status === "submitted") return true;
        const mapped = toUIMessages(rows ?? []);
        const last = rows?.at(-1);
        const source = mapped.at(-1);
        const chatTaskId = last?.modelMetadata?.chatTaskId;
        // 只保留末条用户消息的任务身份，关闭再打开面板也能核对，避免带入模型的其他私有字段。
        if (last?.role === "user" && source?.id === last.id && typeof chatTaskId === "string") {
          source.metadata = {chatTaskId};
        }
        clearError?.();setComposerLifecycleError(null);resetRecoveryBudget();
        setTurnIndex(prev => prev.checked ? {recent:prev.recent} : prev);
        // [T-239e] 会话成本角标的历史底数:落库行 token 列累计(老行/无 usage 行 null 跳过)。
        // 读回的 UIMessage 不带 metadata.usage → 与下方流式增量(sumStreamedUsage)天然不重复计。
        setHistoryUsage(sumUsageTokens(rows ?? []));
        setMessages(mapped);
        // SDK同步替换messages引用；只接纳本次归属提交，后续外部消息推进仍使原读失效。
        read.messages = liveSession.chat.messages;
        if (!ownsHistoryRead(read)) return false;
        liveSession.conversationId = id;
        conversationIdRef.current = id;
        setConversationId(id);
        if (!ownsHistoryRead(read)) return false;
        writeStoredConversationId(read.context.scope, id, read.context.owner);
        checkSavedTurn(read);
        return true;
      } catch (err) {
        if (ownsHistoryRead(read)) console.error("[copilot] load conversation failed:", err);
        return false;
      }
    },
    [setMessages, scope, liveSession,sessionOwner, ownsHistoryRead,clearError,resetRecoveryBudget,checkSavedTurn],
  );

  // 历史记录面板状态(声明提前:下方 scope 恢复 effect 在 scope 切换时要重置它)。
  // [T-096] 历史只列**当前 scope**(listConversations 带 scope);scope 变化清缓存重拉。
  const [historyOpen, setHistoryOpen] = React.useState(false);
  const [historyRows, setHistoryRows] = React.useState<
    ReadonlyArray<WireConversation> | null
  >(null);

  // [T-096] 二次进入恢复(双路,SPEC §1.4):组件挂载 / scope 切换时恢复该入口的最近会话。
  //   路 1(快路):localStorage 指针 `copilot:conv:<scope>` → 读回其消息;
  //   路 2(服务端兜底):指针缺失/读回失败 → listConversations?scope= 第一条(updatedAt 最新)
  //     即「该入口最近会话」—— 清缓存/换浏览器/指针毁档都不再失忆(根因链断点 3/4 根治);
  //   两路皆空 → 诚实空会话(该入口真的从没聊过)。
  // 读回失败自愈不毁档:失效指针只清指针本身,随即走服务端兜底,不再「一错清档、永远新建」。
  React.useEffect(() => {
    const read = beginHistoryRead();
    const dispose = () => { read.blocked = true; };
    if (!ownsHistoryContext(read)) return dispose;
    setHistoryRows(null);
    setHistoryOpen(false);
    if (liveSession.chat.messages.length > 0 || ["submitted", "streaming"].includes(liveSession.chat.status)) {
      conversationIdRef.current = liveSession.conversationId;
      setConversationId(liveSession.conversationId);
      prefilledRef.current = true;
      checkSavedTurn(read);
      return dispose;
    }
    const stored = readStoredConversationId(scope,sessionOwner);
    if (!ownsHistoryRead(read)) return dispose;
    conversationIdRef.current = stored;
    setConversationId(stored);
    if (stored) prefilledRef.current = true;
    void (async () => {
      if (stored) {
        const ok = await loadConversation(stored, read);
        if (!ownsHistoryRead(read)) return;
        if (ok) return;
        writeStoredConversationId(read.context.scope, null, read.context.owner);
      }
      if (!ownsHistoryRead(read)) return;
      try {
        const rows = (await client.listConversations({
          params: undefined,
          query: { page: 1, pageSize: 1, scope: read.context.scope },
          body: undefined,
        })) as unknown as ReadonlyArray<WireConversation> | null | undefined;
        if (!ownsHistoryRead(read)) return;
        const latest = rows?.[0];
        if (latest?.id) {
          const ok = await loadConversation(latest.id, read);
          if (!ownsHistoryRead(read)) return;
          if (ok) {
            prefilledRef.current = true;
            return;
          }
        }
      } catch (err) {
        if (ownsHistoryRead(read)) console.error("[copilot] scope fallback recovery failed:", err);
      }
      if (!ownsHistoryRead(read) || liveSession.chat.messages.length > 0) return;
      conversationIdRef.current = null;
      setConversationId(null);
      setMessages([]);
      read.messages = liveSession.chat.messages;
      if (!ownsHistoryRead(read)) return;
      setHistoryUsage({ inputTokens: 0, outputTokens: 0 });
      prefilledRef.current = false;
    })();
    // 每次挂载/真实owner或scope变化建立整链归属；StrictMode清理后第二setup也正常恢复。
    return dispose;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [historyContext]);

  // 历史记录(SPEC 本切片,做实占位按钮):点「历史记录」→ 拉过往会话列表(标题+时间),
  // 点某条 → 切到该会话 + 读回消息。open 时懒加载一次(scope 切换时缓存已被上方 effect 清掉)。
  // [T-096] 隔离语义:仅列当前 scope 的会话 —— 跨 scope 会话在列表中**不出现**(不是置灰)。
  const toggleHistory = React.useCallback(() => {
    setHistoryOpen((prev) => {
      const next = !prev;
      if (next && historyRows === null) {
        const owner = captureHistoryContext();
        void (async () => {
          try {
            const rows = (await client.listConversations({
              params: undefined,
              query: { page: 1, pageSize: 20, scope: owner.context.scope },
              body: undefined,
            })) as unknown as ReadonlyArray<WireConversation> | null | undefined;
            if (ownsHistoryContext(owner)) setHistoryRows(rows ?? []);
          } catch (err) {
            // 列表拉取失败 → 诚实空列表(不弹错)。
            if (ownsHistoryContext(owner)) {
              console.error("[copilot] list conversations failed:", err);
              setHistoryRows([]);
            }
          }
        })();
      }
      return next;
    });
  }, [historyRows, captureHistoryContext, ownsHistoryContext]);
  const [pendingHistorySelection,setPendingHistorySelection]=React.useState<{id:string|null;session:typeof liveSession;epoch:number}|null>(null);
  React.useEffect(()=>{
    const selection=pendingHistorySelection;
    if(!selection)return;
    if(selection.session!==liveSession||selection.epoch!==liveSession.epoch){setPendingHistorySelection(null);return;}
    // SDK stop() 只发出 abort；等原观察真正退出后才采集新历史读的归属。
    if(status==="submitted"||status==="streaming"||preparationPending.current.has(liveSession))return;
    setPendingHistorySelection(null);
    clearError?.();
    // 新对话同样等待 SDK 队列收尾：旧流已缓冲的最后一块不得留下旧 assistant。
    if(selection.id===null){setMessages([]);return;}
    const read=beginHistoryRead();
    void loadConversation(selection.id,read).then(ok=>{
      if(!ok&&liveSessionRef.current===selection.session&&selection.epoch===selection.session.epoch&&ownsHistoryRead(read))setHistoryTransitionError("历史记录暂未读回，当前内容已保留，请重新选择该会话。");
    });
  },[pendingHistorySelection,status,liveSession,beginHistoryRead,loadConversation,ownsHistoryRead,clearError,preparationRevision,setMessages]);
  const pickHistory = React.useCallback(
    (id: string) => {
      discardModelSettingsReturnDraft();discardRestoredSettingsDraft();
      invalidateHistoryReads();
      const epoch=++liveSession.epoch;
      liveSession.control.release?.();
      void Promise.resolve(stop()).catch(()=>{if(liveSessionRef.current===liveSession&&liveSession.epoch===epoch){setPendingHistorySelection(null);setHistoryTransitionError("当前连接尚未停止，历史记录未切换，请稍后重试。");}});
      clearError?.();resetRecoveryBudget();setComposerLifecycleError(null);setStoppedObservation(null);
      setHistoryTransitionError(null);setPendingHistorySelection({id,session:liveSession,epoch});
      setHistoryOpen(false);
    },
    [invalidateHistoryReads,liveSession,stop,clearError,resetRecoveryBudget,discardRestoredSettingsDraft],
  );
  // 新对话([T-096] 同 scope 内新开一条):清当前会话 id + 清消息 + 清**当前 scope**的指针,
  // 下轮发言由后端 lazy 建新会话(仍落当前 scope)。绝不跨 scope、绝不影响其它 scope 的指针
  // (选题岛「新对话」动的是 surface:topics 桶,global 的指针纹丝不动)。
  // prefilledRef 复位,让「新对话」后一键岛预调仍可触发一次。
  const startNewConversation = React.useCallback(() => {
    discardModelSettingsReturnDraft();discardRestoredSettingsDraft();
    invalidateHistoryReads();
    setHistoryTransitionError(null);setPendingHistorySelection(null);
    setHistoryOpen(false);submittedDraft.current=false;
    draftEditor.discardPreparedEditorTurn(embed?.request?.preparedEditorTurn);
    // 新对话必须同时结束上一条局部命令、可选段落锚点和失败重试；否则新会话第一句
    // 仍可能继承旧稿面的 script.patch，形成“什么都发不了”的跨会话阻断。
    quickFunctionKeyRef.current = null;
    inFlightComposerRequestRef.current = null;
    pendingComposerRequestRef.current = null;
    setPendingComposerRequest(null);
    stickyScriptPatchRequestRef.current = null;
    setStickyScriptPatchRequest(null);
    retryableScriptPatchRequestRef.current = null;
    setRetryableScriptPatchRequest(null);
    setComposerLifecycleError(null);
    submissionAttempt.current=null;
    preparedReceipt.current=null;
    try{sessionStorage.removeItem(receiptStorageKey);}catch{/* New conversation still clears the in-memory original receipt. */}
    requestAttachmentIdsRef.current=[];
    setConsumedRequestNonce((current) =>
      Math.max(current, providerRequest?.nonce ?? 0),
    );
    liveSession.epoch += 1;
    if(["streaming","submitted"].includes(liveSession.chat.status)||preparationPending.current.has(liveSession))setPendingHistorySelection({id:null,session:liveSession,epoch:liveSession.epoch});
    liveSession.control.release?.();stop();clearError?.();resetRecoveryBudget();setStoppedObservation(null);
    liveSession.conversationId = null;
    conversationIdRef.current = null;
    setConversationId(null);
    writeStoredConversationId(scopeRef.current, null,sessionOwner);
    setMessages([]);
    setHistoryUsage({ inputTokens: 0, outputTokens: 0 }); // [T-239e] 新对话底数归零
    prefilledRef.current = false;
  }, [providerRequest?.nonce, setMessages, stop, clearError,resetRecoveryBudget,liveSession, invalidateHistoryReads,discardRestoredSettingsDraft]);

  const startScratchPositioningConversation = React.useCallback(() => {
    startNewConversation();
    setPositioningAutoAdoptFrom(null);
    positioningStarterBaseRef.current = "定位路径：scratch\n本次起点：重新定位。";
    applyQuickPrompt(
      {
        prefill: [positioningStarterBaseRef.current, SCRATCH_POSITIONING_PROMPT].join("\n\n"),
        functionKey: "positioning.generate",
      },
      SCRATCH_POSITIONING_PROMPT,
    );
  }, [applyQuickPrompt, startNewConversation]);

  // GAP-COP-feed: 最近任务 is now backed by the REAL global task feed (ai.tasks.list) —
  // the user's cross-project AI tasks, newest first. `recentTasks` is null while loading,
  // [] when the feed is genuinely empty (honest empty state — no fixture rows).
  const [recentTasks, setRecentTasks] = React.useState<
    ReadonlyArray<WireTask> | null
  >(null);
  // [T-239g] 长任务完成 → 对话内通知卡:轮询 feed 检出「新到终态」的任务。
  //   - notifSnapshotRef:上一轮 taskId→status 快照(纯 diff 的对比基线,不进 render);
  //   - notifSeededRef:首帧只播种不通知(避免每次进面板把历史已完成任务刷成一堆通知);
  //   - taskNotifications:待展示的通知(用户可逐条关掉;同 taskId 后续迁移覆盖同一条)。
  const notifSnapshotRef = React.useRef<Map<string, string>>(new Map());
  const notifSeededRef = React.useRef(false);
  const [taskNotifications, setTaskNotifications] = React.useState<
    ReadonlyArray<TaskNotification>
  >([]);
  const dismissTaskNotification = React.useCallback((taskId: string) => {
    // 关掉仅移出展示;快照已记该 status → 同状态不会二次通知,后续「不同状态迁移」
    // (如 awaiting_confirmation→succeeded)仍会再推(那是新事件,理应再知会)。
    setTaskNotifications((prev) => prev.filter((n) => n.taskId !== taskId));
  }, []);
  // [T-248B①] 拉取逻辑抽成可复用回调:首屏 useEffect 用它,任务「取消」成功后也用它
  // 重拉刷新 feed(与本文件其它「变更后重拉」模式一致,不引入第二套刷新机制)。
  const tasksFetchEpochRef = React.useRef(0);
  const tasksFetchPendingRef = React.useRef(false);
  const refreshRecentTasks = React.useCallback(() => {
    // 慢请求尚未返回时不叠加轮询，否则不断推进epoch会令所有结果过期。
    if (tasksFetchPendingRef.current) return;
    tasksFetchPendingRef.current = true;
    const epoch = ++tasksFetchEpochRef.current;
    void (async () => {
      try {
        // [T-095③] 多拉一页(24)再过滤+截 6:调度采集任务高频刷屏,只拉 6 条会被它占满,
        // 过滤后创作任务反而显示不出来。
        const feed = Promise.resolve(client.listAITasks({
          params: undefined,
          query: { page: 1, pageSize: 24 },
          body: undefined,
        })) as unknown as Promise<ReadonlyArray<WireTask> | null | undefined>;
        const turns = feed.then(rows => chatTurnReceipts(rows ?? []), () => []);
        recentChatTurns.current = turns;
        const [rows, receipts] = await Promise.all([feed, turns]);
        // null→[] 收敛:若 op 成功 resolve 但返回 null/undefined(空 DB 的某些 transport
        // 路径),仍要把状态推进到空数组,否则 spinner 会一直转。empty array 触发诚实空态。
        if (epoch !== tasksFetchEpochRef.current) return; // 过期请求(有更新的在途)——丢弃
        setTurnIndex(prev => ({
          recent:receipts,
          checked:prev.checked && !receipts.some(row => row.sourceId === prev.checked?.sourceId)
            ? prev.checked : undefined,
        }));
        const creative = (rows ?? []).filter(isCreativeTask);
        setRecentTasks(creative.slice(0, 6));
        // [T-239g] 状态迁移检测:在**全量创作任务**(非仅 top 6)上 diff,避免通知被截断漏掉。
        // scheduled.* 已被 isCreativeTask 滤掉(巡航噪音有自动化页承载,不进对话通知)。
        const { notifications, nextSnapshot } = detectTaskNotifications(
          notifSnapshotRef.current,
          creative,
          notifSeededRef.current,
        );
        notifSnapshotRef.current = nextSnapshot;
        notifSeededRef.current = true;
        {
          setTaskNotifications((prev) => {
            // 同 taskId 用最新一条覆盖(awaiting_confirmation→succeeded 就地更新文案),
            // 新任务追加在后。保持插入顺序。
            return mergeTaskNotifications(prev.filter(n=>{const current=creative.find(row=>row.id===n.taskId);return !n.executionTaskId||!current||taskRuntimeStatus(current)===n.status;}), notifications);
          });
        }
      } catch {
        // Feed unavailable (e.g. unauthenticated dispatch) — fall back to an empty,
        // honest feed rather than fixture rows.
        if (epoch === tasksFetchEpochRef.current) {
          setRecentTasks([]);
          setTurnIndex({recent:[]});
        }
      } finally {
        if (epoch === tasksFetchEpochRef.current) tasksFetchPendingRef.current = false;
      }
    })();
  }, []);
  React.useEffect(() => {
    refreshRecentTasks();
    return () => {
      // 卸载后推进 epoch,使在途请求的 setState 失效(等价于原 active 标记)。
      tasksFetchEpochRef.current += 1;
      tasksFetchPendingRef.current = false;
    };
  }, [refreshRecentTasks]);


  // [T-239g] 有在途任务时才轮询 feed(检测其到终态 → 推通知);全部终态即停,省网络、不空转。
  // 一旦某在途任务转终态,通知已推 + 它移出 continuingTasks → 无在途则本 effect 清 interval。
  const hasInflightTasks = (recentTasks ?? []).some((t) =>
    (t.executionTaskId?["queued","running","retry_wait","pause_requested","cancel_requested","paused","waiting_user","unknown_result"].includes(taskRuntimeStatus(t)):CONTINUING_STATUSES.has(t.status)),
  );
  React.useEffect(() => {
    if (!hasInflightTasks) return;
    const timer = setInterval(refreshRecentTasks, TASK_FEED_POLL_MS);
    return () => clearInterval(timer);
  }, [hasInflightTasks, refreshRecentTasks]);

  // [T-239g] 每轮对话结束(streaming→ready)刷新 feed:本轮可能经工具 dispatch 了后台长任务
  // (拆片/渲染/审核),早点纳入轮询,其完成时才能推通知。仅在「刚从流式落回」的沿触发一次。
  const prevStreamingRef = React.useRef(false);
  React.useEffect(() => {
    if (prevStreamingRef.current && !streaming) refreshRecentTasks();
    prevStreamingRef.current = streaming;
  }, [streaming, refreshRecentTasks]);

  // ── @项目引用(T-039b)────────────────────────────────────────────────────
  // 项目列表懒加载:首次输入 `@` 触发一次拉取(复用现有只读 op client.listProjects,不新造 repo
  // 方法)。null=未加载/加载中,[]=空库(诚实引导先建项目),有值=可补全的候选。
  const [projectOptions, setProjectOptions] = React.useState<
    ReadonlyArray<ProjectOption> | null
  >(null);
  const projectsRequestedRef = React.useRef(false);
  const ensureProjectsLoaded = React.useCallback(() => {
    if (projectsRequestedRef.current) return;
    projectsRequestedRef.current = true;
    void (async () => {
      try {
        const rows = (await client.listProjects({
          params: undefined,
          query: { page: 1, pageSize: 100, sort: "updatedAt" },
          body: undefined,
        })) as unknown as ReadonlyArray<WireProject> | null | undefined;
        setProjectOptions(
          (rows ?? []).map((p) => ({ id: p.id, title: p.title })),
        );
      } catch (err) {
        // 拉取失败 → 诚实空列表(下拉显示空态引导),不弹错、不摆假行。
        console.error("[copilot] list projects failed:", err);
        setProjectOptions([]);
      }
    })();
  }, []);

  // @ 提及态:下拉是否开、当前 @query 的 [start,end) 范围、query 串、键盘高亮下标。
  const textareaRef = React.useRef<HTMLTextAreaElement | null>(null);
  const [mentionOpen, setMentionOpen] = React.useState(false);
  const [mentionRange, setMentionRange] = React.useState<{
    start: number;
    end: number;
  } | null>(null);
  const [mentionQuery, setMentionQuery] = React.useState("");
  const [mentionIndex, setMentionIndex] = React.useState(0);

  // 过滤后的候选(空库时给空数组;截断到 MENTION_MAX_OPTIONS)。empty 标识用于诚实空态文案。
  const mentionOptions = React.useMemo<ReadonlyArray<ProjectOption>>(() => {
    if (!projectOptions) return [];
    return filterProjectOptions(projectOptions, mentionQuery).slice(
      0,
      MENTION_MAX_OPTIONS,
    );
  }, [projectOptions, mentionQuery]);
  const mentionLibraryEmpty = projectOptions !== null && projectOptions.length === 0;

  // textarea 值/光标变化 → 重算是否处在 @提及 token 内(纯函数 detectMentionQuery)。
  // 命中 → 开下拉 + 记范围/query + 懒加载项目;未命中 → 关下拉。高亮下标复位到 0。
  const syncMentionState = React.useCallback(
    (value: string, caret: number) => {
      const m = detectMentionQuery(value, caret);
      if (m.active) {
        ensureProjectsLoaded();
        setMentionOpen(true);
        setMentionRange({ start: m.start, end: m.end });
        setMentionQuery(m.query);
        setMentionIndex(0);
      } else {
        setMentionOpen(false);
        setMentionRange(null);
        setMentionQuery("");
      }
    },
    [ensureProjectsLoaded],
  );

  const handlePromptChange = React.useCallback(
    (e: React.ChangeEvent<HTMLTextAreaElement>) => {
      const value = e.target.value;
      discardModelSettingsReturnDraft();
      submittedDraft.current=false;setPrompt(value);
      syncMentionState(value, e.target.selectionStart ?? value.length);
    },
    [syncMentionState],
  );

  // 选中某项目:`@query` 只负责选择，随后从正文移除；完整标题在独立上下文标签里展示，
  // 稳定 projectId 仍落到 chatContext(mentionedProject)。避免长标题在标签和消息中重复。
  const pickMentionProject = React.useCallback(
    (project: ProjectOption) => {
      const range = mentionRange;
      if (!range) return;
      const applied = applyProjectMention(prompt, range, project);
      setPrompt(applied.value);
      setMentionedProject({ id: project.id, title: project.title });
      setMentionOpen(false);
      setMentionRange(null);
      setMentionQuery("");
      // 回焦 + 光标定位到插入点后(下一帧,确保受控 value 已提交)。
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (el) {
          el.focus();
          try {
            el.setSelectionRange(applied.caret, applied.caret);
          } catch {
            /* 某些环境不支持 setSelectionRange —— 不影响已插入的文本/注入 */
          }
        }
      });
    },
    [mentionRange, prompt],
  );

  // 下拉开启时拦截键盘:↑/↓ 移高亮、Enter/Tab 选中当前高亮项、Esc 关闭。未开启则透传(不干扰提交)。
  const handlePromptKeyDown = React.useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (!mentionOpen || mentionOptions.length === 0) {
        // [T-233] 反转 T-055c:纯 Enter = 换行(治打字误发——用户打字时回车把半句话发了出去);
        // 带修饰键(Cmd/Ctrl+Enter 或 Shift+Enter,两种都宽容支持)才发送。
        // isComposing 时是输入法确认候选词,不发送。
        if (
          e.key === "Enter" &&
          (e.metaKey || e.ctrlKey || e.shiftKey) &&
          !e.nativeEvent.isComposing
        ) {
          e.preventDefault();
          submit();
        }
        // 纯 Enter 不拦截 → textarea 默认行为 = 插入换行(textarea 内 Enter 不触发表单提交)。
        return;
      }
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setMentionIndex((i) => (i + 1) % mentionOptions.length);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setMentionIndex(
          (i) => (i - 1 + mentionOptions.length) % mentionOptions.length,
        );
      } else if (e.key === "Enter" || e.key === "Tab") {
        // 下拉开着时 Enter 选中提及项(而非提交表单)——阻止默认提交。
        e.preventDefault();
        const opt = mentionOptions[mentionIndex] ?? mentionOptions[0];
        if (opt) pickMentionProject(opt);
      } else if (e.key === "Escape") {
        e.preventDefault();
        setMentionOpen(false);
      }
    },
    [mentionOpen, mentionOptions, mentionIndex, pickMentionProject, submit],
  );

  // [T-055b] 上下文 chips 派生:生效的项目上下文(URL/embed 选中态优先,@ 引用次之,
  // 与 chatContextBody 的注入优先级一字不差),以及非项目对象 chip(脚本/候选等)。
  // [T-108] 稿面常驻 rail:项目 chip 恒来自 embed.selection(project)—— 与 chatContextBody 的
  // projectId 注入同源,不因本轮 request 把 subject 换成 content_output 而消失(项目上下文常驻);
  // content_output 走下面的 objectChip。activeProjectChip.id 还被下游卡(审核报告/HOOK/素材)当
  // projectId 用,故必须稳定解析到项目 id。
  const embedProjectSelection =
    embed?.selection?.kind === "project" && embed.selection.id
      ? { id: embed.selection.id, title: embed.selection.title || "当前项目" }
      : null;
  const urlProjectSelection =
    !embed && !selectionDismissed && selKind === "project" && selId
      ? { id: selId, title: selTitle || "当前项目" }
      : null;
  const activeProjectChip = embedProjectSelection
    ? {
        id: embedProjectSelection.id,
        title: embedProjectSelection.title,
        // 稿面常驻项目上下文不提供「摘除」(它是本页固定归属);仅 chip 展示。
        dismiss: undefined,
      }
    : urlProjectSelection
      ? {
          id: urlProjectSelection.id,
          title: urlProjectSelection.title,
          dismiss: () => setSelectionDismissed(true),
        }
      : mentionedProject
        ? {
            id: mentionedProject.id,
            title: mentionedProject.title,
            dismiss: () => setMentionedProject(null),
          }
        : null;
  // 非项目 subject chip(content_output/脚本/候选…):embed 模式下 request 带的 content_output
  // 也走这里;URL 深链的非项目选中态同理。project kind 归 activeProjectChip,不重复渲。
  const objectChip =
    !selectionDismissed && selKind && selKind !== "project" && selId
      ? { kind: selKind, label: selTitle || selKind }
      : null;
  const dismissObjectContext = React.useCallback(() => {
    setSelectionDismissed(true);
    if (quickFunctionKeyRef.current === "script.patch") {
      quickFunctionKeyRef.current = null;
    }
    inFlightComposerRequestRef.current = null;
    stickyScriptPatchRequestRef.current = null;
    setStickyScriptPatchRequest(null);
    retryableScriptPatchRequestRef.current = null;
    setRetryableScriptPatchRequest(null);
    if (pendingComposerRequestRef.current?.functionKey === "script.patch") {
      finishComposerRequest(pendingComposerRequestRef.current.nonce);
    }
    setComposerLifecycleError(null);
  }, [finishComposerRequest]);

  // [T-687] 每条助手消息是一批生成结果，批内从图1/视频1重新编号。完整历史每次 render
  // 都按同一顺序重放；注册器只接受最新批次，旧任务晚完成也不能覆盖“刚才那组”。
  const generatedOrdinalsByMessage = new Map<
    string,
    { image: number; video: number }
  >();

  // [T-239e] 会话成本角标:历史底数(落库行 token 列)+ 流式增量(本轮 metadata.usage,
  // route messageMetadata 在 finish part 注入,每轮 onFinish 后 messages 更新即自动刷新)。
  // 读回历史不带 metadata → 两账不重复。全 0(老会话/无 usage 模型)→ 不渲角标(诚实空态)。
  const streamedUsage = React.useMemo(() => sumStreamedUsage(messages), [messages]);
  const usageInput = historyUsage.inputTokens + streamedUsage.inputTokens;
  const usageOutput = historyUsage.outputTokens + streamedUsage.outputTokens;

  return (
    // bug #5:面板布局重排 —— 整体撑满浮层高度(min-h-0 让内部可正确收缩),对话区做主区(flex-1
    // 占满、消息流自身滚动),下面的「控制台/快捷入口/智能推荐」收进一个有界、可滚的次区,不再挤占对话。
    <div
      className={`flex h-full min-h-0 flex-col gap-3 overflow-y-auto ${positioning ? positioningStyles.workspace : ""}`}
      data-slot="ai-copilot-content"
    >
      {/* CopilotHeader ------------------------------------------------- */}
      <div
        data-slot="copilot-header"
        className="relative flex shrink-0 items-center gap-2"
      >
        <span
          aria-hidden="true"
          className="inline-flex size-8 items-center justify-center rounded-lg bg-brand-soft text-brand"
        >
          <Sparkles className="size-4" />
        </span>
        {/* [T-286] min-w-0 flex-1 + truncate:窄栏(制作视频右栏)下动作区(token 角标+按钮)
            不再把标题列挤成近零宽 → 「编导对话」竖排单字。标题超窄时优雅省略号,不竖排。 */}
        <div className="flex min-w-0 flex-1 flex-col">
          <h2
            data-slot="copilot-header-title"
            className="truncate text-sm font-semibold text-foreground"
          >
            {embed?.title ?? (positioning ? "账号定位" : "AI 助手")}
          </h2>
          {embed?.subtitle && <p className="truncate text-[11px] text-muted-foreground">
            {embed.subtitle}
          </p>}
        </div>
        {/* 历史记录 + 新对话(SPEC 本切片:占位按钮做实)。历史记录 → 拉过往会话列表,点某条
            切过去 + 读回;新对话 → 清空当前会话(下次发言后端 lazy 建新会话)。 */}
        <div className="ml-auto flex shrink-0 items-center gap-1.5 whitespace-nowrap">
          {/* [T-239e] 会话成本角标 —— 本会话累计 token(↑输入 ↓输出)。v1 只显计数不算钱
              (价格换算待 model-config 可配单价,tooltip 注明);全 0(老会话/无 usage)不渲。 */}
          {usageInput + usageOutput > 0 && (
            <span
              data-slot="copilot-usage-badge"
              title="本会话累计 token 用量(↑输入 ↓输出)。费用换算后续可在模型配置里配置单价。"
              className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-[10px] tabular-nums text-text-subtle"
            >
              ↑{formatCompactTokens(usageInput)} ↓{formatCompactTokens(usageOutput)}
            </span>
          )}
          <button
            type="button"
            onClick={startNewConversation}
            data-slot="ai-copilot-new"
            className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-surface-muted hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
          >
            <Plus className="size-3.5" aria-hidden="true" />
            新对话
          </button>
          <button
            type="button"
            onClick={toggleHistory}
            data-slot="ai-copilot-history"
            aria-haspopup="menu"
            aria-expanded={historyOpen}
            className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-surface-muted hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
          >
            <Clock3 className="size-3.5" aria-hidden="true" />
            历史记录
          </button>
        </div>
        {/* 历史会话下拉面板 —— 简洁列表(标题 + 时间),点某条加载。空/加载各有诚实态。 */}
        {historyOpen && (
          <div
            data-slot="copilot-history-panel"
            role="menu"
            aria-label="历史会话"
            className="absolute right-0 top-full z-20 mt-1 max-h-64 w-64 overflow-y-auto rounded-lg border border-border bg-surface p-1 shadow-lg"
          >
            {/* [T-096] 范围提示:诚实标注只列当前入口(scope)的会话,不再假装全局列表。 */}
            <p
              data-slot="copilot-history-scope"
              data-scope={scope}
              className="border-b border-border/60 px-2 pb-1 pt-0.5 text-[10px] font-medium text-text-subtle"
            >
              {scopeHistoryLabel(scope)}
            </p>
            {historyRows === null ? (
              <p
                data-slot="copilot-history-loading"
                className="px-2 py-2 text-[11px] text-muted-foreground"
              >
                加载中…
              </p>
            ) : historyRows.length === 0 ? (
              <p
                data-slot="copilot-history-empty"
                className="px-2 py-2 text-[11px] text-muted-foreground"
              >
                暂无历史会话。
              </p>
            ) : (
              historyRows.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  role="menuitem"
                  onClick={() => pickHistory(c.id)}
                  data-slot="copilot-history-item"
                  data-conversation-id={c.id}
                  data-active={c.id === conversationId ? "true" : undefined}
                  className="flex w-full flex-col items-start gap-0.5 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-surface-muted focus:outline-none focus-visible:bg-surface-muted data-[active=true]:bg-brand-soft"
                >
                  <span className="w-full truncate text-[11px] font-medium text-foreground">
                    {c.title || "未命名会话"}
                  </span>
                  <span className="text-[9.5px] text-muted-foreground">
                    {formatConvTime(c.createdAt)}
                  </span>
                </button>
              ))
            )}
          </div>
        )}
      </div>

      {/* [T-055b SPEC §5.1] 上下文 chips —— 常驻显示本会话注入的上下文(项目短标题 + 对象),
          可一键摘除;什么都没带时显式「未关联项目」空态提示(gate-F2:缺失不静默)。 */}
      <div
        data-slot="copilot-context-chips"
        className="flex shrink-0 flex-wrap items-center gap-1.5"
      >
        {activeProjectChip ? (
          <span
            data-slot="context-chip"
            data-kind="project"
            data-project-id={activeProjectChip.id}
            title={`项目 · ${activeProjectChip.title}`}
            aria-label={`当前项目：${activeProjectChip.title}`}
            className="inline-flex min-w-0 max-w-[min(360px,70vw)] items-center gap-1.5 rounded-md border border-brand/25 bg-brand-soft px-2.5 py-1 text-xs text-brand"
          >
            <FolderOpen className="size-3" aria-hidden="true" />
            <span className="shrink-0 font-medium text-brand">项目</span>
            <span aria-hidden="true" className="shrink-0 text-brand/40">·</span>
            <span className="min-w-0 truncate font-medium">{activeProjectChip.title}</span>
            {/* [T-108] 稿面常驻项目上下文(embed.selection)不给摘除按钮 —— 它是本页固定归属;
                URL/@ 引用来的项目仍可一键摘除。 */}
            {activeProjectChip.dismiss ? (
              <button
                type="button"
                aria-label="移除项目上下文"
                data-slot="context-chip-remove"
                onClick={activeProjectChip.dismiss}
                className="ml-0.5 rounded text-brand/70 transition-colors hover:text-brand focus:outline-none"
              >
                ×
              </button>
            ) : null}
          </span>
        ) : (
          <span
            data-slot="context-chip-empty"
            className="inline-flex items-center gap-1 rounded-full border border-dashed border-border px-2.5 py-1 text-xs text-text-subtle"
          >
            {positioning ? "账号组级定位 · 无需关联项目" : "未关联项目 · 输入 @ 引用一个项目"}
          </span>
        )}
        {positioning&&<span data-slot="positioning-without-login" className="text-xs text-muted-foreground">无需先登录抖音，可直接描述经历、优势和目标。</span>}
        {positioning && hasCreationWorkspace && (
          <PositioningLookupStatus key={sessionOwner} onSettings={preserveModelSettingsReturnDraft} streaming={streaming} />
        )}
        {objectChip ? (
          <span
            data-slot="context-chip"
            data-kind={objectChip.kind}
            className="inline-flex items-center gap-1 rounded-full border border-border bg-surface-subtle px-2.5 py-1 text-xs text-muted-foreground"
          >
            <span className="max-w-[200px] truncate">{objectChip.label}</span>
            <button
              type="button"
              aria-label="移除选中内容上下文"
              data-slot="context-chip-remove"
              onClick={dismissObjectContext}
              className="ml-0.5 rounded text-muted-foreground/70 transition-colors hover:text-foreground focus:outline-none"
            >
              ×
            </button>
          </span>
        ) : null}
      </div>

      {/* Conversation region (主区,bug #5)—— 消息流 + 输入框。flex-1 占满浮层主体,消息区
          自身滚动,输入框 pin 在底部。对话才是 Copilot 的核心,放大、可读、可滚。
          [T-095] 板块重合修复的根因是「次区 shrink-0 拒绝收缩」(已改为可收缩 max-h 次区,见
          copilot-secondary),而非主区高度模式。
          [T-101] 主区必须 min-h-0:长对话时 flex 才能把主区收缩到父容器给的高度,让内部消息滚动区
          (min-h-0 + overflow-y-auto)真正滚动。此前误用 min-h-min(下限=min-content=
          消息全内容高)使滚动容器被撑到全高、scrollHeight==clientHeight,长对话滚不动。 */}
      <div
        data-slot="copilot-conversation"
        data-region="prompt"
        data-slot-region="copilot-region"
        className="flex min-h-0 flex-1 flex-col gap-2"
      >
        {/* [T-239g] 长任务完成通知卡 —— 轮询 ai.tasks.list 检出「新到终态」的任务时,在对话区
            顶部推一张轻通知(不滚走、可逐条关掉)。终态才推、进行中不打扰;失败诚实带原因。
            这是前端会话期的瞬态提示,不落库、不进 useChat 消息流(存储零改动)。 */}
        {taskNotifications.length > 0 ? (
          <ul
            data-slot="task-notifications"
            aria-live="polite"
            className="flex shrink-0 flex-col gap-1.5"
          >
            {taskNotifications.map((n) => {
              const meta = NOTIFY_STATUS_META[n.status];
              // 失败诚实带原因(先过共享人话映射,兜底原串,截断防超长)。
              const rawReason = (n.errorMessage ?? "").trim();
              const reason =
                n.status === "failed" && rawReason
                  ? (humanizeAiErrorMessage(rawReason)?.message ?? rawReason).slice(0, 140)
                  : "";
              const detail = n.status === "failed" ? reason : meta.hint;
              return (
                <li
                  key={n.taskId}
                  data-slot="task-notification"
                  data-task-id={n.taskId}
                  data-status={n.status}
                  className="flex items-start gap-2 rounded-lg border border-border bg-surface px-3 py-2"
                >
                  <span
                    aria-hidden="true"
                    className={`mt-1 size-2 shrink-0 rounded-full ${meta.dot}`}
                  />
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="text-[12px] font-medium leading-snug text-foreground">
                      「{taskTypeLabel(n.taskType)}」
                      {(n.count ?? 1) > 1 ? `（${n.count} 个任务）` : ""}
                      <span className={meta.text}>{meta.verb}</span>
                    </span>
                    {n.executionTaskId?<TaskRuntimeActions task={{status:n.status,executionTaskId:n.executionTaskId,runtimeStatus:n.runtimeStatus}} onUpdated={refreshRecentTasks}/>:null}
                    {detail ? (
                      <span
                        data-slot="task-notification-detail"
                        className="text-[11px] leading-snug text-muted-foreground"
                      >
                        {detail}
                      </span>
                    ) : null}
                  </div>
                  <button
                    type="button"
                    aria-label="关闭通知"
                    data-slot="task-notification-dismiss"
                    onClick={() => dismissTaskNotification(n.taskId)}
                    className="shrink-0 rounded text-muted-foreground/70 transition-colors hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                  >
                    ×
                  </button>
                </li>
              );
            })}
          </ul>
        ) : null}
        {/* 消息流独立滚动；允许收缩，长候选与展开评论不会挤出面板。 */}
        <div
          ref={messagesScrollRef}
          onScroll={handleMessagesScroll}
          data-slot="copilot-message-scroll"
          className={`min-w-0 flex-1 overflow-x-hidden overflow-y-auto rounded-2xl border border-border bg-surface-subtle/40 p-3 ${embed?.surface === "project" ? "min-h-[clamp(12rem,28dvh,18rem)] [container-type:size]" : "min-h-0"}`}
        >
          <WorkbenchArtifactHistory conversationId={conversationId} accountId={sessionAccountId??""} excludeRefs={visibleArtifactRefs}/>
          {messages.length > 0 || chatError ? (
            <ol
              data-slot="copilot-messages"
              aria-label="助手活动记录"
              className="flex min-w-0 flex-col gap-1.5"
            >
              <MessageGroups key={messages[0]?.id} richFrom={richFrom} follow={followAfterFormatting} rows={(pendingHistorySelection?.id===null?[]:messages).map((message, messageIndex) => {
                const issues = positioning && message.role === "assistant" ? positioningLookupFailures(message.parts) : undefined;
                return <CopilotMessageRow
                  key={message.id}
                  message={message}
                  history={messageIndex < richFrom && message.parts.every(part=>part.type==="text" || part.type==="step-start")}
                >
                  {message.parts.some(isToolUIPart) ? message.parts.map((part, idx) => {
                    if (!isToolUIPart(part)) return null;
                    if (issues?.has(idx)) return issues.keys().next().value === idx
                      ? <PositioningLookupDetails key={message.id + "-lookups"} issues={issues} /> : null;
                    const name = getToolName(part);
                    const traceLabel = CHAT_TOOL_LABELS[name]?.name ?? name;
                    // [T-263] local.read 原生授权挂起(approval-requested)→ 渲**阻塞式确认卡**:
                    // 用户「允许」写 grant + addToolApprovalResponse(approved) → 同回合 resume 续跑
                    // execute 读到内容;「拒绝」→ addToolApprovalResponse(denied)。放在通用 spinner 前
                    // (否则挂起态会被误渲成「正在调用…」)。
                    if (
                      name === "local.read" &&
                      part.state === "approval-requested"
                    ) {
                      const inp = (part.input ?? {}) as { path?: string };
                      const approvalId = part.approval?.id ?? "";
                      return (
                        <ChatLocalReadCard
                          key={`${message.id}-approval-${idx}`}
                          approvalRequest={{
                            approvalId,
                            path: typeof inp.path === "string" ? inp.path : "",
                          }}
                          needApproval={null}
                          file={null}
                          listing={null}
                          error={null}
                          onApprove={(id) =>
                            void addToolApprovalResponse({ id, approved: true })
                          }
                          onApproveDir={(id) => approveDirBatch(id)}
                          onDeny={(id) =>
                            void addToolApprovalResponse({ id, approved: false })
                          }
                        />
                      );
                    }
                    // [T-263] local.read 用户已拒绝(output-denied)→ 渲「已拒绝」终态(execute 未跑,
                    // 无 output)。同样在通用 spinner 前拦掉,别渲成「正在调用…」死转。
                    if (name === "local.read" && part.state === "output-denied") {
                      return (
                        <ChatLocalReadCard
                          key={`${message.id}-denied-${idx}`}
                          approvalRequest={null}
                          needApproval={null}
                          file={null}
                          listing={null}
                          error={null}
                          deniedTerminal
                        />
                      );
                    }
                    if (
                      part.state === "output-error" ||
                      part.state === "output-denied" ||
                      (part.state === "approval-responded" && part.approval.approved === false)
                    ) {
                      return (
                        <div
                          key={`${message.id}-terminal-${idx}`}
                          data-slot="copilot-tool-terminal"
                          className="mt-1 rounded-md border border-border/60 bg-surface-subtle/40 px-2.5 py-1.5 text-xs text-muted-foreground"
                        >
                          {part.state === "output-error"
                            ? `未完成 ${traceLabel}：${part.errorText || "工具未返回结果。"}`
                            : `已拒绝 ${traceLabel}`}
                        </div>
                      );
                    }
                    // [T-060②] 调用中 → 进行态 trace 行(WorkBuddy 式过程可见)。
                    if (part.state !== "output-available") {
                      return (
                        <div
                          key={`${message.id}-trace-${idx}`}
                          data-slot="copilot-tool-running"
                          className="mt-1 flex items-center gap-1.5 rounded-md border border-border/60 bg-surface-subtle/40 px-2.5 py-1.5 text-xs text-muted-foreground"
                        >
                          <span className="size-3 shrink-0 animate-spin rounded-full border-2 border-brand border-t-transparent" />
                          正在调用 {traceLabel}…
                        </div>
                      );
                    }
                    const outcome=readChatToolOutcome(part.output);
                    const out = outcome.data as { kind?: string } | undefined;
                    if (!out) return null;
                    const key = `${message.id}-tool-${idx}`;
                    // [T-060②] 已完成 trace 行:可折叠展开看入参/结果摘要;后面若有产物卡
                    // 则卡随其后。纯读工具(context.*)也留痕 —— 用户能看见 AI 读了什么。
                    const traceRow = (
                      <React.Fragment key={`${key}-trace`}><ChatToolTrace label={traceLabel} input={part.input} output={part.output} projectReading={embed?.surface === "project"}/><ChatToolOutcomeNotice outcome={outcome}/></React.Fragment>
                    );
                    if(outcome.blocksData)return <React.Fragment key={key}>{traceRow}</React.Fragment>;
                    if((name==="system.action.propose"&&out.kind==="system.action.proposal")||(name==="canvas.create.propose"&&out.kind==="canvas.create.proposal")||(name==="canvas.generate.propose"&&out.kind==="canvas.generate.proposal")){
                      const source=(out as {source?:{taskId?:string}}).source;
                      return <React.Fragment key={key}>{traceRow}<ChatSystemActionCard result={out} scope={source?.taskId?readAssistantSourceScope(source.taskId):null} autoEnter={isLiveAssistantTask(source?.taskId)} onReviewCandidate={request=>{
                        setPrompt(current=>appendCandidateReviewPrompt(current,request));
                        quickFunctionKeyRef.current=null;
                        textareaRef.current?.focus();
                      }}/></React.Fragment>;
                    }
                    if((name==="work.editor.read"||name==="work.editor.propose")&&(out.kind==="work.editor.context"||out.kind==="work.editor.candidate"))return <React.Fragment key={key}>{traceRow}<ChatWorkEditorCard result={out} toolCallId={part.toolCallId} location={workSourceLocation(message,part.toolCallId)}/></React.Fragment>;
                    if((name==="work.creation.read"||name==="work.creation.propose")&&(out.kind==="work.creation.read"||out.kind==="work.creation.propose"))return <React.Fragment key={key}>{traceRow}<ChatWorkCreationCard result={out} toolCallId={part.toolCallId} location={workSourceLocation(message,part.toolCallId)}/></React.Fragment>;
                    if(name==="plan.update"){
                      const result=workbenchResultOf(out);
                      const plan=workbenchPlanSchema.safeParse(workbenchPayload(result));
                      return <React.Fragment key={key}>{traceRow}{plan.success?<WorkbenchPlanCard plan={plan.data}/>:null}</React.Fragment>;
                    }
                    if(name==="artifact.register"||name==="artifact.copy"){
                      const result=workbenchResultOf(out);
                      const artifact=workbenchArtifactSchema.safeParse(workbenchPayload(result));
                      const reference=artifact.success?`${artifact.data.artifactId}@${artifact.data.version}`:null;
                      return <React.Fragment key={key}>{traceRow}{artifact.success&&result?.status==="succeeded"&&
                       reference&&result.artifactRefs.includes(reference)&&sessionAccountId?
                       <WorkbenchArtifactCard artifact={artifact.data} accountId={sessionAccountId}/>:null}</React.Fragment>;
                    }
                    if(name==="research.autonomous" && out.kind==="research.autonomous"){
                      const research=out as {taskId?:string|null;error?:string|null};
                      return <React.Fragment key={key}>{traceRow}{research.taskId?<ExecutionTaskCard taskId={research.taskId}/>:<div className="text-sm text-error">{research.error||"自主调研任务未提交，请重试。"}</div>}</React.Fragment>;
                    }
                    // 选题候选(topic.generate)→ 逐条采纳进候选池。
                    if (
                      name === "topic.generate" &&
                      out.kind === "topic.candidates"
                    ) {
                      const o = out as { items?: ChatTopicCandidate[] };
                      return (
                        <React.Fragment key={key}>
                          {traceRow}
                          {/* [T-267①] 透传当前 selection —— scoped 到某候选时采纳默认「更新当前选题」。 */}
                          <ChatCandidateCard
                            candidates={o.items ?? []}
                            selKind={selKind ?? null}
                            selId={selId ?? null}
                          />
                        </React.Fragment>
                      );
                    }
                    // [T-117] 补全选题卡(topic.enrich)→ 富卡渲染 + 采纳(patch 到被补全的
                    // 那条候选)。此前缺此分支 → topic.card 结果被静默丢弃(用户看不到卡)。
                    if (name === "topic.enrich" && out.kind === "topic.card") {
                      const o = out as {
                        card?: ChatEnrichCardData | null;
                        candidateId?: string | null;
                      };
                      return (
                        <React.Fragment key={key}>
                          {traceRow}
                          <ChatEnrichCard
                            card={o.card ?? null}
                            // [T-266] 优先用工具结果里持久化的锚(补全当时锚定的候选 id)——刷新
                            // 会话后仍准;回退当前 selection;都无 → null → 采纳走 createCandidate 新建。
                            candidateId={
                              o.candidateId ??
                              (selKind === "candidate" ? (selId ?? null) : null)
                            }
                          />
                        </React.Fragment>
                      );
                    }
                    // [T-055c] HOOK 候选组(script.hooks)→ 逐条「写入稿面」(artifacts 版本门)。
                    if (name === "script.hooks" && out.kind === "script.hooks") {
                      const o = out as { items?: ChatHookItem[] };
                      return (
                        <ChatHookCard
                          key={key}
                          items={o.items ?? []}
                          projectId={activeProjectChip?.id ?? null}
                        />
                      );
                    }
                    if (name === "script.patch" && out.kind === "script.patch") {
                      return (
                        <React.Fragment key={key}>
                          {traceRow}
                          <ChatScriptPatchCard
                            candidate={out as unknown as ChatScriptPatchCandidate}
                          />
                        </React.Fragment>
                      );
                    }
                    // [T-268] 整稿分镜脚本(script.draft)→ 据 taskId 轮询 → awaiting_confirmation 渲
                    // 整稿候选 → 「采纳写入稿面」(confirmTask → output_script append → 稿面编辑器局部刷新)。
                    // dispatch 失败/无项目上下文 → 卡渲诚实错误态(去项目稿面写脚本)。
                    if (name === "script.draft" && out.kind === "script.draft") {
                      const o = out as {
                        draftMode?: "generate" | "verbatim";
                        taskId?: string | null;
                        projectId?: string | null;
                        error?: string | null;
                      };
                      return (
                        <React.Fragment key={key}>
                          {traceRow}
                          <ChatScriptDraftCard
                            draftMode={o.draftMode}
                            taskId={o.taskId ?? null}
                            projectId={o.projectId ?? activeProjectChip?.id ?? null}
                            error={o.error ?? null}
                          />
                        </React.Fragment>
                      );
                    }
                    if (name === "video.edit.render" && out.kind === "video.edit") {
                      return (
                        <React.Fragment key={key}>
                          {traceRow}
                          <ChatVideoEditCard candidate={out as unknown as ChatVideoEditCandidate} />
                        </React.Fragment>
                      );
                    }
                    // [T-350a/b] 发布物料(publish.package)→ 据 taskId 轮询 → awaiting_confirmation 渲
                    // 抖音物料候选(标题/简介/标签/封面文案/审核结论)→「采纳」(confirmTask →
                    // createPublicationFromDraft 物化 Publication → 稿面发布包回填)。
                    // dispatch 失败/无项目上下文/空稿门 → 卡渲诚实错误态。
                    if (
                      name === "publish.package" &&
                      out.kind === "publish.package"
                    ) {
                      const o = out as {
                        taskId?: string | null;
                        projectId?: string | null;
                        error?: string | null;
                      };
                      return (
                        <React.Fragment key={key}>
                          {traceRow}
                          <ChatPublishPackageCard
                            taskId={o.taskId ?? null}
                            projectId={o.projectId ?? activeProjectChip?.id ?? null}
                            error={o.error ?? null}
                          />
                        </React.Fragment>
                      );
                    }
                    // 原project.transcribe回执接准确任务读取；缺taskId时保未确认，不假报受理。
                    if (
                      name === "project.transcribe" &&
                      out.kind === "project.transcribe"
                    ) {
                      const o = out as {
                        taskId?: string | null;
                        error?: string | null;
                      };
                      return (
                        <React.Fragment key={key}>
                          {traceRow}
                          <p
                            data-slot="copilot-transcribe-status"
                            data-ok={o.error ? "false" : o.taskId ? "true" : "unknown"}
                            className={
                              o.error
                                ? "mt-1 text-base text-destructive"
                                : o.taskId ? "mt-1 text-base text-success" : "mt-1 text-base text-muted-foreground"
                            }
                          >
                            {o.error
                              ? `✗ ${o.error}`
                              : o.taskId ? "已受理原转写请求；查看原任务步骤与状态，已有稿件仍可使用。" : "转写请求结果未确认，未取得准确任务编号；请保留原请求，不要重复发起。"}
                          </p>
                          {!o.error && o.taskId ? <TranscribeTaskReceipt taskId={o.taskId} /> : null}
                        </React.Fragment>
                      );
                    }
                    // [T-057④/T-084a] 搜素材(material.gather)→ 逐条「存入弹药」(knowledge+
                    // materialLink);grounding=unavailable 时明确浏览器失败且没有记忆兜底。
                    if (
                      name === "material.gather" &&
                      out.kind === "material.gather"
                    ) {
                      const o = out as {
                        items?: ChatGatherItem[];
                        grounding?: "web" | "unavailable";
                      };
                      return (
                        <ChatGatherCard
                          key={key}
                          items={o.items ?? []}
                          projectId={activeProjectChip?.id ?? null}
                          grounding={o.grounding ?? "unavailable"}
                          reading={streaming}
                          onRead={(url) => {
                            if (streaming) return;
                            quickFunctionKeyRef.current = "web.read";
                            quickWebReadUrlRef.current = url;
                            void sendPreparedRef.current(`请阅读全文：${url}`).catch(()=>{});
                          }}
                        />
                      );
                    }
                    // 原生图片复用待采用素材卡，用户确认后才进入素材库。
                    if (name === "native.image" && out.kind === "native.image") {
                      const image = out as {asset?:ChatScreenshotAsset|null};
                      return <ChatScreenshotCard key={key} kind="generated" asset={image.asset??null} error={null} projectId={activeProjectChip?.id??null}/>;
                    }
                    // [T-084b] 网页截图(material.screenshot)→ 缩略图 + 来源 URL +「加入弹药」
                    // (createMaterialLink 挂当前项目);失败(打不开/HTTP/登录墙)→ 卡渲错误态。
                    if (
                      name === "material.screenshot" &&
                      out.kind === "material.screenshot"
                    ) {
                      const o = out as {
                        asset?: ChatScreenshotAsset | null;
                        error?: string | null;
                      };
                      return (
                        <ChatScreenshotCard
                          key={key}
                          asset={o.asset ?? null}
                          error={o.error ?? null}
                          projectId={activeProjectChip?.id ?? null}
                        />
                      );
                    }
                    // [T-217c] 网页正文读取(web.read)→ 逐字稿素材确认门卡 / 需登录引导 / 失败态。
                    if (name === "web.read" && out.kind === "web.read") {
                      const o = out as {
                        asset?: ChatWebReadAsset | null;
                        needLogin?: { domain: string } | null;
                        error?: string | null;
                        httpStatus?: number | null;
                        loginSuggested?: boolean;
                        window?: { offset: number; length: number; total: number } | null;
                        hasMore?: boolean;
                      };
                      return (
                        <ChatWebReadCard
                          key={key}
                          asset={o.asset ?? null}
                          needLogin={o.needLogin ?? null}
                          error={o.error ?? null}
                          httpStatus={o.httpStatus ?? null}
                          loginSuggested={o.loginSuggested ?? false}
                          projectId={activeProjectChip?.id ?? null}
                          window={o.window ?? null}
                          hasMore={o.hasMore ?? false}
                        />
                      );
                    }
                    // [T-253] 本机文件读取(local.read)结果态:文本窗口卡 / 目录清单 / 拒读态。
                    // 未授权在正常路径已由上面的 approval-requested 分支(T-263 原生 HITL 挂起)接管;
                    // 这里 needApproval 仅在**授权门未装配**(端口缺席)时作为旧四态兜底出现。
                    if (name === "local.read" && out.kind === "local.read") {
                      const o = out as {
                        needApproval?: LocalReadApproval | null;
                        foundByName?: LocalReadFoundByName | null;
                        candidates?: LocalReadCandidates | null;
                        file?: LocalReadFile | null;
                        listing?: LocalReadListing | null;
                        error?: string | null;
                      };
                      return (
                        <React.Fragment key={key}>
                          {traceRow}
                          <ChatLocalReadCard
                            approvalRequest={null}
                            needApproval={o.needApproval ?? null}
                            // [T-262] 按名搜索兜底:唯一命中 → foundByName 注记(卡解释);多命中 → candidates 选择态。
                            foundByName={o.foundByName ?? null}
                            candidates={o.candidates ?? null}
                            file={o.file ?? null}
                            listing={o.listing ?? null}
                            error={o.error ?? null}
                            // [T-263 快修吞点] 去掉 `if(streaming)return` 吞点:兜底态用户点「允许」后
                            // 的自动重读不再被流式期直接丢弃(原「点了还得手动再发」的确切根因)。极窄
                            // 竞态下 sendMessage 由 useChat 自行排队/处理,不在这里静默 drop。
                            onDecision={(text) => {
                              void sendPreparedRef.current(text).catch(()=>{});
                            }}
                          />
                        </React.Fragment>
                      );
                    }
                    // [T-084c] AI 生成素材(material.generate)→ 据 taskId 轮询 → 完成渲缩略图 +
                    // 「采纳进素材库」(confirmTask);未配模型 → 卡内「去设置」。
                    if (
                      name === "material.generate" &&
                      out.kind === "material.generate"
                    ) {
                      const o = out as {
                        taskId?: string | null;
                        kindOf?: "image" | "video";
                        error?: string | null;
                      };
                      const ordinals = generatedOrdinalsByMessage.get(message.id) ?? {
                        image: 0,
                        video: 0,
                      };
                      const aliasLabel = o.kindOf === "video"
                        ? `视频${++ordinals.video}`
                        : `图${++ordinals.image}`;
                      generatedOrdinalsByMessage.set(message.id, ordinals);
                      return (
                        <ChatGenerateCard
                          key={key}
                          taskId={o.taskId ?? null}
                          kindOf={o.kindOf ?? "image"}
                          error={o.error ?? null}
                          aliasLabel={aliasLabel}
                          aliasBatchKey={message.id}
                          aliasBatchRank={messageIndex}
                          projectId={activeProjectChip?.id ?? null}
                          materialRole="broll"
                        />
                      );
                    }
                    // 抖音分享专路：只渲 execution 持久父/子任务真值，模型文本不能代替状态。
                    if (
                      name === "intelligence.douyin.share" &&
                      out.kind === "intelligence.douyin.share"
                    ) {
                      const o = out as {
                        taskId?: string | null;
                        ownerId?: string | null;
                        action?: "archive" | "archive_and_transcribe";
                        error?: string | null;
                      };
                      return (
                        <React.Fragment key={key}>
                          {traceRow}
                          <ChatDouyinShareCard
                            taskId={o.taskId ?? null}
                            ownerId={o.ownerId ?? null}
                            action={o.action ?? "archive"}
                            error={o.error ?? null}
                          />
                        </React.Fragment>
                      );
                    }
                    // [T-062a] 手录经验(learning.capture)→ 候选卡「存为经验」(createLearning
                    // → candidate 进裁决队列;铁律②人点才物化)。
                    if (
                      name === "learning.capture" &&
                      out.kind === "learning.capture"
                    ) {
                      const o = out as {
                        suggestion?: ChatLearningSuggestion | null;
                      };
                      return (
                        <ChatLearningCard
                          key={key}
                          suggestion={o.suggestion ?? null}
                        />
                      );
                    }
                    // [T-077b] 对话填策划(brief.fill)→ 字段对照卡「写入选题卡」(patchProject
                    // 落 brief_detail;铁律②人点才物化)。projectId 取当前项目 chip(项目对话/@项目)。
                    if (name === "brief.fill" && out.kind === "brief.fill") {
                      const o = out as {
                        suggestion?: BriefFillSuggestion | null;
                        current?: BriefCurrentDetail | null;
                      };
                      return (
                        <ChatBriefCard
                          key={key}
                          suggestion={o.suggestion ?? null}
                          current={o.current ?? null}
                          projectId={activeProjectChip?.id ?? null}
                        />
                      );
                    }
                    // [T-098] context.* 只读工具 → CONTEXT_CARD_REGISTRY 分发数据卡
                    // (SPEC context-layer-redesign §2:真数据 UI 直渲,模型只归纳不转录;
                    // 未注册 kind 走通用表格兜底,不再裸 JSON trace)。素材卡(T-055c)
                    // 也归入注册表,行为不变。
                    if (
                      name.startsWith("context.") ||
                      (typeof out.kind === "string" &&
                        out.kind.startsWith("context."))
                    ) {
                      const kind =
                        typeof out.kind === "string" && out.kind
                          ? out.kind
                          : name;
                      return (
                        <React.Fragment key={key}>
                          {traceRow}
                          {renderContextCard(
                            kind,
                            out as Record<string, unknown>,
                            { projectId: activeProjectChip?.id ?? null },
                          )}
                        </React.Fragment>
                      );
                    }
                    // [T-094] 知识蒸馏(knowledge.distill)→ 批量确认门卡(勾选/改 type/改
                    // title,「采纳选中 N 条」逐条 knowledge.create;铁律②人点才物化)。
                    // 失败(如 MiniMax 内容安全拦截)已在服务端转人话 → 错误卡 + 可选「去设置」。
                    if (
                      name === "knowledge.distill" &&
                      out.kind === "knowledge.distill"
                    ) {
                      const o = out as unknown as Partial<ChatDistillResult>;
                      return (
                        <ChatDistillCard
                          key={key}
                          source={workSourceLocation(message,part.toolCallId)}
                          result={{
                            atoms: o.atoms ?? [],
                            suggestedTags: o.suggestedTags ?? [],
                            originalText: o.originalText ?? "",
                            error: o.error ?? null,
                            suggestSwitchModel: o.suggestSwitchModel ?? false,
                          }}
                        />
                      );
                    }
                    // 编导诊断(calibration.diagnose)→ 维度评分表。稿面盲预测场景
                    // (embed.blindPredict 注入)长出「锁定为盲预测」确认门(T-103a);
                    // 其他 surface 仍只读展示。
                    if (
                      name === "calibration.diagnose" &&
                      out.kind === "calibration.diagnosis"
                    ) {
                      const o = out as { diagnosis?: ChatDiagnosis | null };
                      return (
                        <ChatDiagnosisCard
                          key={key}
                          diagnosis={o.diagnosis ?? null}
                          blindPredict={embed?.blindPredict ? {...embed.blindPredict,source:workSourceLocation(message,part.toolCallId)} : null}
                        />
                      );
                    }
                    // 复盘经验(review.analyze)→ 逐条沉淀。
                    if (
                      name === "review.analyze" &&
                      out.kind === "review.learnings"
                    ) {
                      const o = out as {
                        items?: ChatLearningItem[];
                        projectId?: string | null; observations?: string[]; hypotheses?: string[]; nextExperiment?: string; insufficientReason?: string;
                        error?: string | null;
                      };
                      return (
                        <ChatLearningsCard
                          key={key}
                          items={o.items ?? []}
                          autoAdoptKey={part.toolCallId}
                          projectId={o.projectId} observations={o.observations} hypotheses={o.hypotheses} nextExperiment={o.nextExperiment} insufficientReason={o.insufficientReason}
                          error={o.error ?? null}
                        />
                      );
                    }
                    // [T-103b] 文案审核(review.script)→ 轮询审核任务 → 审核报告卡
                    // (verdict + L1/L2 命中);改写建议逐条走 createArtifactVersion append-only
                    // 应用门(复用稿面审核门链)。dispatch 失败/无项目上下文 → 卡渲诚实错误态。
                    if (name === "review.script" && out.kind === "review.report") {
                      const o = out as {
                        taskId?: string | null;
                        projectId?: string | null;
                        error?: string | null;
                      };
                      return (
                        <React.Fragment key={key}>
                          {traceRow}
                          <ChatReviewReportCard
                            taskId={o.taskId ?? null}
                            projectId={o.projectId ?? activeProjectChip?.id ?? null}
                            error={o.error ?? null}
                          />
                        </React.Fragment>
                      );
                    }
                    // [T-730] 可选论点骨架：生成只产候选；用户点击「采纳并用于写稿」后，
                    // 才由确认门原子写入当前版本并标记 adopted。完整逐字稿路径仍原文优先。
                    if (
                      name === "planning.thesis" &&
                      out.kind === "planning.thesis"
                    ) {
                      const o = out as {
                        taskId?: string | null;
                        error?: string | null;
                      };
                      return (
                        <React.Fragment key={key}>
                          {traceRow}
                          <ChatThesisCard
                            taskId={o.taskId ?? null}
                            error={o.error ?? null}
                          />
                        </React.Fragment>
                      );
                    }
                    // [T-271] 制作封面(cover.generate)→ 据 taskId 轮询 → awaiting_confirmation 渲
                    // 封面方案(封面文案已过诚实门,未溯源数据带⚠️)+ 封面图 → 「采纳进素材库」
                    // (confirmTask,既有 asset 采纳门绑进项目)。dispatch 失败/无项目上下文 → 卡渲诚实
                    // 错误态(去项目稿面生成封面)。复用 ChatGenerateCard(它按 taskId 轮 generated_asset,
                    // 并渲 resultData.coverPlan 封面方案块)。
                    if (
                      name === "cover.generate" &&
                      out.kind === "cover.generate"
                    ) {
                      const o = out as {
                        taskId?: string | null;
                        error?: string | null;
                      };
                      return (
                        <React.Fragment key={key}>
                          {traceRow}
                          <ChatGenerateCard
                            taskId={o.taskId ?? null}
                            kindOf="image"
                            error={o.error ?? null}
                            projectId={activeProjectChip?.id ?? null}
                            materialRole="cover"
                          />
                        </React.Fragment>
                      );
                    }
                    // 定位提案(positioning.generate)→ 整条采纳写入定位母版。
                    if (
                      name === "positioning.generate" &&
                      out.kind === "positioning.suggestion"
                    ) {
                      const o = out as {
                        suggestion?: ChatPositioningSuggestion | null;
                        discovery?: {
                          sessionId: string;
                          candidateId: string;
                          candidateRevision: number;
                        } | null;
                      };
                      return (
                        <ChatPositioningCard
                          key={key}
                          suggestion={o.suggestion ?? null}
                          discovery={o.discovery ?? null}
                          autoAdopt={positioningAutoAdoptFrom !== null && messageIndex >= positioningAutoAdoptFrom}
                        />
                      );
                    }
                    // 无专属卡的非 context 工具 → 只渲 trace 行(context.* 已在上方
                    // 全量走注册表渲数据卡,不再落到这里)。
                    if ((name === "canvas.read" || name === "canvas.propose") && out.kind === name) return <React.Fragment key={key}>{traceRow}<CanvasChatResult result={out as Record<string, unknown>}/></React.Fragment>;
                    return traceRow;
                  }) : null}
                </CopilotMessageRow>;
              })}/>
              {/* [T-094] 流式错误气泡(人话):如 MiniMax 内容安全拦截整轮输入 —— 不再静默/
                  裸机器码;「换模型可解」类附「去设置」深链(不自动切换,确认门原则)。 */}
              {chatError && (!streaming||historyTransitionError) ? (
                <li
                  data-slot="copilot-error"
                  role="alert"
                  className="flex w-full max-w-[440px] flex-col gap-2 self-start rounded-xl border border-border bg-surface px-3.5 py-3 shadow-sm"
                >
                  <strong className="text-base font-semibold text-foreground">
                    {chatError.title}
                  </strong>
                  <span className="text-base leading-relaxed text-muted-foreground">
                    {chatError.message}
                  </span>
                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    {chatError.resumableTask ? (
                      <TaskRuntimeActions
                        key={chatError.resumableTask.executionTaskId}
                        task={chatError.resumableTask}
                        onUpdated={async () => {
                          const task = chatError.resumableTask;
                          if (!task || !recoveryMounted.current || liveSessionRef.current!==liveSession ||
                              liveSession.epoch!==task.epoch || conversationStorageOwner()!==sessionOwner ||
                              preparationPending.current.has(liveSession) ||
                              liveSession.chat.status==="submitted" || liveSession.chat.status==="streaming") return;
                          if (task.history) await observeSavedTurn(task.history);
                          else if (liveSession.control.originalTask?.executionTaskId===task.executionTaskId) {
                            await retryLastTurn("observe");
                          }
                        }}
                      />
                    ) : null}
                    {chatError.suggestInspectTasks ? (
                      <button
                        type="button"
                        data-slot="copilot-error-task-center-link"
                        className="inline-flex min-h-10 items-center rounded-md border border-border px-3 text-base font-medium disabled:opacity-50"
                        disabled={check?.state === "checking"}
                        onClick={inspectionTarget ? () => void inspectOriginalTask() : toggleHistory}
                      >
                        {inspectionTarget ? "核对原任务" : historyOpen ? "收起历史记录" : "查看历史记录"}
                      </button>
                    ) : null}
                    {chatError.suggestOpenWorkspace ? <Link href="/accounts" onClick={preserveWorkspaceReturnDraft} data-slot="copilot-error-workspace-link" className="inline-flex h-8 items-center rounded-md bg-brand px-3 text-[11px] font-medium text-white">选择或创建账号组</Link> : null}
                    {chatError.suggestOpenEngine ? (
                      <Link
                        href="/settings?highlight=assistant-engine"
                        onClick={preserveModelSettingsReturnDraft}
                        data-slot="copilot-error-engine-settings-link"
                        className="inline-flex min-h-10 items-center rounded-md bg-brand px-3 text-base font-medium text-white transition-opacity hover:opacity-90 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                      >
                        检查编导引擎
                      </Link>
                    ) : null}
                    {chatError.suggestSwitchModel ? (
                      <Link
                        href="/settings?highlight=text-model"
                        onClick={preserveModelSettingsReturnDraft}
                        data-slot="copilot-error-settings-link"
                        className="inline-flex min-h-10 items-center rounded-md bg-brand px-3 text-base font-medium text-white transition-opacity hover:opacity-90 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                      >
                        去设置 AI 模型
                      </Link>
                    ) : null}
                    {chatError.suggestOpenPositioning ? (
                      <Link
                        href="/positioning"
                        data-slot="copilot-error-positioning-link"
                        className="inline-flex h-8 items-center rounded-md bg-brand px-3 text-[11px] font-medium text-white transition-opacity hover:opacity-90 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                      >
                        去完成账号定位
                      </Link>
                    ) : null}
                    {chatError.suggestOpenCredits ? (
                      <button
                        type="button"
                        data-slot="copilot-error-credits-button"
                        disabled={openingCredits}
                        onClick={() => void handleOpenCredits()}
                        className="inline-flex h-8 items-center rounded-md bg-brand px-3 text-[11px] font-medium text-white transition-opacity hover:opacity-90 disabled:cursor-wait disabled:opacity-60 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                      >
                        {openingCredits ? "正在打开…" : "查看额度并充值"}
                      </button>
                    ) : null}
                    {chatError.suggestNewPositioningConversation ? (
                      <button
                        type="button"
                        data-slot="copilot-error-new-positioning-conversation"
                        onClick={startScratchPositioningConversation}
                        className="inline-flex h-8 items-center rounded-md bg-brand px-3 text-[11px] font-medium text-white transition-opacity hover:opacity-90 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                      >
                        开新定位对话
                      </button>
                    ) : null}
                    {creditOpenError && chatError.suggestOpenCredits ? (
                      <span
                        data-slot="copilot-error-credits-open-error"
                        className="text-[11px] text-destructive"
                      >
                        {creditOpenError}
                      </span>
                    ) : null}
                  {/* [T-231⑩] 出错不再只让用户「请重试」却无处可点:regenerate() 重发
                      最后一条用户消息(@ai-sdk/react 现成 API,不手搓重放)。流式中不渲。 */}
                    {chatError.autoRecover ? (
                      <span
                        data-slot="copilot-error-auto-recovery"
                        role="status"
                        className="inline-flex h-8 items-center rounded-md bg-primary/10 px-3 text-[11px] font-medium text-primary"
                      >
                        自动恢复中
                      </span>
                    ) : chatError.canRetry &&
                    !chatError.suggestOpenCredits &&
                    !streaming &&
                    (messages.length > 0 || Boolean(currentSubmissionAttempt&&!currentSubmissionAttempt.networkStarted) || chatError.canRetryWithoutMessages) ? (
                      <button
                        type="button"
                        data-slot="copilot-error-retry"
                        disabled={chatError.retryDisabled||preparationPending.current.has(liveSession)}
                        onClick={() => void continueRecovery()}
                        className="inline-flex h-8 items-center rounded-md border border-border px-3 text-[11px] font-medium text-foreground transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                      >
                        {chatError.retryLabel??(recoveryStalled ? "继续恢复" : "重试")}
                      </button>
                    ) : null}
                  </div>
                </li>
              ) : null}
              {streaming ? (
                <li
                  data-slot="copilot-thinking"
                  aria-live="polite"
                  className="flex items-center gap-1.5 self-start rounded-lg bg-surface-muted px-2.5 py-1.5 text-base text-muted-foreground"
                >
                  <span className="size-3 animate-spin rounded-full border-2 border-brand border-t-transparent" />
                  {status==="submitted"?"正在准备本轮对话，可停止等待":streamingTaskHint(currentExecution?.status)}
                </li>
              ) : null}
            </ol>
          ) : positioning ? (
            <PositioningConversationStart
              disabled={streaming || hasPendingApproval}
              hasMaster={positioningHasMaster}
              onSoftClear={startScratchPositioningConversation}
              onPick={(choice, mode) => {
                setPositioningAutoAdoptFrom(mode === "optimize" ? messages.length : null);
                // 只预填，不发送；保留入口带来的已保存资料和用户手写内容。
                if (prompt !== lastPrefillRef.current) positioningStarterBaseRef.current = prompt;
                const base = positioningStarterBaseRef.current ?? searchParams?.get("prefill") ?? "";
                applyQuickPrompt({ prefill: [base.trim(), choice].filter(Boolean).join("\n\n"), functionKey: "positioning.generate" }, choice);
              }}
            />
          ) : (
            // 空对话态:大对话区不留白,给一句引导。
            <div
              data-slot="copilot-empty"
              className="flex h-full flex-col items-center justify-center gap-1.5 text-center"
            >
              <span className="inline-flex size-9 items-center justify-center rounded-full bg-brand-soft text-brand">
                <Sparkles className="size-4" aria-hidden="true" />
              </span>
              <p className="text-[13px] font-medium text-foreground">
                {embeddedContentOwner ? "告诉我这份成稿需要怎么调整" : "描述本次目标"}
              </p>
              <p className="text-xs text-muted-foreground">
                {embeddedContentOwner ? "审阅候选后采纳。" : "也可选择下方指令。"}
              </p>
            </div>
          )}
        </div>
        {/* 输入框(pin 底部)—— bug #5:成为对话区的固定主控件,不被次区挤压。 */}
        <Card
          data-slot="prompt-composer"
          className="relative z-20 shrink-0 overflow-visible border border-border bg-surface p-3"
        >
          <CardContent className="p-0">
          <form
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
            className="flex flex-col gap-2.5"
            data-slot="prompt-form"
          >
            {!hasCreationWorkspace && <p role="status" data-slot="copilot-workspace-required" className="text-sm text-muted-foreground">先选择或创建账号组，再发送新请求。空组也可以创作，无需先绑定平台账号。<Link href="/accounts" onClick={preserveWorkspaceReturnDraft} className="ml-2 text-brand underline underline-offset-4">选择或创建账号组</Link></p>}
            {positioning && hasCreationWorkspace && assistantEngine.checking && (
              <p role="status" className="text-sm text-muted-foreground">正在检查定位模型…</p>
            )}
            {!assistantEngine.checking && !selectedEngineAvailable && (
              <p role="status" data-slot="assistant-engine-status" className="text-sm text-muted-foreground">
                {assistantEngine.v2&&attachmentState.ids.length>0?"附带内容所需模型当前尚不可用，请核对文本与图片理解设置；输入与附件已保留":assistantEngine.status}。<Link href="/settings?highlight=assistant-engine" onClick={preserveModelSettingsReturnDraft} className="ml-2 text-brand underline underline-offset-4">模型设置</Link>
              </p>
            )}
            {/* @项目引用(T-039b):relative 容器锚定下拉;输入 @ 弹真项目列表,选中插入 chip +
                注入 chatContext(等价选中态项目)。下拉在 textarea 上方(bottom-full)。 */}
            {positioning ? <label htmlFor="ai-copilot-prompt" className={positioningStyles.inputLabel}>告诉我你的想法</label> : null}
            <div className="relative" data-slot="prompt-input-wrap">
              {mentionOpen && (
                <ProjectMentionMenu
                  options={mentionOptions}
                  activeIndex={mentionIndex}
                  loading={projectOptions === null}
                  query={mentionQuery}
                  empty={mentionLibraryEmpty}
                  onPick={pickMentionProject}
                  onHover={setMentionIndex}
                />
              )}
              <textarea
                id="ai-copilot-prompt"
                name="prompt"
                ref={textareaRef}
                value={prompt}
                onChange={handlePromptChange}
                onKeyDown={handlePromptKeyDown}
                onPaste={(event) => {
                  const files = Array.from(event.clipboardData.files ?? []);
                  if (files.length === 0) return;
                  // 剪贴板里带图片/文件时按附件处理；纯文本粘贴保留浏览器原行为。
                  event.preventDefault();
                  attachmentPickerRef.current?.addFiles(files);
                }}
                rows={2}
                aria-label={positioning ? "定位对话内容" : "我能帮你做什么"}
                placeholder={positioning ? "说说你在做什么、想影响谁，或想解决的定位问题。不确定也可以。" : embeddedContentOwner === "wechat_article" ? "告诉我这篇文章需要怎么调整" : embeddedContentOwner === "graphic_post" ? "告诉我这份图文需要怎么调整" : "描述目标，或输入 @ 引用项目"}
                className="min-h-12 w-full resize-none border-0 border-l-2 border-brand/40 bg-transparent px-2 py-1.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none"
                data-slot="prompt-input"
              />
            </div>
            <CopilotAttachmentPicker
              initialDraft={settingsReturnDraft?.attachments??workspaceReturnDraft?.attachments}
              ref={attachmentPickerRef}
              projectId={chatContextBody.chatContext.projectId}
              disabled={streaming || hasPendingApproval}
              onStateChange={handleAttachmentStateChange}
            />
            {/* [T-055b] @引用命中的项目 chip 收编到头部常驻 context-chips(避免双 chip)。 */}
            <div
              className="flex flex-wrap items-center justify-between gap-2"
              data-slot="suggested-action-chips"
            >
              <div className="flex flex-wrap items-center gap-1.5">
                {!embeddedContentOwner && !positioning && vm.chips.map((action) => (
                  <button
                    key={action.id}
                    type="button"
                    // [T-231⑨] 真预调:完整话术预填 + 语义工具一次性置顶(不自动发,T-055b)。
                    onClick={() => applyQuickPrompt(action, action.label)}
                    data-slot="suggested-chip"
                    data-chip-id={action.id}
                    className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-border/80 bg-surface px-3 text-xs font-medium text-foreground transition-colors hover:bg-surface-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                  >
                    <span className="text-brand">
                      <ChipIcon kind={action.icon} />
                    </span>
                    {action.label}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-1.5">
                {/* [T-233] 发送快捷键提示:Enter 已改为换行,明示修饰键才发送(不然用户不知道怎么发)。 */}
                <span
                  data-slot="prompt-send-hint"
                  className={`whitespace-nowrap text-[10px] ${
                    hasPendingApproval ? "text-warning" : "text-muted-foreground"
                  }`}
                >
                  {hasPendingApproval
                    ? "有待确认的本机读取 · 先处理上方授权卡再发"
                    : "⌘/Ctrl ↩ 发送 · Enter 换行"}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setPrompt("");
                    attachmentPickerRef.current?.clear();
                    // [T-231⑨] 清空输入同时撤销 chip 的一次性工具置顶(话术没了,预调也不该留)。
                    quickFunctionKeyRef.current = null;
                  }}
                  disabled={isEmpty && attachmentState.count === 0}
                  data-slot="prompt-clear"
                  aria-label="清空输入"
                  className="inline-flex h-8 items-center rounded-xl border border-border/80 bg-surface px-3 text-xs font-medium text-muted-foreground transition-colors hover:bg-surface-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  清空
                </button>
                {/* 流式中 → stop()(中断本轮);否则提交 */}
                {streaming ? (
                  <button
                    type="button"
                    onClick={() => void stopTask()}
                    disabled={stopPending}
                    data-slot="prompt-stop"
                    data-testid="stop-button"
                    aria-label={status==="submitted"&&!liveSession.control.currentTaskId()?"停止等待":"停止生成"}
                    className="flex min-h-10 gap-2 px-3 text-base items-center justify-center rounded-full border border-border bg-surface text-foreground transition-colors hover:bg-surface-muted focus:outline-none"
                  >
                    <span
                      className="size-3 rounded-[2px] bg-foreground"
                      aria-hidden="true"
                    />
                    <span>{status==="submitted"&&!liveSession.control.currentTaskId()?"停止等待":"停止生成"}</span>
                  </button>
                ) : (
                  <button
                    type="submit"
                    disabled={
                      isEmpty || hasPendingApproval || attachmentState.uploading || !selectedEngineAvailable || !hasCreationWorkspace || preparationPending.current.has(liveSession)
                    }
                    data-slot="submit-button"
                    data-testid="submit-button"
                    aria-label="提交提示给 Copilot"
                    className="flex size-9 items-center justify-center rounded-full bg-brand text-brand-foreground transition-colors hover:bg-brand/90 focus:outline-none focus:ring-0 focus-visible:ring-0 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <ArrowUp className="size-4" aria-hidden="true" />
                    <span className={positioning ? "" : "sr-only"}>{positioning ? "发送" : "生成"}</span>
                  </button>
                )}
              </div>
            </div>
          </form>
          </CardContent>
        </Card>
      </div>

    </div>
  );
}

const workspaceReturnDrafts = new Map<string,{text:string;attachments:CopilotAttachmentDraft}>();
type ModelSettingsReturnDraft={owner:string;scope:string;href:string;session:object;epoch:number;conversationId:string|null;text:string;attachments:CopilotAttachmentDraft};
// 仅当前窗口的一次设置往返，不把未发送文案、文件或身份写入URL/持久存储。
let modelSettingsReturnDraft:ModelSettingsReturnDraft|null=null;
let releaseModelSettingsDraftListeners:(()=>void)|null=null;
function discardModelSettingsReturnDraft(){modelSettingsReturnDraft=null;releaseModelSettingsDraftListeners?.();releaseModelSettingsDraftListeners=null;}
function rememberModelSettingsReturnDraft(draft:ModelSettingsReturnDraft){
  discardModelSettingsReturnDraft();modelSettingsReturnDraft=draft;
  // 设置页期间聊天组件已卸载，仍要在第一次真实换组时销毁快照（含A→B→A）。
  const changed=()=>{if(conversationStorageOwner()!==draft.owner)discardModelSettingsReturnDraft();};
  window.addEventListener("creatoros:accounts-changed",changed);window.addEventListener("storage",changed);
  releaseModelSettingsDraftListeners=()=>{window.removeEventListener("creatoros:accounts-changed",changed);window.removeEventListener("storage",changed);};
}

export default AICopilotContent;
