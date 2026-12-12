import { creationScopeKey, readCreationScope } from "@/lib/creation-workspace-scope";

/** 只在本窗口内冻结当前稿面的编辑状态。卸载、切项目、换稿或再次编辑都会让原回执失去同步资格。 */
interface ScriptTarget {
  projectId: string;
  scopeKey: string;
  artifactId: string | null;
  versionId: string | null;
  generation: number;
  busy: boolean;
}

type ReadTarget = () => ScriptTarget;
const editors = new Set<ReadTarget>();

export function registerScriptTarget(read: ReadTarget) {
  editors.add(read);
  return () => { editors.delete(read); };
}

export function hasScriptEditor() {
  return editors.size > 0;
}

export function captureScriptWrite(projectId: string) {
  const scopeKey = creationScopeKey(readCreationScope());
  const targets = [...editors].filter(read => {
    const state = read();
    return state.projectId === projectId && state.scopeKey === scopeKey;
  });
  const read = targets[0];
  if (!read || targets.length !== 1) return null;
  const before = read();
  return {
    ...before,
    read,
    isCurrent() {
      if (before.busy || !editors.has(read) || creationScopeKey(readCreationScope()) !== scopeKey) return false;
      const after = read();
      return !after.busy && after.scopeKey === scopeKey && after.projectId === projectId
        && after.artifactId === before.artifactId && after.versionId === before.versionId
        && after.generation === before.generation;
    },
  };
}

export const SCRIPT_WRITE_EVENT = "creatoros:script-written";

export interface ScriptWriteSignalDetail {
  target: NonNullable<ReturnType<typeof captureScriptWrite>>;
  artifactId: string;
  versionId: string;
  html: string;
}

/** 仅分发已读回且仍属于发起编辑器的版本。首稿允许从空目标绑定到本次候选的真实稿件。 */
export function emitScriptWrite(detail: ScriptWriteSignalDetail): void {
  if (typeof window === "undefined" || !detail.target.isCurrent() || !detail.versionId || !detail.artifactId) return;
  if (detail.target.artifactId && detail.target.artifactId !== detail.artifactId) return;
  window.dispatchEvent(new CustomEvent<ScriptWriteSignalDetail>(SCRIPT_WRITE_EVENT, { detail }));
}

export function subscribeScriptWrite(read: ReadTarget, handler: (detail: ScriptWriteSignalDetail) => void) {
  const unregister = registerScriptTarget(read);
  const listener = (event: Event) => {
    const detail = (event as CustomEvent<ScriptWriteSignalDetail>).detail;
    if (detail?.target?.read === read && detail.target.isCurrent() && detail.versionId && detail.artifactId &&
      (!detail.target.artifactId || detail.target.artifactId === detail.artifactId)) handler(detail);
  };
  window.addEventListener(SCRIPT_WRITE_EVENT, listener);
  return () => {
    unregister();
    window.removeEventListener(SCRIPT_WRITE_EVENT, listener);
  };
}
