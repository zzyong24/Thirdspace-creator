"use client";
/**
 * 批次2-3（月明 2026-11-10）：脚本页进入时稿面为空 → 自动让右侧编导起草第一版整稿，
 * 候选出来后由整稿卡自动写入稿面（见 auto-first-draft-signal）。每个项目只自动起草一次；
 * 稿面有未保存修改/正在保存时不触发，用户仍可手动让编导起草。
 */
import * as React from "react";
import { client } from "@/lib/contract-client";
import { useDraftChatRequest } from "./draft-chat-request";
import { alreadyStarted, beginAutoFirstDraft, cancelAutoFirstDraft, canSendAutoFirstDraft, scriptEditorBusy, type AutoFirstDraftTicket } from "./auto-first-draft-signal";
import { useProjectPreparation } from "./project-preparation-context";
import { creationScopeKey, readCreationScope } from "@/lib/creation-workspace-scope";

// StrictMode 重新挂载或创建中离页后立即返回时，共用同一次输出创建请求。
const creating = new Map<string, Promise<string>>();
function createOutput(projectId: string, title: string, scopeKey: string) {
  const key = JSON.stringify([scopeKey, projectId]);
  const previous = creating.get(key);
  if (previous) return previous;
  const pending = client.createOutput({ params: {projectId}, query: undefined, body: {title: title || "主内容"} })
    .then(row => row.id).finally(() => { creating.delete(key); });
  creating.set(key, pending);
  return pending;
}

export const AUTO_FIRST_DRAFT_PROMPT =
  "稿面还是空的，请根据项目立项信息、选题和已有素材，起草第一版完整口播整稿；事实只用已有资料，缺的地方标注待补，不要编造。";

export function AutoFirstDraft({ enabled, projectId, projectTitle, outputId }: {
  enabled: boolean;
  projectId: string;
  projectTitle: string;
  outputId: string | null;
}) {
  const { openChat } = useDraftChatRequest();
  const preparation = useProjectPreparation();
  const [submitted, setSubmitted] = React.useState<{
    projectId: string; originalOutput: string | null; outputId: string;
  } | null>(null);
  // 已交付的请求仍属于原输出。重新聚焦的后台读取、首个输出的 ID 回流不能丢掉它。
  const started = submitted?.projectId === projectId && (!outputId || submitted.outputId === outputId);
  const originalOutput = started ? submitted.originalOutput : outputId;
  const ready = enabled && (!preparation || (preparation.projectId === projectId && !preparation.error &&
    (started || !preparation.busy) && preparation.preparation?.registration === "not_registered"));
  const readyRef = React.useRef(ready);
  React.useLayoutEffect(() => { readyRef.current = ready; }, [ready]);
  React.useEffect(() => {
    if (!ready || scriptEditorBusy() || alreadyStarted(projectId)) return;
    const scopeKey = creationScopeKey(readCreationScope());
    let cancelled = false;
    let ticket: AutoFirstDraftTicket | undefined;
    const isReady = () => !cancelled && readyRef.current && scopeKey === creationScopeKey(readCreationScope());
    void (async () => {
      try {
        const id = originalOutput || await createOutput(projectId, projectTitle, scopeKey);
        if (!id || !isReady() || scriptEditorBusy() || alreadyStarted(projectId)) return;
        const request = beginAutoFirstDraft(projectId, id, isReady);
        ticket = request;
        if (!canSendAutoFirstDraft(request)) { cancelAutoFirstDraft(request); return; }
        openChat({
          functionKey: "script.draft", prefill: AUTO_FIRST_DRAFT_PROMPT, autoSend: true,
          selection: { kind: "content_output", id, title: projectTitle },
          firstDraft: request,
          onCreationSubmission: state => {
            if (state === "not-submitted") cancelAutoFirstDraft(request);
            if (isReady()) setSubmitted(state === "submitted-unknown" ? {projectId, originalOutput, outputId: id} : null);
          },
        });
      } catch {
        if (ticket) cancelAutoFirstDraft(ticket);
      }
    })();
    return () => {
      cancelled = true;
      if (ticket) cancelAutoFirstDraft(ticket);
    };
    // openChat 在 Provider 内稳定。标题变化不应重发已有对话。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, projectId, originalOutput]);
  if (!ready || !started) return null;
  return (
    <p role="status" data-slot="auto-first-draft-status" className="mb-1.5 px-0.5 text-xs text-text-subtle">
      稿面是空的，已让右侧编导起草第一版，生成后会自动写入稿面（写入前你开始编辑则不会覆盖）。
    </p>
  );
}
