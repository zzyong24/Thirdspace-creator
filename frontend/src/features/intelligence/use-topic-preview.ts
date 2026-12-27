"use client";
import * as React from "react";
import type { RadarApi, RadarItemDetail } from "./intelligence-workbench-types";
import { operationKey } from "./radar-operation-key";
import { isTopicTaskPending, isTopicTaskPolling, topicTaskAttention, topicTaskStatus } from "./topic-task-state";

type PendingPreviewAttempt = {
  itemId: string;
  sourceSnapshotId: string;
  positioningVersionId?: string;
  idempotencyKey: string;
  baselineTransforms: Record<string, string>;
};

const inMemoryPreviewAttempts = new Map<string, PendingPreviewAttempt>();

function availablePreviewStorages(): Storage[] {
  const storages: Storage[] = [];
  try {
    storages.push(window.localStorage);
  } catch {
    // Private browsing can deny access before a storage method is called.
  }
  try {
    storages.push(window.sessionStorage);
  } catch {
    // Memory remains the last resort for this mounted session.
  }
  return storages;
}

function previewAttemptStorageKey(itemId: string, sourceSnapshotId: string) {
  return `creatoros:radar-topic-preview:v1:${itemId}:${sourceSnapshotId}`;
}

function readPreviewAttempt(storageKey: string): PendingPreviewAttempt | null {
  for (const storage of availablePreviewStorages()) {
    try {
      const stored = storage.getItem(storageKey);
      if (!stored) continue;
      const parsed = JSON.parse(stored) as PendingPreviewAttempt;
      if (parsed.idempotencyKey && parsed.sourceSnapshotId) {
        inMemoryPreviewAttempts.set(storageKey, parsed);
        return parsed;
      }
    } catch {
      // Try the other browser storage before falling back to the current session.
    }
  }
  return inMemoryPreviewAttempts.get(storageKey) ?? null;
}

function writePreviewAttempt(
  storageKey: string,
  attempt: PendingPreviewAttempt,
): boolean {
  inMemoryPreviewAttempts.set(storageKey, attempt);
  const serialized = JSON.stringify(attempt);
  for (const storage of availablePreviewStorages()) {
    try {
      storage.setItem(storageKey, serialized);
      return true;
    } catch {
      // Try the other browser storage before refusing an unrecoverable request.
    }
  }
  inMemoryPreviewAttempts.delete(storageKey);
  return false;
}

function clearPreviewAttempt(storageKey: string, idempotencyKey: string) {
  const current = readPreviewAttempt(storageKey);
  if (current?.idempotencyKey !== idempotencyKey) return;
  inMemoryPreviewAttempts.delete(storageKey);
  for (const storage of availablePreviewStorages()) {
    try {
      storage.removeItem(storageKey);
    } catch {
      // The in-memory copy is still cleared; no newer attempt is removed.
    }
  }
}

function transformSignature(transform: RadarItemDetail["transforms"][number]) {
  return JSON.stringify([
    transform.status,
    transform.taskStatus ?? null,
    transform.taskRuntimeStatus ?? null,
    transform.executionTaskId ?? null,
  ]);
}

function acceptedPreviewTransform(detail: RadarItemDetail, attempt: PendingPreviewAttempt) {
  if (detail.item.id !== attempt.itemId) return undefined;
  // SEMANTIC_BOUNDARY_ALLOW: 请求身份匹配只用于幂等恢复，不判断创作内容。
  return detail.transforms.find(transform =>
    transform.idempotencyKey === attempt.idempotencyKey &&
    transform.sourceSnapshotId === attempt.sourceSnapshotId,
  );
}

function isRewriteOnlySnapshot(
  snapshot: RadarItemDetail["transforms"][number]["outputSnapshot"],
) {
  return snapshot?.generationMode === "rewrite_only" ||
    snapshot?.adaptedDraft?.generationMode === "rewrite_only";
}

function topicPreviewPollDelayMs(attempt: number): number {
  return Math.min(400 + attempt * 100, 2_500);
}

type Transform = RadarItemDetail["transforms"][number];

function hasPreview(transform: Transform) {
  const snapshot = transform.outputSnapshot;
  if (!snapshot) return false;
  const progress = snapshot.generationProgress;
  if (progress?.rewriteDraft?.status === "completed" || progress?.draft?.status === "completed") return true;
  if (!isRewriteOnlySnapshot(snapshot)) return !progress && Boolean(snapshot.title?.trim());
  const status = topicTaskStatus(transform);
  return Boolean(snapshot.adaptedDraft?.contentText?.trim() && !isTopicTaskPending(status) && !topicTaskAttention(status));
}

const RESELECT_NOTICE = "暂时无法读取这次任务，已保留原有内容。请重新选择这条作品查看最新结果。";
const PREVIEW_READY = "改写稿已生成，可以直接编辑和复制；采纳为选题是可选操作。";
const MAX_CONSECUTIVE_READ_FAILURES = 3;

function usePreviewReconciliation(detail: RadarItemDetail | null) {
  const itemId = detail?.item.id;
  const snapshotId = detail?.snapshots[0]?.id;
  const key = itemId && snapshotId ? previewAttemptStorageKey(itemId, snapshotId) : null;

  // 只在选中作品或存储变化时恢复请求，避免每轮详情回查都同步解析浏览器存储。
  const subscribe = React.useCallback((notify: () => void) => {
    if (!key) return () => {};
    const restore = (event: StorageEvent) => {
      if (event.key !== null && event.key !== key) return;
      inMemoryPreviewAttempts.delete(key);
      readPreviewAttempt(key);
      notify();
    };
    readPreviewAttempt(key);
    window.addEventListener("storage", restore);
    return () => window.removeEventListener("storage", restore);
  }, [key]);
  const attempt = React.useSyncExternalStore(
    subscribe,
    () => key ? inMemoryPreviewAttempts.get(key) : undefined,
    () => undefined,
  );
  const accepted = detail && attempt && acceptedPreviewTransform(detail, attempt);
  React.useEffect(() => {
    if (accepted && key && attempt) clearPreviewAttempt(key, attempt.idempotencyKey);
  }, [accepted, key, attempt]);
  return Boolean(attempt && !accepted);
}

function terminalNotice(transform: Transform) {
  const status = topicTaskStatus(transform);
  const attention = topicTaskAttention(status);
  if (attention) return transform.taskErrorMessage?.trim() || attention;
  if (hasPreview(transform)) return PREVIEW_READY;
  if (isTopicTaskPolling(status)) return null;
  return status === "succeeded"
    ? "任务已完成，但未返回预览。请重新选择这条作品查看最新结果。"
    : RESELECT_NOTICE;
}

type PreviewProps = {
  api: RadarApi;
  detail: RadarItemDetail | null;
  detailSelection: number | null;
  positioningVersionId: string | null;
  setDetail: React.Dispatch<React.SetStateAction<RadarItemDetail | null>>;
  setNotice: React.Dispatch<React.SetStateAction<string | null>>;
  setBusy: React.Dispatch<React.SetStateAction<boolean>>;
  activeDetailItemId: React.MutableRefObject<string | null>;
};

export function useTopicPreview({
  api, detail, detailSelection, positioningVersionId, setDetail, setNotice, setBusy, activeDetailItemId,
}: PreviewProps) {
  const [topicGenerating, setTopicGenerating] = React.useState(false);
  const previewNeedsReconciliation = usePreviewReconciliation(detail);
  const topicGenerationInFlight = React.useRef(false);
  const generation = React.useRef(0);
  const latest = React.useRef(detail);
  const waitingForSelection = React.useRef<{ itemId?: string; selection: number } | null>(null);
  const requestedTransform = React.useRef<string | null>(null);
  const observer = React.useRef<{ key: string; timer?: number } | null>(null);

  const stopObservation = React.useCallback(() => {
    const timer = observer.current?.timer;
    if (timer !== undefined) window.clearTimeout(timer);
    observer.current = null;
  }, []);

  const releaseGeneration = React.useCallback(() => {
    if (!topicGenerationInFlight.current) return;
    topicGenerationInFlight.current = false;
    setTopicGenerating(false);
    setBusy(false);
  }, [setBusy]);

  const invalidateGeneration = React.useCallback(() => {
    generation.current++;
    releaseGeneration();
  }, [releaseGeneration]);
  const resetObservation = React.useCallback(() => {
    requestedTransform.current = null;
    stopObservation();
  }, [stopObservation]);

  // 新生成绑定当前快照，历史回查绑定转换自身的快照和执行编号。
  const snapshotId = detail?.snapshots[0]?.id;
  React.useLayoutEffect(() => invalidateGeneration, [api, detail?.item.id, snapshotId, invalidateGeneration]);
  React.useLayoutEffect(() => resetObservation, [api, detail?.item.id, resetObservation]);

  function resetTopicPreview() {
    // 读取期间仍显示原文。连续点击或后台刷新都不能冒充一次成功的选择。
    if (detailSelection !== null) {
      waitingForSelection.current = { itemId: detail?.item.id, selection: detailSelection };
    }
    invalidateGeneration();
    resetObservation();
  }

  React.useLayoutEffect(() => {
    latest.current = detail;
    const waiting = waitingForSelection.current;
    if (detailSelection === null) return;
    if (waiting && waiting.selection === detailSelection && waiting.itemId === detail?.item.id) return;
    waitingForSelection.current = null;
    if (!detail) return;
    const itemId = detail.item.id;
    const requested = requestedTransform.current;
    const target = (requested && detail.transforms.find(t => t.id === requested)) || detail.transforms[0];
    const explicit = target?.id === requested;
    // 启动回执可能只携带旧稿，因此手动开始后仍需读一次正式详情。
    const firstRead = explicit && !observer.current;
    if (!target || (!firstRead && !isTopicTaskPolling(topicTaskStatus(target))) || (!explicit && hasPreview(target))) {
      requestedTransform.current = null;
      stopObservation();
      return;
    }

    // 同一任务更新状态时复用原观察，包括达到读取上限后的暂停；只有重选或换任务才重新启动。
    const key = JSON.stringify([itemId, target.id, target.executionTaskId, target.sourceSnapshotId]);
    if (observer.current?.key === key) return;
    stopObservation();
    const owner: NonNullable<typeof observer.current> = { key };
    observer.current = owner;
    let attempt = 0;
    let failures = 0;
    const active = () => observer.current === owner && activeDetailItemId.current === itemId;
    const schedule = () => {
      owner.timer = window.setTimeout(read, topicPreviewPollDelayMs(attempt++));
    };
    async function read() {
      owner.timer = undefined;
      if (!active()) return;
      const before = latest.current;
      let refreshed: RadarItemDetail;
      try {
        refreshed = await api.getItem(itemId);
      } catch {
        if (!active()) return;
        if (++failures < MAX_CONSECUTIVE_READ_FAILURES) schedule();
        else setNotice("连续三次未能读取任务进度，已暂停自动更新。请重新选择这条作品继续查看。");
        return;
      }
      if (!active()) return;
      if (before !== latest.current) {
        // 逐字稿刷新等操作已接纳新详情，不能用较早发出的请求覆盖它。
        schedule();
        return;
      }
      const transform = refreshed.transforms.find(t => t.id === target.id);
      if (refreshed.item.id !== itemId || !transform) {
        setNotice(RESELECT_NOTICE);
        return;
      }
      failures = 0;
      const notice = terminalNotice(transform);
      if (notice) requestedTransform.current = null;
      // 读取到空结果时保留同一转换已有的稿件；终态判断只用本次真实回执。
      const saved = before?.transforms.find(t => t.id === transform.id)?.outputSnapshot;
      const next = !transform.outputSnapshot && saved ? {
        ...refreshed,
        transforms: refreshed.transforms.map(t => t === transform ? { ...t, outputSnapshot: saved } : t),
      } : refreshed;
      setDetail(current => current === before ? next : current);

      if (notice) {
        setNotice(notice);
      } else {
        const progress = transform.outputSnapshot?.generationProgress;
        if (progress?.topic?.status === "completed") setNotice("选题已生成，正在生成本账号改写初稿。");
        else if (progress?.decomposition?.status === "completed") setNotice("逐字稿已拆解，正在生成选题和改写策略。");
        schedule();
      }
    }
    // 严格模式可能立即卸载并重挂组件，首读也要检查观察者是否仍有效。
    void Promise.resolve().then(read);
  }, [api, detail, detailSelection, activeDetailItemId, setDetail, setNotice, stopObservation]);

  const previewTopic = React.useCallback(async () => {
    const sourceSnapshotId = detail?.snapshots[0]?.id;
    if (!detail || !sourceSnapshotId || latest.current !== detail || activeDetailItemId.current !== detail.item.id) return;
    if (topicGenerationInFlight.current) {
      setNotice("改写稿正在生成，无需重复点击。");
      return;
    }
    const itemId = detail.item.id;
    const token = ++generation.current;
    const current = () => token === generation.current && activeDetailItemId.current === itemId;
    topicGenerationInFlight.current = true;
    setBusy(true);
    setTopicGenerating(true);
    setNotice(null);

    const storageKey = previewAttemptStorageKey(itemId, sourceSnapshotId);
    async function reconcile(attempt: PendingPreviewAttempt) {
      const before = latest.current;
      let refreshed: RadarItemDetail;
      try {
        refreshed = await api.getItem(itemId);
      } catch {
        return before === latest.current ? "unconfirmed" : "stale";
      }
      if (!current() || latest.current !== before) return "stale";
      if (refreshed.item.id !== itemId) {
        setNotice(RESELECT_NOTICE);
        return "stale";
      }
      const accepted = acceptedPreviewTransform(refreshed, attempt);
      setDetail(previous => previous === before ? refreshed : previous);
      if (!accepted) return "unconfirmed";
      clearPreviewAttempt(storageKey, attempt.idempotencyKey);
      const notice = terminalNotice(accepted);
      requestedTransform.current = notice ? null : accepted.id;
      stopObservation();
      setNotice(notice ?? "已找到原生成任务，正在继续读取结果。请勿重复发起。");
      return "accepted";
    }

    try {
      let attempt = readPreviewAttempt(storageKey);
      if (attempt) {
        if (attempt.itemId !== itemId || attempt.sourceSnapshotId !== sourceSnapshotId) {
          setNotice("保存的请求与当前作品不匹配，未发送生成请求。请重新选择这条作品核对。");
          return;
        }
        // 用户主动核对时先找原任务。读取跨越了重选，即使失败也不能再提交。
        if (await reconcile(attempt) !== "unconfirmed" || !current()) return;
      } else {
        attempt = {
          itemId,
          sourceSnapshotId,
          ...(positioningVersionId ? { positioningVersionId } : {}),
          idempotencyKey: operationKey("topic-preview"),
          baselineTransforms: Object.fromEntries(
            detail.transforms.map((transform) => [transform.id, transformSignature(transform)]),
          ),
        };
        if (!writePreviewAttempt(storageKey, attempt)) {
          setNotice("无法保存本次请求编号，请检查浏览器存储权限后再试。未发送生成请求。");
          return;
        }
      }

      let started;
      try {
        started = await api.previewTopic({
          itemId: attempt.itemId,
          sourceSnapshotId: attempt.sourceSnapshotId,
          ...(attempt.positioningVersionId ? { positioningVersionId: attempt.positioningVersionId } : {}),
          idempotencyKey: attempt.idempotencyKey,
        });
      } catch {
        if (!current()) return;
        if (await reconcile(attempt) !== "unconfirmed" || !current()) return;
        setNotice("改写稿请求结果暂未确认。本次请求已保留；再次核对时会沿用同一请求，不会新建重复任务。");
        return;
      }
      if (!current()) return;
      clearPreviewAttempt(storageKey, attempt.idempotencyKey);
      stopObservation();
      requestedTransform.current = started.transform.id;
      const reusableOutputSnapshot =
        (started.transform.outputSnapshot as Transform["outputSnapshot"]) ??
        detail.transforms.find(
          (transform) => transform.id === started.transform.id,
        )?.outputSnapshot ??
        detail.transforms.find((transform) => transform.outputSnapshot !== null)
          ?.outputSnapshot ??
        null;
      const pendingTransform: Transform = {
        id: started.transform.id,
        idempotencyKey: attempt.idempotencyKey,
        sourceSnapshotId: attempt.sourceSnapshotId,
        status: started.transform.status,
        taskStatus: started.task.status as Transform["taskStatus"],
        taskRuntimeStatus: started.task.runtimeStatus,
        executionTaskId: started.task.id,
        taskErrorCode: null,
        taskErrorMessage: null,
        // 重试只替换执行状态；后端会复用检查点，前端也不能在等待期间
        // 把已经生成的拆解、选题或改写初稿清空。
        outputSnapshot: reusableOutputSnapshot,
        targetTopicId: started.transform.targetTopicId,
      };
      setDetail((current) =>
        current?.item.id === detail.item.id
          ? {
              ...current,
              transforms: [
                pendingTransform,
                ...current.transforms.filter(
                  (transform) => transform.id !== pendingTransform.id,
                ),
              ],
            }
          : current,
      );
      setNotice(
        reusableOutputSnapshot
          ? "已保留现有内容，正在生成新的改写稿。"
          : attempt.positioningVersionId
            ? "正在生成改写稿，完成后可直接编辑和复制。"
            : "正在生成通用改写稿（未应用账号定位），完成后可直接编辑和复制。",
      );
    } finally {
      if (generation.current === token) releaseGeneration();
    }
  }, [api, detail, positioningVersionId, setDetail, setNotice, setBusy, activeDetailItemId, releaseGeneration, stopObservation]);

  return { topicGenerating, previewTopic, previewNeedsReconciliation, resetTopicPreview };
}
