import * as React from "react";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IntelligenceWorkbench } from "./intelligence-workbench";
import { useTopicPreview } from "./use-topic-preview";
import type { RadarApi, RadarItemDetail } from "./intelligence-workbench-types";
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
afterEach(() => { cleanup(); localStorage.clear(); sessionStorage.clear(); });
let seq = 0;
function fixture() {
  const id = `t1017-hook-${++seq}`;
  const detail = { item: { id }, snapshots: [{ id: `${id}-snapshot` }], transforms: [{ id: `${id}-old`, sourceSnapshotId: `${id}-snapshot`, idempotencyKey: "old-request", status: "candidate", taskStatus: "failed", outputSnapshot: null, targetTopicId: null }] } as RadarItemDetail;
  const completed = { ...detail, transforms: [{ id: `${id}-new`, sourceSnapshotId: `${id}-snapshot`, idempotencyKey: "assigned-later", status: "candidate" as const, taskStatus: "succeeded" as const, outputSnapshot: { generationMode: "rewrite_only" as const, adaptedDraft: { generationMode: "rewrite_only" as const, contentText: "纯文本正文", sourceSnapshotId: `${id}-snapshot`, generatedFromTranscriptHash: "hash", personalizationStatus: "not_applied" as const, templateVersion: "v3" } }, targetTopicId: null }] };
  const api = { previewTopic: vi.fn(), getItem: vi.fn() } as unknown as RadarApi;
  const storageKey = `creatoros:radar-topic-preview:v1:${id}:${id}-snapshot`;
  const mount = (initial = detail) => renderHook(() => {
    const [current, setDetail] = React.useState<RadarItemDetail | null>(initial);
    const [notice, setNotice] = React.useState<string | null>(null);
    const [busy, setBusy] = React.useState(false);
    const activeDetailItemId = React.useRef<string | null>(initial.item.id);
    const hook = useTopicPreview({ api, detail: current, detailSelection: 0, positioningVersionId: null, setDetail, setNotice, setBusy, activeDetailItemId });
    return { ...hook, current, setDetail, notice, busy, activeDetailItemId };
  });
  return { detail, completed, api, storageKey, mount };
}
it("[T-1017] 旧任务变化不能清理未知请求键，重开页面仍复用原请求且无定位ID", async () => {
  const f = fixture();
  const changedOld = { ...f.detail, transforms: f.detail.transforms.map(t => ({ ...t, taskStatus: "succeeded" as const })) };
  vi.mocked(f.api.getItem).mockResolvedValue(changedOld);
  vi.mocked(f.api.previewTopic).mockImplementationOnce(async input => {
    expect(JSON.parse(localStorage.getItem(f.storageKey)!).idempotencyKey).toBe(input.idempotencyKey);
    expect(input).not.toHaveProperty("positioningVersionId");
    throw new Error("response lost");
  });
  const first = f.mount();
  await act(async () => { await first.result.current.previewTopic(); });
  const key = vi.mocked(f.api.previewTopic).mock.calls[0]![0].idempotencyKey;
  expect(first.result.current.previewNeedsReconciliation).toBe(true);
  expect(JSON.parse(localStorage.getItem(f.storageKey)!).idempotencyKey).toBe(key);
  first.unmount();
  const second = f.mount(changedOld);
  f.completed.transforms[0]!.idempotencyKey = key;
  vi.mocked(f.api.previewTopic).mockImplementationOnce(async input => {
    expect(input.idempotencyKey).toBe(key);
    vi.mocked(f.api.getItem).mockResolvedValue(f.completed);
    return { transform: f.completed.transforms[0]!, task: { id: "new-task", status: "succeeded" } } as Awaited<ReturnType<RadarApi["previewTopic"]>>;
  });
  await act(async () => { await second.result.current.previewTopic(); });
  await waitFor(() => expect(second.result.current.notice).toContain("改写稿已生成"));
  expect(f.api.previewTopic).toHaveBeenCalledTimes(2);
  expect(localStorage.getItem(f.storageKey)).toBeNull();
  expect(second.result.current.current?.transforms[0]?.outputSnapshot?.adaptedDraft?.contentText).toBe("纯文本正文");
});
it("[T-1017] 确认原请求已受理时只读取该任务，既有稿件不创建新调用", async () => {
  const f = fixture(), key = "persisted-key";
  localStorage.setItem(f.storageKey, JSON.stringify({ itemId: f.detail.item.id, sourceSnapshotId: f.detail.snapshots[0]!.id, idempotencyKey: key, baselineTransforms: {} }));
  f.completed.transforms[0]!.idempotencyKey = key;
  vi.mocked(f.api.getItem).mockResolvedValue(f.completed);
  const mounted = f.mount();
  await act(async () => { await mounted.result.current.previewTopic(); });
  expect(f.api.previewTopic).not.toHaveBeenCalled();
  expect(localStorage.getItem(f.storageKey)).toBeNull();
  await waitFor(() => expect(mounted.result.current.current?.transforms[0]?.id).toBe(f.completed.transforms[0]!.id));
});
it("[T-1017] 作品切换后迟到的生成响应不得覆盖当前作品，原请求键仍可恢复", async () => {
  const f = fixture(); let finish!: (value: Awaited<ReturnType<RadarApi["previewTopic"]>>) => void;
  vi.mocked(f.api.previewTopic).mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  const mounted = f.mount(); let pending!: Promise<void>;
  act(() => { pending = mounted.result.current.previewTopic(); });
  const other = { ...f.detail, item: { ...f.detail.item, id: "other-item" }, transforms: [] };
  act(() => { mounted.result.current.activeDetailItemId.current = "other-item"; mounted.result.current.setDetail(other); });
  await act(async () => { finish({ transform: f.completed.transforms[0]!, task: { id: "task", status: "succeeded" } } as Awaited<ReturnType<RadarApi["previewTopic"]>>); await pending; });
  expect(mounted.result.current.current?.item.id).toBe("other-item");
  expect(mounted.result.current.current?.transforms).toEqual([]);
  expect(localStorage.getItem(f.storageKey)).not.toBeNull();
});

type Transform = RadarItemDetail["transforms"][number];

function historyFixture() {
  const f = fixture();
  const result = (patch: Partial<Transform> = {}): RadarItemDetail => ({
    ...f.detail,
    transforms: [{ ...f.detail.transforms[0]!, taskStatus: "running", executionTaskId: "original", ...patch }],
  });
  const running = result();
  const done = result({ taskStatus: "succeeded", outputSnapshot: { title: "已完成" } });
  return { ...f, result, running, done, read: vi.mocked(f.api.getItem) };
}

function runningDetail(f: ReturnType<typeof historyFixture>): RadarItemDetail {
  return {
    ...f.running,
    item: {
      id: f.detail.item.id, type: "video", platform: "douyin", canonicalUrl: "https://www.douyin.com/video/1",
      authorName: "示例作者", title: "历史作品", summary: null, coverUrl: null, publishedAt: null,
      capturedAt: "2026-12-27T00:00:00.000Z",
    },
    snapshots: [], metrics: [], observations: [],
    transcript: { itemId: f.detail.item.id, status: "done", text: "已保存的正文", errorCode: null },
  };
}

function workbenchFixture() {
  const f = historyFixture();
  const a = runningDetail(f);
  a.snapshots = [{ id: a.transforms[0]!.sourceSnapshotId!, title: a.item.title, capturedAt: a.item.capturedAt, finalUrl: a.item.canonicalUrl }];
  const b = {
    ...a, item: { ...a.item, id: "next", title: "下一作品" },
    transcript: { ...a.transcript, itemId: "next", text: "下一作品的正文" },
    snapshots: [], transforms: [],
  };
  const page = (initialDetail: RadarItemDetail, groupId = "current") => (
    <IntelligenceWorkbench groupId={groupId} api={f.api} initialDetail={initialDetail}
      workspace={{ collections: [], sources: [], memberships: [], health: [], pendingCount: 0, blockedCount: 0 }}
      items={[a, b].map(({ item }) => ({ item, latestMetric: null, sourceCount: 1 }))} />
  );
  return { f, a, b, page };
}

const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

describe("T-1521 历史任务自动回查", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("真实工作台连续三次读取失败后停止，点击同一作品可恢复回查，不重发生成请求", async () => {
    const f = historyFixture();
    const running = runningDetail(f);
    f.read.mockRejectedValue(new Error("offline"));
    render(<IntelligenceWorkbench groupId="current" api={f.api} initialDetail={running}
      workspace={{ collections: [], sources: [], memberships: [], health: [], pendingCount: 0, blockedCount: 0 }}
      items={[{ item: running.item, latestMetric: null, sourceCount: 1 }]} />);
    await advance(60_000);
    expect(f.read).toHaveBeenCalledTimes(3);
    expect(screen.getByText(/重新选择.*作品/)).toBeVisible();
    expect(screen.getByText("已保存的正文")).toBeVisible();

    f.read.mockResolvedValueOnce({ ...running }).mockResolvedValue({ ...running, transforms: f.done.transforms });
    fireEvent.click(screen.getByRole("button", { name: /历史作品/, pressed: true }));
    await advance(0);
    await advance(60_000);
    expect(screen.getByText(/改写稿已生成/)).toBeVisible();
    expect(f.read).toHaveBeenCalledTimes(5);
    expect(f.api.previewTopic).not.toHaveBeenCalled();
  });

  it.each(["逐字稿", "列表"])("T-1526 等待乙详情时甲的%s刷新不得重启旧任务，乙不显示甲的错误", async source => {
    const { f, a, b, page } = workbenchFixture();
    const slow = Promise.withResolvers<RadarItemDetail>();
    const selecting = Promise.withResolvers<RadarItemDetail>();
    const first: RadarItemDetail = source === "逐字稿"
      ? { ...a, transcript: { ...a.transcript, status: "running", text: null } } : a;
    f.read.mockReturnValueOnce(slow.promise).mockReturnValueOnce(selecting.promise);
    if (source === "逐字稿") f.read.mockResolvedValueOnce(a);
    f.read.mockRejectedValue(new Error("offline"));
    const view = render(page(first));
    await advance(0);
    fireEvent.click(screen.getByRole("button", { name: /下一作品/ }));
    expect(f.read.mock.calls.map(([id]) => id)).toEqual([a.item.id, b.item.id]);
    if (source === "列表") view.rerender(page({ ...a }));
    await advance(2_000);
    expect(screen.getByText("已保存的正文")).toBeVisible();
    await advance(5_000);
    await act(async () => selecting.resolve(b));
    await act(async () => slow.resolve({ ...a, transforms: f.done.transforms }));
    await advance(60_000);
    expect(screen.getByText("下一作品的正文")).toBeVisible();
    expect({
      reads: f.read.mock.calls.map(([id]) => id),
      staleNotice: !!screen.queryByText(/连续三次|改写稿已生成/),
    }).toEqual({
      reads: source === "逐字稿" ? [a.item.id, b.item.id, a.item.id] : [a.item.id, b.item.id],
      staleNotice: false,
    });
    expect(f.api.previewTopic).not.toHaveBeenCalled();
  });

  it("T-1526 前插新快照后，已暂停的同一历史任务不得发起第四次读取", async () => {
    const { f, a, page } = workbenchFixture();
    f.read.mockRejectedValue(new Error("offline"));
    const view = render(page(a));
    await advance(5_000);
    expect(f.read).toHaveBeenCalledTimes(3);
    expect(screen.getByText(/连续三次/)).toBeVisible();
    const refreshed = { ...a, snapshots: [{ ...a.snapshots[0]!, id: "new" }, ...a.snapshots] };
    view.rerender(page(refreshed));
    await advance(60_000);
    expect(f.read).toHaveBeenCalledTimes(3);
    expect(screen.getByText(/连续三次/)).toBeVisible();
    f.read.mockResolvedValueOnce(refreshed).mockResolvedValue({ ...refreshed, transforms: f.done.transforms });
    fireEvent.click(screen.getByRole("button", { name: /历史作品/, pressed: true }));
    await advance(0);
    await advance(60_000);
    expect(screen.getByText(/改写稿已生成/)).toBeVisible();
    expect(f.read).toHaveBeenCalledTimes(5);
    expect(f.api.previewTopic).not.toHaveBeenCalled();
  });

  it("T-1526 乙读取失败后刷新仍保留原文和错误，明确重选同一份甲详情才能恢复", async () => {
    const { f, a, page } = workbenchFixture();
    f.read.mockRejectedValue(new Error("offline"));
    const view = render(page(a));
    await advance(5_000);
    expect(f.read).toHaveBeenCalledTimes(3);
    fireEvent.click(screen.getByRole("button", { name: /下一作品/ }));
    await advance(0);
    const refreshed = { ...a };
    view.rerender(page(refreshed));
    await advance(60_000);
    expect(f.read).toHaveBeenCalledTimes(4);
    expect(screen.getByText(/作品详情读取失败/)).toBeVisible();
    expect(screen.getByText("已保存的正文")).toBeVisible();
    f.read.mockResolvedValueOnce(refreshed).mockResolvedValue({ ...a, transforms: f.done.transforms });
    fireEvent.click(screen.getByRole("button", { name: /历史作品/, pressed: true }));
    await advance(0);
    expect(screen.getByText(/改写稿已生成/)).toBeVisible();
    expect(f.read).toHaveBeenCalledTimes(6);
    expect(f.api.previewTopic).not.toHaveBeenCalled();
  });

  it("T-1526 同一作品重选尚未完成，刷新不等于收到新的选择回执", async () => {
    const { f, a, page } = workbenchFixture();
    const pending = Promise.withResolvers<RadarItemDetail>();
    f.read.mockRejectedValue(new Error("offline"));
    const view = render(page(a));
    await advance(5_000);
    f.read.mockReturnValueOnce(pending.promise);
    fireEvent.click(screen.getByRole("button", { name: /历史作品/, pressed: true }));
    const refreshed = { ...a };
    view.rerender(page(refreshed));
    await advance(60_000);
    expect(f.read).toHaveBeenCalledTimes(4);
    f.read.mockResolvedValue({ ...a, transforms: f.done.transforms });
    await act(async () => pending.resolve(refreshed));
    await advance(0);
    expect(f.read).toHaveBeenCalledTimes(5);
    expect(screen.getByText(/改写稿已生成/)).toBeVisible();
  });

  it("T-1526 连续选择甲乙甲，旧乙回执不得改写甲，切组并卸载后停止读取", async () => {
    const { f, a, b, page } = workbenchFixture();
    const first = Promise.withResolvers<RadarItemDetail>();
    const pending = Promise.withResolvers<RadarItemDetail>();
    const last = Promise.withResolvers<RadarItemDetail>();
    f.read.mockReturnValueOnce(first.promise).mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce(a).mockReturnValueOnce(last.promise).mockResolvedValue(a);
    const view = render(page(a));
    await advance(0);
    fireEvent.click(screen.getByRole("button", { name: /下一作品/ }));
    fireEvent.click(screen.getByRole("button", { name: /历史作品/ }));
    await advance(0);
    await act(async () => pending.reject(new Error("offline")));
    await act(async () => first.resolve({ ...a, transforms: f.done.transforms }));
    expect(f.read.mock.calls.map(([id]) => id)).toEqual([a.item.id, b.item.id, a.item.id, a.item.id]);
    expect(screen.queryByText(/读取失败|改写稿已生成/)).not.toBeInTheDocument();
    view.rerender(page(b, "new-group"));
    await act(async () => last.resolve({ ...a, transforms: f.done.transforms }));
    await advance(60_000);
    expect(screen.getByText("下一作品的正文")).toBeVisible();
    expect(screen.queryByText(/读取失败|改写稿已生成/)).not.toBeInTheDocument();
    expect(f.read).toHaveBeenCalledTimes(4);
    view.rerender(page(a, "another-group"));
    await advance(0);
    expect(f.read).toHaveBeenCalledTimes(5);
    view.unmount();
    await advance(60_000);
    expect(f.read).toHaveBeenCalledTimes(5);
  });

  it("T-1526 前插快照不清零连续失败或提前读；切换执行编号仍立即查新任务", async () => {
    const f = historyFixture();
    f.read.mockRejectedValue(new Error("offline"));
    const mounted = f.mount(f.running);
    await advance(400);
    expect(f.read).toHaveBeenCalledTimes(2);
    const snapshots = [{ ...f.running.snapshots[0]!, id: "new" }, ...f.running.snapshots];
    act(() => mounted.result.current.setDetail({ ...f.running, snapshots }));
    await advance(499);
    expect(f.read).toHaveBeenCalledTimes(2);
    await advance(1);
    await advance(60_000);
    expect(f.read).toHaveBeenCalledTimes(3);
    expect(mounted.result.current.notice).toMatch(/连续三次/);
    const next = { ...f.result({ executionTaskId: "next" }), snapshots };
    f.read.mockResolvedValue({ ...f.result({ ...f.done.transforms[0], executionTaskId: "next" }), snapshots });
    act(() => mounted.result.current.setDetail(next));
    await advance(0);
    expect(f.read).toHaveBeenCalledTimes(4);
    expect(mounted.result.current.notice).toMatch(/改写稿已生成/);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("T-1526 选择乙却返回其他作品时，不展示回执或重启旧任务", async () => {
    const { f, a, page } = workbenchFixture();
    f.read.mockRejectedValue(new Error("offline"));
    render(page(a));
    await advance(5_000);
    f.read.mockResolvedValueOnce({ ...a, transcript: { ...a.transcript, text: "错误的回执" } });
    fireEvent.click(screen.getByRole("button", { name: /下一作品/ }));
    await advance(60_000);
    expect(screen.queryByText("错误的回执")).not.toBeInTheDocument();
    expect(screen.getByText("已保存的正文")).toBeVisible();
    expect(screen.getByText(/作品详情读取失败/)).toBeVisible();
    expect(f.read).toHaveBeenCalledTimes(4);
  });

  it("T-1526 同一作品重选期间服务端已交付新正文，继续回查并忽略迟到的手动读取", async () => {
    const { f, a, page } = workbenchFixture();
    const pending = Promise.withResolvers<RadarItemDetail>();
    const updated = { ...a, transcript: { ...a.transcript, text: "新正文" } };
    f.read.mockResolvedValueOnce(a).mockReturnValueOnce(pending.promise)
      .mockResolvedValue({ ...updated, transforms: f.done.transforms });
    const view = render(page(a));
    await advance(0);
    fireEvent.click(screen.getByRole("button", { name: /历史作品/, pressed: true }));
    view.rerender(page(updated));
    await advance(0);
    await act(async () => pending.reject(new Error("offline")));
    await advance(60_000);
    expect(f.read).toHaveBeenCalledTimes(3);
    expect(screen.getByText("新正文")).toBeVisible();
    expect(screen.getByText(/改写稿已生成/)).toBeVisible();
  });

  it("T-1526 前插快照不启动并发读取，迟到结果不覆盖新快照，原任务仍按节奏继续", async () => {
    const f = historyFixture();
    const pending = Promise.withResolvers<RadarItemDetail>();
    const snapshots = [{ ...f.running.snapshots[0]!, id: "new" }, ...f.running.snapshots];
    f.read.mockReturnValueOnce(pending.promise).mockResolvedValue({ ...f.done, snapshots });
    const mounted = f.mount(f.running);
    await advance(0);
    const refreshed = { ...f.running, snapshots };
    act(() => mounted.result.current.setDetail(refreshed));
    await advance(60_000);
    expect(f.read).toHaveBeenCalledOnce();
    await act(async () => pending.resolve(f.result({ taskStatus: "failed", taskErrorMessage: "旧错误" })));
    await advance(399);
    expect(f.read).toHaveBeenCalledOnce();
    expect(mounted.result.current.current).toBe(refreshed);
    expect(mounted.result.current.notice).toBeNull();
    await advance(1);
    expect(f.read).toHaveBeenCalledTimes(2);
    expect(mounted.result.current.current?.snapshots).toEqual(snapshots);
    expect(mounted.result.current.notice).toMatch(/改写稿已生成/);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("旧请求尚未结束时替换详情，原状态不回写且有效任务仍能更新", async () => {
    const f = historyFixture();
    const slow = Promise.withResolvers<RadarItemDetail>();
    f.read.mockReturnValueOnce(slow.promise).mockResolvedValue(f.done);
    const mounted = f.mount(f.running);
    await advance(0);
    const selected = { ...f.running, item: { ...f.running.item, title: "新标题" } };
    act(() => mounted.result.current.setDetail(selected));
    await act(async () => slow.resolve(f.result({ taskStatus: "failed" })));
    expect(mounted.result.current.current).toBe(selected);
    expect(mounted.result.current.notice).toBeNull();
    await advance(60_000);
    expect(mounted.result.current.current).toEqual(f.done);
    expect(f.read).toHaveBeenCalledTimes(2);
  });

  it("切换到新作品待读取时旧任务立即失效，尚未返回的信息不得写回", async () => {
    const f = historyFixture();
    const old = Promise.withResolvers<RadarItemDetail>();
    f.read.mockReturnValue(old.promise);
    const mounted = f.mount(f.running);
    await advance(0);
    act(() => mounted.result.current.resetTopicPreview());
    await act(async () => old.resolve(f.done));
    await advance(60_000);
    expect(mounted.result.current.current).toBe(f.running);
    expect(mounted.result.current.notice).toBeNull();
    expect(f.read).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("已保存正文遇到无预览终态，保留正文并明确结果未返回", async () => {
    const f = historyFixture();
    const saved = f.completed.transforms[0]!.outputSnapshot;
    f.read.mockResolvedValue(f.result({ taskStatus: "succeeded", outputSnapshot: null }));
    const mounted = f.mount(f.result({ outputSnapshot: saved }));
    await advance(60_000);
    expect(mounted.result.current.current?.transforms[0]?.outputSnapshot).toEqual(saved);
    expect(mounted.result.current.notice).toMatch(/预览/);
    expect(f.read).toHaveBeenCalledOnce();
  });

  it("进度仍连续有效时不因三次成功停止，重选立即清掉等待中的定时器", async () => {
    const f = historyFixture();
    f.read.mockResolvedValue(f.running);
    const mounted = f.mount(f.running);
    await advance(5_000);
    expect(f.read.mock.calls.length).toBeGreaterThan(3);
    expect(vi.getTimerCount()).toBe(1);
    act(() => mounted.result.current.resetTopicPreview());
    expect(vi.getTimerCount()).toBe(0);
  });

  it("三次失败后同任务的普通刷新不会悄悄重开轮询", async () => {
    const f = historyFixture();
    f.read.mockRejectedValue(new Error("offline"));
    const mounted = f.mount(f.running);
    await advance(10_000);
    act(() => mounted.result.current.setDetail(f.result({ taskStatus: "queued" })));
    await advance(10_000);
    expect(f.read).toHaveBeenCalledTimes(3);
    expect(mounted.result.current.notice).toMatch(/重新选择/);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("手动核对已返回原任务终态时直接使用结果，不重复读取或生成", async () => {
    const f = historyFixture();
    const key = "original-key";
    localStorage.setItem(f.storageKey, JSON.stringify({
      itemId: f.detail.item.id, sourceSnapshotId: f.detail.snapshots[0]!.id,
      idempotencyKey: key, baselineTransforms: {},
    }));
    f.read.mockResolvedValue(f.result({ ...f.done.transforms[0], idempotencyKey: key }));
    const mounted = f.mount();
    expect(mounted.result.current.previewNeedsReconciliation).toBe(true);
    await act(async () => { await mounted.result.current.previewTopic(); });
    await advance(60_000);
    expect(mounted.result.current.notice).toContain("改写稿已生成");
    expect(f.read).toHaveBeenCalledOnce();
    expect(f.api.previewTopic).not.toHaveBeenCalled();
    expect(localStorage.getItem(f.storageKey)).toBeNull();
    expect(mounted.result.current.previewNeedsReconciliation).toBe(false);
  });

  it("外部已确认任务暂停后取消等待，不再读取也不发起生成", async () => {
    const f = historyFixture();
    f.read.mockResolvedValue(f.running);
    const mounted = f.mount(f.running);
    await advance(0);
    act(() => mounted.result.current.setDetail(f.result({ taskStatus: "paused" })));
    expect(vi.getTimerCount()).toBe(0);
    await advance(60_000);
    expect(f.read).toHaveBeenCalledOnce();
    expect(f.api.previewTopic).not.toHaveBeenCalled();
  });

  it("用户主动继续后同一转换的执行状态可恢复，早期稿件不能冒充新任务成功", async () => {
    const f = historyFixture();
    const saved = f.completed.transforms[0]!.outputSnapshot;
    const replacement = f.result({ executionTaskId: "next" });
    const complete = f.result({ ...f.done.transforms[0], executionTaskId: "next" });
    vi.mocked(f.api.previewTopic).mockResolvedValue({
      task: { id: "next", status: "running" }, transform: replacement.transforms[0]!,
    });
    f.read.mockResolvedValueOnce(replacement).mockResolvedValue(complete);
    const mounted = f.mount(f.result({ taskStatus: "failed", outputSnapshot: saved }));
    await act(async () => { await mounted.result.current.previewTopic(); });
    expect(mounted.result.current.current?.transforms[0]?.outputSnapshot).toEqual(saved);
    expect(mounted.result.current.notice).not.toContain("改写稿已生成");
    await advance(60_000);
    expect(mounted.result.current.current?.transforms[0]?.outputSnapshot).toEqual(complete.transforms[0]?.outputSnapshot);
    expect(mounted.result.current.notice).toContain("改写稿已生成");
    expect(f.api.previewTopic).toHaveBeenCalledOnce();
    expect(f.read).toHaveBeenCalledTimes(2);
  });

  it("手动继续期间收到暂停回执，立即清理自动读取", async () => {
    const f = historyFixture();
    vi.mocked(f.api.previewTopic).mockResolvedValue({
      task: { id: "original", status: "running" }, transform: f.running.transforms[0]!,
    });
    f.read.mockResolvedValue(f.running);
    const mounted = f.mount();
    await act(async () => { await mounted.result.current.previewTopic(); });
    await advance(0);
    act(() => mounted.result.current.setDetail(f.result({ taskStatus: "paused" })));
    expect(vi.getTimerCount()).toBe(0);
    await advance(60_000);
    expect(f.read).toHaveBeenCalledOnce();
    expect(f.api.previewTopic).toHaveBeenCalledOnce();
  });

  it("同一作品换来源快照后旧生成不得改写新快照或清除原键", async () => {
    const f = historyFixture();
    const pending = Promise.withResolvers<Awaited<ReturnType<RadarApi["previewTopic"]>>>();
    vi.mocked(f.api.previewTopic).mockReturnValue(pending.promise);
    f.read.mockResolvedValue(f.done);
    const mounted = f.mount();
    let request!: Promise<void>;
    act(() => { request = mounted.result.current.previewTopic(); });
    const changed = { ...f.detail, snapshots: [{ ...f.detail.snapshots[0]!, id: "new-source" }] };
    act(() => mounted.result.current.setDetail(changed));
    await act(async () => {
      pending.resolve({ transform: f.running.transforms[0]!, task: { id: "original", status: "running" } });
      await request;
    });
    expect(mounted.result.current.current).toBe(changed);
    expect(localStorage.getItem(f.storageKey)).not.toBeNull();
    expect(f.read).not.toHaveBeenCalled();
  });

  it("错误作品的请求键不能在本次核对中被重放", async () => {
    const f = historyFixture();
    localStorage.setItem(f.storageKey, JSON.stringify({
      itemId: "foreign", sourceSnapshotId: f.detail.snapshots[0]!.id,
      idempotencyKey: "foreign-key", baselineTransforms: {},
    }));
    f.read.mockResolvedValue(f.done);
    vi.mocked(f.api.previewTopic).mockResolvedValue({
      task: { id: "original", status: "succeeded" }, transform: f.done.transforms[0]!,
    });
    const mounted = f.mount();
    await act(async () => { await mounted.result.current.previewTopic(); });
    expect(f.api.previewTopic).not.toHaveBeenCalled();
    expect(f.read).not.toHaveBeenCalled();
    expect(mounted.result.current.notice).toMatch(/不匹配/);
  });

  it("核对期间收到同一作品的更新，迟到的读取不能覆盖新内容或再次提交", async () => {
    const f = historyFixture();
    localStorage.setItem(f.storageKey, JSON.stringify({
      itemId: f.detail.item.id, sourceSnapshotId: f.detail.snapshots[0]!.id,
      idempotencyKey: "same-key", baselineTransforms: {},
    }));
    const slow = Promise.withResolvers<RadarItemDetail>();
    f.read.mockReturnValueOnce(slow.promise).mockResolvedValue(f.detail);
    vi.mocked(f.api.previewTopic).mockRejectedValue(new Error("unavailable"));
    const mounted = f.mount();
    let request!: Promise<void>;
    act(() => { request = mounted.result.current.previewTopic(); });
    act(() => mounted.result.current.setDetail(f.done));
    await act(async () => { slow.resolve(f.detail); await request; });
    expect(mounted.result.current.current).toBe(f.done);
    expect(f.api.previewTopic).not.toHaveBeenCalled();
    expect(mounted.result.current.previewNeedsReconciliation).toBe(true);
  });

  it.each([
    ["转换已移除", [], /重新选择/],
    ["任务已成功但没有预览", [{ taskStatus: "succeeded" }], /预览/],
    ["历史任务已不存在", [{ taskStatus: null, executionTaskId: null }], /重新选择/],
    ["等待授权", [{ taskRuntimeStatus: "waiting_user" }], /等待授权/],
    ["结果未知", [{ taskRuntimeStatus: "unknown_result" }], /尚未确认/],
    ["已取消", [{ taskStatus: "cancelled" }], /取消/],
  ] satisfies [string, Partial<Transform>[], RegExp][])("%s 只读取一次并保留提示", async (_, patches, notice) => {
    const f = historyFixture();
    f.read.mockResolvedValue({ ...f.running, transforms: patches.map(patch => ({ ...f.running.transforms[0]!, ...patch })) });
    const mounted = f.mount(f.running);
    await advance(60_000);
    expect(f.read).toHaveBeenCalledOnce();
    expect(mounted.result.current.notice).toMatch(notice);
    expect(f.api.previewTopic).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("有效任务按原节奏回查，读成功清零连续错误，慢响应后仍能收到首稿", async () => {
    const f = historyFixture();
    const slow = Promise.withResolvers<RadarItemDetail>();
    const offline = new Error("offline");
    f.read.mockRejectedValueOnce(offline).mockRejectedValueOnce(offline)
      .mockResolvedValueOnce(f.result({ taskRuntimeStatus: "retry_wait" }))
      .mockRejectedValueOnce(offline).mockRejectedValueOnce(offline).mockReturnValue(slow.promise);
    const mounted = f.mount(f.running);
    await advance(899);
    expect(f.read).toHaveBeenCalledTimes(2);
    await advance(1);
    expect(f.read).toHaveBeenCalledTimes(3);
    await advance(150_000);
    expect(f.read).toHaveBeenCalledTimes(6);
    await act(async () => slow.resolve(f.done));
    expect(mounted.result.current.notice).toContain("改写稿已生成");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("持续运行 60 秒共 34 次串行请求，只在打开时查存储，卸载立即清除计时器", async () => {
    const f = historyFixture();
    f.read.mockImplementation(async () => f.result());
    const prototypes = new Set<Storage>([Object.getPrototypeOf(localStorage), Object.getPrototypeOf(sessionStorage)]);
    const storage = Array.from(prototypes, prototype => vi.spyOn(prototype, "getItem"));
    try {
      const mounted = f.mount(f.running);
      // 分段推进，让 React 在两次读取间提交详情，避免批处理隐藏重复的存储读取。
      await advance(0);
      for (let ms = 0; ms < 60_000; ms += 250) await advance(250);
      expect(f.read).toHaveBeenCalledTimes(34);
      expect(vi.getTimerCount()).toBe(1);
      mounted.unmount();
      expect(vi.getTimerCount()).toBe(0);
      const calls = storage.flatMap(spy => spy.mock.calls);
      expect(calls.filter(([key]) => key === f.storageKey)).toHaveLength(2);
    } finally {
      for (const spy of storage) spy.mockRestore();
    }
  });

  it("切回同 ID 后旧读取不能覆盖已完成结果或提示", async () => {
    const f = historyFixture();
    const old = Promise.withResolvers<RadarItemDetail>();
    f.read.mockReturnValueOnce(old.promise);
    const mounted = f.mount(f.running);
    await advance(0);
    function select(detail: RadarItemDetail) {
      mounted.result.current.resetTopicPreview();
      mounted.result.current.activeDetailItemId.current = detail.item.id;
      mounted.result.current.setDetail(detail);
    }
    act(() => select(fixture().detail));
    act(() => select(f.done));
    await act(async () => old.resolve(f.result({ taskStatus: "failed", taskErrorMessage: "旧失败" })));
    expect(mounted.result.current.current).toBe(f.done);
    expect(mounted.result.current.notice).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("错误作品的详情不落入当前视图，也不泄露消息", async () => {
    const f = historyFixture();
    const foreign = f.result({ taskStatus: "failed", taskErrorMessage: "不属于当前作品" });
    f.read.mockResolvedValue({ ...foreign, item: { ...foreign.item, id: "another" } });
    const mounted = f.mount(f.running);
    await advance(60_000);
    expect(mounted.result.current.current).toBe(f.running);
    expect(mounted.result.current.notice ?? "").not.toContain("不属于当前作品");
    expect(f.read).toHaveBeenCalledOnce();
  });

  it("同一作品换执行任务后旧回执不能覆盖新结果", async () => {
    const f = historyFixture();
    const old = Promise.withResolvers<RadarItemDetail>();
    const updated = f.result({ executionTaskId: "next" });
    const finished = f.result({ ...f.done.transforms[0], executionTaskId: "next" });
    f.read.mockReturnValueOnce(old.promise).mockResolvedValue(finished);
    const mounted = f.mount(f.running);
    await advance(0);
    await act(async () => mounted.result.current.setDetail(updated));
    await act(async () => old.resolve(f.result({ taskStatus: "failed" })));
    await advance(60_000);
    expect(mounted.result.current.current).toEqual(finished);
    expect(mounted.result.current.notice).toContain("改写稿已生成");
    expect(f.read).toHaveBeenCalledTimes(2);
  });

  it("同作品重选后迟到的生成回执保留原键，不触发旧读取", async () => {
    const f = historyFixture();
    const old = Promise.withResolvers<Awaited<ReturnType<RadarApi["previewTopic"]>>>();
    f.read.mockResolvedValue(f.done);
    vi.mocked(f.api.previewTopic).mockReturnValue(old.promise);
    const mounted = f.mount();
    let pending!: Promise<void>;
    act(() => { pending = mounted.result.current.previewTopic(); });
    act(() => { mounted.result.current.resetTopicPreview(); mounted.result.current.setDetail(f.done); });
    await act(async () => {
      old.resolve({ transform: f.completed.transforms[0]!, task: { id: "old", status: "succeeded" } });
      await pending;
    });
    expect(mounted.result.current.current).toBe(f.done);
    expect(localStorage.getItem(f.storageKey)).not.toBeNull();
    expect(f.read).not.toHaveBeenCalled();
    expect(mounted.result.current.busy).toBe(false);
  });

  it("重选后迟到的原请求核对报错不能重发生成", async () => {
    const f = historyFixture();
    localStorage.setItem(f.storageKey, JSON.stringify({
      itemId: f.detail.item.id, sourceSnapshotId: f.detail.snapshots[0]!.id,
      idempotencyKey: "known-key", baselineTransforms: {},
    }));
    const old = Promise.withResolvers<RadarItemDetail>();
    f.read.mockReturnValueOnce(old.promise).mockResolvedValue(f.done);
    const mounted = f.mount();
    let pending!: Promise<void>;
    act(() => { pending = mounted.result.current.previewTopic(); });
    act(() => { mounted.result.current.resetTopicPreview(); mounted.result.current.setDetail(f.done); });
    await act(async () => { old.reject(new Error("offline")); await pending; });
    expect(f.api.previewTopic).not.toHaveBeenCalled();
    expect(localStorage.getItem(f.storageKey)).not.toBeNull();
  });
});
