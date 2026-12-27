import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHAT_MODEL_RETRY_PAUSED } from "@creatoros/contract/provider-error-detail";
import { useCopilotTaskFeed } from "./use-copilot-task-feed";

const groupA = { owner: "group:a" };
const listTasks = vi.fn();
vi.mock("@/lib/contract-client", () => ({
  client: { listAITasks: (input: unknown) => listTasks(input) },
}));

const chat = (runtimeStatus: string, executionTaskId = "current") => ({
  id: "task-" + executionTaskId,
  taskType: "copilot.assist",
  status: "running",
  inputData: { kind: "chat.run", conversationId: "c", sourceMessageId: "source" },
  executionTaskId, runtimeStatus,
  errorCode: runtimeStatus === "waiting_user" ? CHAT_MODEL_RETRY_PAUSED : null,
});

describe("[T-1518] 会话回执与后台通知", () => {
  beforeEach(() => {
    listTasks.mockReset();
    window.localStorage.setItem("creatoros:current-group", "a");
    vi.useFakeTimers();
  });
  afterEach(() => {
    cleanup();
    window.localStorage.removeItem("creatoros:current-group");
    vi.useRealTimers();
  });

  it("上次读取失败后仍完成等待的显式刷新，轮询不追加排队读取", async () => {
    let fail!: (reason: Error) => void;
    listTasks.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }))
      .mockResolvedValue([chat("running")]);
    const { result } = renderHook(() => useCopilotTaskFeed(groupA, false));
    const first = result.current.refreshRecentTasks();
    const second = result.current.refreshRecentTasks();
    expect(first).toBeDefined();
    expect(first).toBe(second);
    await act(async () => {
      fail(new Error("连接中断"));
      await first;
      await vi.advanceTimersByTimeAsync(24_000);
    });
    expect(listTasks).toHaveBeenCalledTimes(2);
    expect(result.current.turnIndex.recent).toMatchObject([{ taskId: "current", observe: true }]);
  });

  it("最新回执覆盖同消息的旧错误，变化才替换视图，不把聊天和巡航加入后台通知轮询", async () => {
    const scheduled = { id: "s", taskType: "scheduled.watch", status: "running" };
    listTasks.mockImplementation(async () => [scheduled, chat("running"), chat("waiting_user", "old")]);
    const { result } = renderHook(() => useCopilotTaskFeed(groupA, false));
    await act(async () => { await vi.advanceTimersByTimeAsync(24_000); });
    expect(listTasks).toHaveBeenCalledTimes(1);
    const stable = result.current.turnIndex;
    expect(stable.recent).toMatchObject([{ taskId: "current", observe: true, code: undefined }]);
    await act(async () => { await result.current.refreshRecentTasks(); });
    expect(result.current.turnIndex).toBe(stable);

    listTasks.mockResolvedValue([chat("waiting_user")]);
    await act(async () => { await result.current.refreshRecentTasks(); });
    expect(result.current.turnIndex.recent).toMatchObject([{ taskId: "current", code: CHAT_MODEL_RETRY_PAUSED, observe: false }]);
    expect(result.current.taskNotifications).toEqual([]);
  });

  it("切组后旧刷新回调失效，单独核对过的回执不会与新组共享", async () => {
    listTasks.mockResolvedValue([]);
    const { result, rerender } = renderHook(owner => useCopilotTaskFeed(owner, false), {
      initialProps: groupA,
    });
    await act(async () => {});
    const old = result.current;
    const checked = {
      taskId: "outside", businessId: "task-outside", conversationId: "c", sourceId: "source",
      status: "waiting_user", code: CHAT_MODEL_RETRY_PAUSED, observe: false,
    };
    act(() => { old.rememberChecked(checked); });
    expect(result.current.turnIndex.checked).toBe(checked);
    window.localStorage.setItem("creatoros:current-group", "b");
    rerender({ owner: "group:b" });
    await act(async () => {
      await old.refreshRecentTasks();
      old.rememberChecked(checked);
    });
    expect(listTasks).toHaveBeenCalledTimes(2);
    expect(result.current.turnIndex.checked).toBeUndefined();
  });
});
