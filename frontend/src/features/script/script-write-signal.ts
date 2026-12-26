/** 采纳仅通知稿件身份。正文与版本由接收方按当前会话权限读回，不信任候选正文。 */
export const SCRIPT_WRITE_EVENT = "creatoros:script-written";

export interface ScriptWriteSignalDetail {
  /** 原任务归属，避免迟到的采纳结果跨项目或工作区写到当前稿面。 */
  projectId?: string;
  scopeKey?: string;
  /** 采纳落库的 output_script artifact id。旧通知传空时不触发稿面更新。 */
  artifactId: string | null;
  /** 兼容旧通知形状，接收方不使用此值。 */
  html?: string;
}

/** 发一条整稿写入信号(浏览器端)。SSR/无 window → no-op。 */
export function emitScriptWrite(detail: ScriptWriteSignalDetail): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<ScriptWriteSignalDetail>(SCRIPT_WRITE_EVENT, { detail }),
  );
}

/** 订阅整稿写入信号(浏览器端),返回退订函数。SSR/无 window → 返回 no-op。 */
export function subscribeScriptWrite(
  handler: (detail: ScriptWriteSignalDetail) => void,
): () => void {
  if (typeof window === "undefined") return () => {};
  const listener = (e: Event) => {
    const detail = (e as CustomEvent<ScriptWriteSignalDetail>).detail;
    if (detail && typeof detail.artifactId === "string" && detail.artifactId) handler(detail);
  };
  window.addEventListener(SCRIPT_WRITE_EVENT, listener);
  return () => window.removeEventListener(SCRIPT_WRITE_EVENT, listener);
}
