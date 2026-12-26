"use client";

import * as React from "react";
import { useRouter } from "next/navigation";

export type EditorSwitchGuard = {
  request: () => void;
  state: () => { artifactId: string | null; protected: boolean };
};

type ReadbackTarget = { artifactId: string; versionId: string; verify: () => Promise<boolean> };

type SwitchPort = {
  readbackTarget: ReadbackTarget | null;
  register: (guard: EditorSwitchGuard) => () => void;
  proceed: () => void;
  pendingTarget: (() => void) | null;
};

// versionId 为空表示原基点已被并发写入拒绝，必须看到与其不同的正式版本。
type Readback = { superseded: ReadonlySet<string>; versionId: string | null };
type SwitchPhase = "confirm" | "saving" | (Readback & {
  discard: boolean;
  verifiedTarget?: ReadbackTarget | null;
}) | null;

function readback(
  versionId: string | null,
  previous: string | null,
  pending?: Readback | null,
): Readback {
  // 只保存同一编辑器尚未读回的连续写入所替代的版本号。到达最新快照后即释放，允许正常回滚。
  const superseded = new Set(pending?.superseded);
  if (previous) superseded.add(previous);
  return { versionId, superseded };
}

function matches(read: Readback, current: string | null) {
  return Boolean(
    current && (read.versionId ? current === read.versionId : !read.superseded.has(current)),
  );
}

export const ScriptViewSwitch = React.createContext<SwitchPort | null>(null);

/**
 * 保留当前编辑器实例直到用户确认放弃，或确认写入且页面读回对应快照。
 * 另一个视图只能使用已读回的快照，避免把 HTML 和分镜相互覆盖后再保存。
 */
export function useScriptViewSwitch({
  currentVersionId,
  savedVersion,
  isDirty,
  isSaving,
  save,
  awaitingSnapshot = false,
  targetId,
  status,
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
  const [phase, setPhase] = React.useState<SwitchPhase>(null);
  const sync = typeof phase === "object" ? phase : null;
  const otherVersion = Boolean(
    sync &&
      currentVersionId &&
      (!sync.superseded.has(currentVersionId) ||
        (sync.verifiedTarget && sync.verifiedTarget === port?.readbackTarget)) &&
      !matches(sync, currentVersionId),
  );
  // 写入回执属于已提交的内容，之后的输入只取消切换意图，不能清掉读回要求。
  const pendingRead = React.useRef<Readback | null>(null);
  const beginSave = React.useCallback(() => {
    // 新的保存（含失焦和联动保存）取代之前的放弃意图。保留“保存并切换”自己发起的等待。
    setPhase((current) => (current === "saving" ? current : null));
  }, []);
  const committed = React.useCallback(
    (versionId: string, previous: string | null) => {
      pendingRead.current = readback(versionId, previous, pendingRead.current);
      router.refresh();
    },
    [router],
  );
  const conflicted = React.useCallback((previous: string) => {
    pendingRead.current = readback(null, previous, pendingRead.current);
  }, []);
  const isSuperseded = React.useCallback(
    (id: string | null) => Boolean(id && pendingRead.current?.superseded.has(id)),
    [],
  );
  React.useLayoutEffect(() => {
    if (pendingRead.current && currentVersionId && !isSuperseded(currentVersionId))
      pendingRead.current = null;
  });
  const targetPending = Boolean(port?.pendingTarget);
  if (targetPending && phase) setPhase(null);

  const cancel = React.useCallback(() => {
    requestId.current++;
    setPhase(null);
  }, []);
  React.useLayoutEffect(
    () => () => {
      requestId.current++;
    },
    [],
  );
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
      if (isDirty() || composing.current) {
        cancel();
        return;
      }
      const versionId = savedVersion();
      if (!versionId) {
        port.proceed();
        return;
      }
      setPhase({ ...(pendingRead.current ?? readback(versionId, currentVersionId)), discard: false });
    } catch {
      // 保存错误由编辑器原位显示。失败后不发起第二次写入。
      if (request === requestId.current) cancel();
    }
  };
  React.useLayoutEffect(() => {
    if (!port) return;
    function request() {
      if (!port || port.pendingTarget) return;
      if (composing.current || phase === "saving" || sync) return;
      switchGeneration.current++;
      if (isSaving()) {
        void waitForSave();
        return;
      }
      if (isDirty()) {
        setPhase("confirm");
        return;
      }
      const version = savedVersion();
      if (version && version !== currentVersionId) {
        setPhase({ ...(pendingRead.current ?? readback(version, currentVersionId)), discard: false });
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
    if (
      !port?.pendingTarget &&
      sync &&
      matches(sync, currentVersionId) &&
      !composing.current &&
      !isSaving() &&
      (sync.discard || !isDirty())
    )
      port?.proceed();
  }, [sync, currentVersionId, port, isDirty, isSaving]);

  function discardAndSwitch() {
    if (!port || composing.current || isSaving()) return;
    const expected =
      pendingRead.current ?? (awaitingSnapshot ? readback(savedVersion(), currentVersionId) : null);
    if (expected && !matches(expected, currentVersionId)) {
      setPhase({ ...expected, discard: true });
      // 冲突只在用户明确放弃本次编辑时才读回，绝不自动重试写入或替换编辑基点。
      if (!expected.versionId) router.refresh();
    } else {
      port.proceed();
    }
  }

  async function reread() {
    if (!sync || composing.current || isSaving()) return;
    router.refresh();
    const target = port?.readbackTarget;
    if (!target || target.artifactId !== targetId() || target.versionId !== currentVersionId ||
        !sync.superseded.has(target.versionId)) return;

    // 旧页面可能是迟到的回包，也可能是另一窗口主动恢复。仅明确重读时核对当前指针。
    // 核对只授权本次手动打开，不改保存基点。取消、继续输入、重读都会替换这次选择。
    const checking = { ...sync, verifiedTarget: null };
    setPhase(checking);
    try {
      if (await target.verify()) {
        setPhase(current => current === checking ? { ...checking, verifiedTarget: target } : current);
      }
    } catch {
      // 无法确认时继续等页面正常读回，用户也可以保留原稿或再次重读。
    }
  }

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
    <TargetChangePrompt
      dirty={status === "dirty"}
      disabled={inputInProgress || status === "saving"}
      accept={() => {
        if (!composing.current && !isSaving()) port.pendingTarget?.();
      }}
    />
  ) : phase && port ? (
    <div
      role="alertdialog"
      aria-label="切换稿件视图"
      data-slot="script-switch-choice"
      className="flex flex-wrap items-center gap-2 rounded-card border border-border bg-surface-subtle p-3 text-sm"
    >
      <span className="mr-auto">
        {phase === "confirm"
          ? "当前稿件尚未保存，切换前要先保存吗？"
          : phase === "saving"
            ? "正在保存，确认后切换视图。"
            : otherVersion
              ? "读回了其他版本，请核对后再切换。"
              : "正在读取已保存的稿件，读回后切换视图。"}
      </span>
      <button type="button" className={button} onClick={cancel}>
        继续编辑
      </button>
      {phase === "confirm" ? (
        <>
          <button type="button" className={button} onClick={discardAndSwitch}>
            放弃修改并切换
          </button>
          <button
            type="button"
            className="rounded-control bg-brand px-2 py-1 text-xs text-brand-foreground"
            onClick={() => void waitForSave()}
          >
            保存并切换
          </button>
        </>
      ) : null}
      {otherVersion ? (
        <button
          type="button"
          className={button}
          onClick={() => {
            if (!composing.current && !isSaving() && (sync?.discard || !isDirty())) port.proceed();
          }}
        >
          {sync?.discard ? "放弃修改并打开已读回的稿件" : "打开已读回的稿件"}
        </button>
      ) : null}
      {sync ? (
        <button type="button" className={button} onClick={() => void reread()}>
          重新读取
        </button>
      ) : null}
    </div>
  ) : null;
  return {
    prompt,
    compositionProps,
    inputInProgress,
    composing,
    switchGeneration,
    cancel,
    beginSave,
    committed,
    conflicted,
    isSuperseded,
  };
}

function TargetChangePrompt({
  dirty,
  disabled,
  accept,
}: {
  dirty: boolean;
  disabled: boolean;
  accept: () => void;
}) {
  const [editing, setEditing] = React.useState(false);
  return (
    <div
      role={editing ? "status" : "alertdialog"}
      aria-label="项目有新稿"
      data-slot="script-switch-choice"
      className="flex flex-wrap items-center gap-2 rounded-card border border-border bg-surface-subtle p-3 text-sm"
    >
      <span className="mr-auto">
        {editing ? "正在编辑原稿。保存后可打开新稿。" : "项目出现了另一份稿件，当前编辑仍保留在原稿。"}
      </span>
      {!editing ? (
        <button
          type="button"
          className="rounded-control border border-border bg-surface px-2 py-1 text-xs"
          onClick={() => setEditing(true)}
        >
          继续编辑原稿
        </button>
      ) : null}
      <button
        type="button"
        disabled={disabled}
        onClick={accept}
        className="rounded-control border border-border bg-surface px-2 py-1 text-xs disabled:opacity-50"
      >
        {dirty ? "放弃修改并打开新稿" : "打开新稿"}
      </button>
    </div>
  );
}
