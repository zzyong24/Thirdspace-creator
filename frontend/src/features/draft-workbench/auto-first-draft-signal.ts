import { listForegroundActivities } from "@/lib/foreground-activity";
import { creationScopeKey, readCreationScope } from "@/lib/creation-workspace-scope";
import { captureScriptWrite } from "@/features/script/script-write-signal";

const TTL_MS = 10 * 60 * 1000;
const pending = new Map<string, AutoFirstDraftTicket>();

/** 只随编导栏内存请求传递。已发出标记只用于防重，本身不授予任何采纳资格。 */
export type AutoFirstDraftTicket = {
  projectId: string;
  scopeKey: string;
  outputId: string;
  createdAt: number;
  sourceId: string | null;
  target: ReturnType<typeof captureScriptWrite>;
  isReady(): boolean;
};

export const autoFirstDraftStorageKey = (projectId: string) =>
  `creatoros:auto-first-draft:${projectId}`;

export function alreadyStarted(projectId: string) {
  const ticket = pending.get(projectId);
  if (ticket && Date.now() - ticket.createdAt <= TTL_MS && ticket.scopeKey === creationScopeKey(readCreationScope())) return true;
  try { return !!localStorage.getItem(autoFirstDraftStorageKey(projectId)); }
  catch { return false; }
}

export function beginAutoFirstDraft(projectId: string, outputId: string, isReady: () => boolean) {
  const ticket: AutoFirstDraftTicket = {
    projectId, outputId, isReady, scopeKey: creationScopeKey(readCreationScope()),
    createdAt: Date.now(), sourceId: null, target: captureScriptWrite(projectId),
  };
  pending.set(projectId, ticket);
  return ticket;
}

export function cancelAutoFirstDraft(ticket: AutoFirstDraftTicket) {
  if (pending.get(ticket.projectId) === ticket) pending.delete(ticket.projectId);
}

function eligible(ticket: AutoFirstDraftTicket) {
  if (pending.get(ticket.projectId) !== ticket || Date.now() - ticket.createdAt > TTL_MS
    || creationScopeKey(readCreationScope()) !== ticket.scopeKey || !ticket.isReady() || scriptEditorBusy()) return false;
  const target = ticket.target ?? captureScriptWrite(ticket.projectId);
  return !target || (target.isCurrent() && !target.artifactId && !target.versionId && target.generation === 0);
}

export function canSendAutoFirstDraft(ticket: AutoFirstDraftTicket) {
  return !ticket.sourceId && eligible(ticket);
}

/** 在真正向 transport 交付的那一刻校验本轮用户消息和输出选区。 */
export function submitAutoFirstDraft(ticket: AutoFirstDraftTicket, sourceId: string | undefined, context?: {
  projectId?: string; functionKey?: string; selection?: { kind: string; ids: string[] };
}) {
  if (!sourceId || !canSendAutoFirstDraft(ticket) || context?.projectId !== ticket.projectId
    || context.functionKey !== "script.draft" || context.selection?.kind !== "content_output"
    || context.selection.ids.length !== 1 || context.selection.ids[0] !== ticket.outputId) return false;
  ticket.target ??= captureScriptWrite(ticket.projectId);
  ticket.sourceId = sourceId;
  try { localStorage.setItem(autoFirstDraftStorageKey(ticket.projectId), new Date().toISOString()); }
  catch { /* 无存储时仍由当前窗口的请求身份防重。 */ }
  return true;
}

export type AutoFirstDraftTask = { ticket: AutoFirstDraftTicket; taskId: string; sourceId: string };

export function consumeAutoFirstDraft(binding: AutoFirstDraftTask | undefined, projectId: string | null, taskId: string | null) {
  if (!binding || binding.taskId !== taskId || binding.ticket.projectId !== projectId
    || !binding.sourceId || binding.ticket.sourceId !== binding.sourceId) return false;
  const ready = eligible(binding.ticket);
  cancelAutoFirstDraft(binding.ticket);
  return ready;
}

export function scriptEditorBusy(): boolean {
  return listForegroundActivities().some((label) => /(脚本|分镜脚本).*(未保存的修改|正在保存)/.test(label));
}

export function resetAutoFirstDraftForTest(): void {
  pending.clear();
}
