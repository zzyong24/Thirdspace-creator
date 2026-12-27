"use client";

import * as React from "react";
import { CHAT_MODEL_RETRY_PAUSED, isCodexTurnStopCode } from "@creatoros/contract/provider-error-detail";
import { taskRuntimeStatus } from "@/lib/ai-task-runtime";
import { client } from "@/lib/contract-client";
import { conversationStorageOwner } from "./conversation-persistence";
import { detectTaskNotifications, mergeTaskNotifications, type TaskNotification } from "./task-notifications";

type WireTask = Awaited<ReturnType<typeof client.getTask>>;
const TASK_FEED_POLL_MS = 8_000;
const MAX_FAILED_READS = 3;
const BUSINESS_ACTIVE = new Set(["queued", "running", "awaiting_confirmation"]);
const EXECUTION_ACTIVE = new Set([
  "queued", "running", "retry_wait", "pause_requested", "cancel_requested",
  "paused", "waiting_user", "unknown_result",
]);

// SEMANTIC_BOUNDARY_ALLOW: 巡航任务由自动化页承载，聊天回合由当前对话承载。
function isCreativeTask(task: WireTask) {
  return !task.taskType.startsWith("scheduled.") && task.inputData?.kind !== "chat.run";
}

function shouldPoll(task: WireTask) {
  return task.executionTaskId
    ? EXECUTION_ACTIVE.has(taskRuntimeStatus(task))
    : BUSINESS_ACTIVE.has(task.status);
}

async function readTasks(): Promise<readonly WireTask[]> {
  // list 与 get 的单行契约相同，list 客户端的类型未体现 isList 的数组包装。
  const rows = await client.listAITasks({
    params: undefined, query: { page: 1, pageSize: 24 }, body: undefined,
  });
  return (rows ?? []) as unknown as readonly WireTask[];
}

// 已有任务列表按时间倒序。每条原始消息只认最新一次执行，防止已修正的任务复活旧错误。
export function chatTurnReceipts(rows: readonly WireTask[]) {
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

export type TurnReceipt = ReturnType<typeof chatTurnReceipts>[number];

function sameReceipts(a: TurnReceipt[], b: TurnReceipt[]) {
  return a.length === b.length && a.every((row, i) => {
    const next = b[i]!;
    return row.conversationId === next.conversationId && row.sourceId === next.sourceId &&
      row.taskId === next.taskId && row.businessId === next.businessId &&
      row.status === next.status && row.code === next.code && row.observe === next.observe;
  });
}

type FeedView = {
  recent: TurnReceipt[];
  checked?: TurnReceipt;
  notifications: readonly TaskNotification[];
};
const EMPTY: FeedView = { recent: [], notifications: [] };

function nextView(
  previous: FeedView, recent: TurnReceipt[], creative: readonly WireTask[], incoming: TaskNotification[],
): FeedView {
  // 一页之外单独核对过的原任务要留到同消息的新回执出现，或切换历史会话。
  const checked = previous.checked && !recent.some(row => row.sourceId === previous.checked?.sourceId)
    ? previous.checked : undefined;
  const remaining = previous.notifications.filter(item => {
    if (!item.executionTaskId) return true;
    const current = creative.find(task => task.id === item.taskId);
    return !current || taskRuntimeStatus(current) === item.status;
  });
  const notifications = incoming.length ? mergeTaskNotifications(remaining, incoming)
    : remaining.length === previous.notifications.length ? previous.notifications : remaining;
  if (notifications === previous.notifications && checked === previous.checked &&
      sameReceipts(previous.recent, recent)) return previous;
  return { recent, checked, notifications };
}

/** 每次进入账号组建立独立的通知快照。普通轮询跳过慢读，主动刷新等待其后的合并读取。 */
export function useCopilotTaskFeed(scope: { readonly owner: string | null }, streaming: boolean) {
  const [state, setState] = React.useState({ scope, view: EMPTY });
  const view = state.scope === scope ? state.view : EMPTY;
  const recentChatTurns = React.useRef<Promise<TurnReceipt[]> | null>(null);
  const reader = React.useRef<{
    scope: typeof scope;
    refresh: () => Promise<void>;
    view?: FeedView;
    failedReads: number;
  } | null>(null);

  // 在派发前比较。即使 setState 回调返回原值，第一次相同轮询仍可能提交一次长对话。
  const update = React.useCallback((change: (previous: FeedView) => FeedView) => {
    const active = reader.current;
    if (active?.scope !== scope) return;
    const next = change(active.view ?? EMPTY);
    if (next === active.view) return;
    active.view = next;
    setState({ scope, view: next });
  }, [scope]);

  React.useEffect(() => {
    let mounted = true;
    let snapshot = new Map<string, string>();
    let seeded = false;
    let timer: ReturnType<typeof setInterval> | undefined;
    let pending: Promise<void> | undefined;
    let queued = false;
    const current = () => mounted && conversationStorageOwner() === scope.owner;

    function setPolling(enabled: boolean) {
      if (enabled && timer === undefined) {
        timer = setInterval(() => { if (!pending) void refresh(); }, TASK_FEED_POLL_MS);
      } else if (!enabled && timer !== undefined) {
        clearInterval(timer);
        timer = undefined;
      }
    }

    async function run() {
      do {
        queued = false;
        const feed = readTasks();
        // 历史恢复只共享轻量回执，不能让已完成的 Promise 长期持有全部任务正文。
        const turns = feed.then(chatTurnReceipts, () => []);
        recentChatTurns.current = turns;
        try {
          const [rows, recent] = await Promise.all([feed, turns]);
          if (!current()) break;
          const creative = rows.filter(isCreativeTask);
          const { notifications, nextSnapshot } = detectTaskNotifications(snapshot, creative, seeded);
          snapshot = nextSnapshot;
          seeded = true;
          active.failedReads = 0;
          setPolling(creative.some(shouldPoll));
          update(prev => nextView(prev, recent, creative, notifications));
        } catch {
          if (!current()) break;
          // 失败不撤销当前已核实的操作。只让已有的观察计时器继续，连续失败后等待主动刷新。
          if (++active.failedReads >= MAX_FAILED_READS) setPolling(false);
        }
      } while (queued && current());
      pending = undefined;
    }

    function refresh() {
      if (!current()) return Promise.resolve();
      if (pending) queued = true;
      else pending = run();
      return pending;
    }

    const active = { scope, refresh, failedReads: 0 };
    reader.current = active;
    void refresh();
    return () => {
      mounted = false;
      setPolling(false);
      recentChatTurns.current = null;
      reader.current = null;
    };
  }, [scope, update]);

  const refreshRecentTasks = React.useCallback(() => {
    const current = reader.current;
    if (current?.scope === scope) return current.refresh();
  }, [scope]);

  const previous = React.useRef({ scope, streaming });
  React.useEffect(() => {
    if (previous.current.scope === scope && previous.current.streaming && !streaming) void refreshRecentTasks();
    previous.current = { scope, streaming };
  }, [scope, streaming, refreshRecentTasks]);

  const rememberChecked = React.useCallback((checked?: TurnReceipt) => {
    update(prev => {
      // 旧列表只能维持当前会话。切换历史后要依新列表或定点核对，不带入旧执行权限。
      if (!checked && reader.current?.failedReads && prev.recent.length) {
        return { ...prev, recent: [], checked: undefined };
      }
      if (checked === prev.checked || (checked && prev.recent.some(row => row.sourceId === checked.sourceId))) return prev;
      return { ...prev, checked };
    });
  }, [update]);

  function dismissTaskNotification(taskId: string) {
    // 关闭仅影响可见卡片，快照保留以避免同状态重复通知。
    update(prev => ({ ...prev, notifications: prev.notifications.filter(item => item.taskId !== taskId) }));
  }

  return {
    turnIndex: view, recentChatTurns, rememberChecked,
    taskNotifications: view.notifications, dismissTaskNotification, refreshRecentTasks,
  };
}
