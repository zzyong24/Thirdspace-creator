"use client";

import * as React from "react";
import { useRouter } from "next/navigation";

export type EditorSwitchGuard = {
  request: () => void;
  state: () => { artifactId: string | null; protected: boolean };
};

type SwitchPort = {
  register: (guard: EditorSwitchGuard) => () => void;
  proceed: () => void;
  pendingTarget: (() => void) | null;
};

export const ScriptViewSwitch = React.createContext<SwitchPort | null>(null);

/**
 * 保留当前编辑器实例直到用户确认放弃，或确认写入且页面读回对应快照。
 * 另一个视图只能使用已读回的快照，避免把 HTML 和分镜相互覆盖后再保存。
 */
export function useScriptViewSwitch({
  currentVersionId, savedVersion, isDirty, isSaving, save, awaitingSnapshot = false, targetId, status,
}: {
  currentVersionId: string | null;
  savedVersion: () => string | null;
  isDirty: () => boolean;
  isSaving: () => boolean;
  save: () => Promise<unknown>;
  awaitingSnapshot?: boolean;
  targetId: () => string | null;
  status: "saved" | "saving" | "dirty";
}) {
  const port = React.useContext(ScriptViewSwitch);
  const router = useRouter();
  const composing = React.useRef(false);
  const [inputInProgress, setInputInProgress] = React.useState(false);
  const requestId = React.useRef(0);
  const switchGeneration = React.useRef(0);
  const [phase, setPhase] = React.useState<"confirm" | "saving" | "sync" | null>(null);
  const [targetVersion, setTargetVersion] = React.useState<string | null>(null);
  const targetPending = Boolean(port?.pendingTarget);
  if (targetPending && phase) setPhase(null);

  const cancel = React.useCallback(() => {
    requestId.current++;
    setPhase(null);
  }, []);
  React.useLayoutEffect(() => () => { requestId.current++; }, []);
  React.useLayoutEffect(() => {
    if (targetPending) {
      switchGeneration.current++;
      requestId.current++;
    }
  }, [targetPending]);

  const waitForSave = async () => {
    if (!port || composing.current) return;
    const request = ++requestId.current;
    setPhase("saving");
    try {
      await save();
      if (request !== requestId.current) return;
      if (isDirty() || composing.current) { cancel(); return; }
      setTargetVersion(savedVersion());
      setPhase("sync");
    } catch {
      // 保存错误由编辑器原位显示。失败后不发起第二次写入。
      if (request === requestId.current) cancel();
    }
  };
  React.useLayoutEffect(() => {
    if (!port) return;
    function request() {
      if (!port || port.pendingTarget) return;
      if (composing.current || phase === "saving" || phase === "sync") return;
      switchGeneration.current++;
      if (isSaving()) { void waitForSave(); return; }
      if (isDirty()) { setPhase("confirm"); return; }
      const version = savedVersion();
      if (awaitingSnapshot || (version && version !== currentVersionId)) {
        setTargetVersion(version);
        setPhase("sync");
        return;
      }
      port.proceed();
    }
    return port.register({
      request,
      state: () => ({ artifactId: targetId(), protected: composing.current || isDirty() || isSaving() }),
    });
  });
  React.useLayoutEffect(() => {
    if (!port?.pendingTarget && phase === "sync" && !awaitingSnapshot && (!targetVersion || targetVersion === currentVersionId)
      && !composing.current && !isDirty()) port?.proceed();
  }, [phase, targetVersion, currentVersionId, port, isDirty, awaitingSnapshot]);

  const compositionProps = {
    onCompositionStartCapture: () => {
      composing.current = true;
      setInputInProgress(true);
      cancel();
    },
    onCompositionEndCapture: () => {
      composing.current = false;
      setInputInProgress(false);
    },
  };
  const button = "rounded-control border border-border bg-surface px-2 py-1 text-xs hover:bg-muted";
  const prompt = port?.pendingTarget ? (
    <TargetChangePrompt dirty={status === "dirty"} disabled={inputInProgress || status === "saving"}
      accept={() => {
        if (!composing.current && !isSaving()) port.pendingTarget?.();
      }} />
  ) : phase && port ? (
    <div role="alertdialog" aria-label="切换稿件视图" data-slot="script-switch-choice"
      className="flex flex-wrap items-center gap-2 rounded-card border border-border bg-surface-subtle p-3 text-sm">
      <span className="mr-auto">{phase === "confirm" ? "当前稿件尚未保存，切换前要先保存吗？"
        : phase === "saving" ? "正在保存，确认后切换视图。" : "正在读取已保存的稿件，读回后切换视图。"}</span>
      <button type="button" className={button} onClick={cancel}>继续编辑</button>
      {phase === "confirm" ? <>
        <button type="button" className={button} onClick={() => {
          if (!composing.current && !isSaving()) port.proceed();
        }}>放弃修改并切换</button>
        <button type="button" className="rounded-control bg-brand px-2 py-1 text-xs text-brand-foreground"
          onClick={() => void waitForSave()}>保存并切换</button>
      </> : null}
      {phase === "sync" ? <button type="button" className={button} onClick={() => router.refresh()}>重新读取</button> : null}
    </div>
  ) : null;
  return { prompt, compositionProps, inputInProgress, composing, switchGeneration, cancel };
}

function TargetChangePrompt({ dirty, disabled, accept }: { dirty: boolean; disabled: boolean; accept: () => void }) {
  const [editing, setEditing] = React.useState(false);
  return (
    <div role={editing ? "status" : "alertdialog"} aria-label="项目有新稿" data-slot="script-switch-choice"
      className="flex flex-wrap items-center gap-2 rounded-card border border-border bg-surface-subtle p-3 text-sm">
      <span className="mr-auto">{editing ? "正在编辑原稿。保存后可打开新稿。" : "项目出现了另一份稿件，当前编辑仍保留在原稿。"}</span>
      {!editing ? <button type="button" className="rounded-control border border-border bg-surface px-2 py-1 text-xs"
        onClick={() => setEditing(true)}>继续编辑原稿</button> : null}
      <button type="button" disabled={disabled} onClick={accept}
        className="rounded-control border border-border bg-surface px-2 py-1 text-xs disabled:opacity-50">
        {dirty ? "放弃修改并打开新稿" : "打开新稿"}
      </button>
    </div>
  );
}
