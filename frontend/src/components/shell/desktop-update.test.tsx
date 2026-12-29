import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { beginForegroundActivity } from "@/lib/foreground-activity";
import type { UpdateStatus } from "@/lib/native-update";
import { updateDownloadUrl } from "@/lib/native-update";
import { LICENSE_DECISION_EVENT } from "@/lib/shell-license";
import { DesktopUpdateControls } from "@/features/settings/desktop-update-controls";
import { DesktopUpdateProvider, DesktopReady, useDesktopUpdate } from "./desktop-update";

const bridge = vi.hoisted(() => ({ invoke: vi.fn(), listen: vi.fn(), unlisten: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: bridge.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: bridge.listen }));
const initial: UpdateStatus = {
  enabled: true,
  supported: true,
  phase: "idle",
  version: null,
  downloaded: 0,
  total: 0,
  message: null,
};
let notify: (event: { payload: UpdateStatus }) => void;
function Settings() {
  const updates = useDesktopUpdate();
  if (!updates) return <span>手动下载</span>;
  return <button onClick={() => void updates.act("install")}>{updates.status.phase}</button>;
}
function mount(ready = true) {
  return render(
    <DesktopUpdateProvider>
      {ready && <DesktopReady />}
      <Settings />
    </DesktopUpdateProvider>,
  );
}

beforeEach(() => {
  vi.stubGlobal("__TAURI_INTERNALS__", {});
  bridge.invoke.mockReset().mockResolvedValue(initial);
  bridge.listen.mockReset().mockImplementation(async (name: string, fn: typeof notify) => {
    if (name === "creatoros://desktop-update") notify = fn;
    return bridge.unlisten;
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("实际页面挂载之前不报告就绪，挂载后可稍后安装，卸载时释放监听", async () => {
  const host = mount(false);
  expect(bridge.invoke).not.toHaveBeenCalled();
  host.rerender(
    <DesktopUpdateProvider>
      <DesktopReady />
      <Settings />
    </DesktopUpdateProvider>,
  );
  await screen.findByText("idle");
  expect(bridge.invoke).toHaveBeenCalledWith("desktop_update", { action: "interactive" });
  act(() => notify({ payload: { ...initial, phase: "ready", version: "1.2.1" } }));
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "稍后提醒" })); });
  expect(screen.queryByText("稍后提醒")).toBeNull();
  expect(bridge.invoke).not.toHaveBeenCalledWith("desktop_update", { action: "install" });
  host.unmount();
  expect(bridge.unlisten).toHaveBeenCalled();
});
it("关闭自动更新后，网络恢复和页面切回都不触发下载", async () => {
  bridge.invoke.mockResolvedValue({ ...initial, enabled: false });
  mount();
  await screen.findByText("idle");
  fireEvent(window, new Event("online"));
  fireEvent(document, new Event("visibilitychange"));
  expect(bridge.invoke.mock.calls.map((c) => c[1].action)).toEqual(["interactive"]);
});
it("旧壳不支持协议时保留原人工入口", async () => {
  bridge.invoke.mockRejectedValueOnce(new Error("unknown command"));
  mount();
  await waitFor(() => expect(bridge.invoke).toHaveBeenCalledTimes(1));
  expect(screen.getByText("手动下载")).toBeVisible();
});
it.each(["脚本有未保存的修改", "脚本正在保存", "AI 编导正在生成回复"])(
  "前台任务完成前不重启，%s",
  async (activity) => {
    bridge.invoke.mockResolvedValue({ ...initial, phase: "ready", version: "1.2.1" });
    mount();
    const install = await screen.findByRole("button", { name: "安装并重启" });
    await waitFor(() => expect(bridge.listen).toHaveBeenCalledWith("creatoros://desktop-update", expect.any(Function)));
    const end = beginForegroundActivity(activity);
    try {
      fireEvent.click(install);
      expect(bridge.invoke).not.toHaveBeenCalledWith("desktop_update", { action: "install" });
      expect(screen.getByText(new RegExp(activity))).toBeVisible();
    } finally {
      end();
    }
    fireEvent.click(install);
    await waitFor(() =>
      expect(bridge.invoke).toHaveBeenCalledWith("desktop_update", { action: "install" }),
    );
  },
);

it("编辑中拦截重启，保存后只提交一次安装请求", async () => {
  bridge.invoke.mockResolvedValue({ ...initial, phase: "ready", version: "1.2.1" });
  mount();
  await screen.findByText("ready");
  window.addEventListener("beforeunload", (e) => e.preventDefault(), { once: true });
  fireEvent.click(screen.getByText("ready"));
  expect(bridge.invoke).toHaveBeenCalledTimes(1);
  bridge.invoke.mockImplementationOnce(() => new Promise(() => {}));
  fireEvent.click(screen.getByText("ready"));
  fireEvent.click(screen.getByText("ready"));
  await waitFor(() => expect(bridge.invoke).toHaveBeenCalledTimes(2));
  expect(bridge.invoke).toHaveBeenLastCalledWith("desktop_update", { action: "install" });
});
it("运行中接收实际进度，网络唤醒不重复触发检查", async () => {
  bridge.invoke.mockResolvedValueOnce(initial).mockImplementationOnce(() => new Promise(() => {}));
  mount();
  await screen.findByText("idle");
  fireEvent(window, new Event("online"));
  fireEvent(window, new Event("online"));
  await waitFor(() => expect(bridge.invoke).toHaveBeenCalledTimes(2));
  act(() => notify({ payload: { ...initial, phase: "downloading", downloaded: 99, total: 112 } }));
  expect(screen.getByText("downloading")).toBeVisible();
});

it("重新启用立即检查一次，不需要再切出窗口", async () => {
  function Toggle() {
    const controls = useDesktopUpdate();
    return controls && <button onClick={() => void controls.act("enable")}>启用</button>;
  }
  bridge.invoke.mockResolvedValueOnce({ ...initial, enabled: false });
  render(
    <DesktopUpdateProvider>
      <DesktopReady />
      <Toggle />
    </DesktopUpdateProvider>,
  );
  fireEvent.click(await screen.findByText("启用"));
  await waitFor(() =>
    expect(bridge.invoke.mock.calls.map((c) => c[1].action)).toEqual([
      "interactive",
      "enable",
      "automatic",
    ]),
  );
});

it("安装确认期间隔离编辑区，选择稍后后释放", async () => {
  const ready = { ...initial, phase: "ready" as const, version: "1.2.1" };
  let resolve: (status: UpdateStatus) => void = () => {};
  bridge.invoke.mockResolvedValueOnce(ready).mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  mount();
  fireEvent.click(await screen.findByText("ready"));
  expect(await screen.findByText("正在准备安装，请稍候…")).toBeInTheDocument();
  await act(async () => resolve(ready));
  expect(screen.queryByText("正在准备安装，请稍候…")).toBeNull();
  expect(screen.getByText("ready")).toBeVisible();
});

it("离开页面后才返回的订阅立即释放，过期回调不影响新的工作台", async () => {
  const stale = vi.fn();
  let finish!: (stop: () => void) => void;
  let oldEvent!: typeof notify;
  bridge.listen.mockImplementationOnce(async (_: string, fn: typeof notify) => {
    oldEvent = fn;
    return new Promise<() => void>((resolve) => {
      finish = resolve;
    });
  });
  const old = mount();
  await screen.findByText("idle");
  old.unmount();
  mount();
  await screen.findByText("idle");
  await act(async () => finish(stale));
  expect(stale).toHaveBeenCalledTimes(1);
  act(() => oldEvent({ payload: { ...initial, phase: "ready", version: "1.2.1" } }));
  expect(screen.queryByText("安装并重启")).toBeNull();
});

it("设置里能关掉自动检查、手动下载、读到进度，且只能在校验通过后安装", async () => {
  const offer = { ...initial, phase: "available", version: "1.2.1", total: 120 };
  const disabled = { ...offer, enabled: false };
  const ready = { ...disabled, phase: "ready", downloaded: 120 };
  let complete!: (status: typeof ready) => void;
  bridge.invoke
    .mockResolvedValueOnce(offer)
    .mockResolvedValueOnce(disabled)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    )
    .mockResolvedValueOnce({ ...ready, reminder: { version: "1.2.1", untilMs: Date.now() + sixHours } })
    .mockResolvedValueOnce({ ...ready, message: "还有任务正在执行，请稍后再安装。" });
  render(
    <DesktopUpdateProvider>
      <DesktopReady />
      <DesktopUpdateControls />
    </DesktopUpdateProvider>,
  );
  const toggle = await screen.findByRole("switch", { name: "自动检查并下载更新" });
  expect(toggle).toBeChecked();
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle).not.toBeChecked());
  fireEvent.click(screen.getByRole("button", { name: "下载更新" }));
  await waitFor(() => expect(bridge.invoke).toHaveBeenCalledTimes(3));
  act(() => notify({ payload: { ...disabled, phase: "downloading", downloaded: 60 } }));
  expect(screen.getByRole("progressbar", { name: "下载进度" })).toHaveAttribute("value", "60");
  expect(screen.queryByText("安装并重启")).toBeNull();
  act(() => notify({ payload: { ...disabled, phase: "verifying", downloaded: 120 } }));
  expect(screen.queryByText("安装并重启")).toBeNull();
  await act(async () => complete(ready));
  await act(async () => { fireEvent.click(screen.getByText("稍后提醒")); });
  expect(bridge.invoke).toHaveBeenCalledTimes(4);
  fireEvent.click(screen.getByRole("button", { name: "安装并重启" }));
  expect(await screen.findByText("还有任务正在执行，请稍后再安装。")).toBeVisible();
  expect(bridge.invoke.mock.calls.map((call) => call[1])).toEqual(
    ["interactive", "disable", "download", { remindLater: ready.version }, "install"].map(
      (action) => ({ action }),
    ),
  );
});

const sixHours = 6 * 60 * 60 * 1000;
const manual = {
  ...initial,
  phase: "manual" as const,
  version: "1.3.2",
  notes: "改进传输速度\n<a href='https://example.org/'>下载</a>",
};
const announcement = () => within(screen.getByRole("complementary", { name: "软件更新" }));
const withoutAnnouncement = () =>
  expect(screen.queryByRole("complementary", { name: "软件更新" })).toBeNull();

it.each(["首次检查期间", "首次检查之后"])("%s才通过授权，也能及时发现新版", async (when) => {
  vi.useFakeTimers();
  let finish!: () => void;
  bridge.invoke.mockResolvedValueOnce(initial)
    .mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve(initial); }))
    .mockResolvedValue(manual);
  const host = await act(async () => mount());
  const decide = bridge.listen.mock.calls.find(([name]) => name === LICENSE_DECISION_EVENT)?.[1];
  expect(decide).toBeTypeOf("function");
  const valid = { licensed: true, revoked: false, updatesBlocked: false };
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  if (when === "首次检查之后") await act(async () => finish());
  for (const denied of [{ licensed: false }, { revoked: true }, { updatesBlocked: true }]) {
    await act(async () => { decide({ payload: { ...valid, ...denied } }); });
  }
  expect(bridge.invoke).toHaveBeenCalledTimes(2);
  await act(async () => {
    decide({ payload: valid });
    if (when === "首次检查期间") finish();
  });
  expect(announcement().getByRole("link")).toBeVisible();
  await act(async () => { decide({ payload: valid }); });
  host.unmount();
  await act(async () => { decide({ payload: valid }); });
  expect(bridge.invoke.mock.calls.map((c) => c[1].action)).toEqual([
    "interactive", "automatic", "automatic",
  ]);
});

it("重开后延后到期仍在手动检查冷却期，按剩余时间补查，避免再等六小时", async () => {
  vi.useFakeTimers();
  const reminder = { version: manual.version, untilMs: Date.now() + 60_000 };
  bridge.invoke.mockResolvedValueOnce({ ...initial, reminder })
    .mockResolvedValueOnce({ ...initial, checkAfterMs: 117_000 })
    .mockResolvedValueOnce({ ...initial, checkAfterMs: 60_000 })
    .mockResolvedValue(manual);
  await act(async () => { mount(); });
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  withoutAnnouncement();
  await act(async () => { await vi.advanceTimersByTimeAsync(59_999); });
  withoutAnnouncement();
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(announcement().getByRole("link")).toBeVisible();
  expect(bridge.invoke.mock.calls.map((c) => c[1].action)).toEqual([
    "interactive", "automatic", "automatic", "automatic",
  ]);
});

it("持续打开工作台时，第二次检查等到原生检查的六小时冷却结束", async () => {
  vi.useFakeTimers();
  let checked = 0;
  bridge.invoke.mockImplementation(async (_command, { action }) => {
    if (action !== "automatic") return initial;
    if (checked) return Date.now() - checked >= sixHours ? manual : initial;
    // 原生侧拿到锁后才会记下本次检查时间。
    await new Promise((resolve) => setTimeout(resolve, 120));
    checked = Date.now();
    return initial;
  });
  const host = await act(async () => mount());
  await act(async () => { await vi.advanceTimersByTimeAsync(3000 + 120 + sixHours - 1); });
  withoutAnnouncement();
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(announcement().getByRole("link")).toBeVisible();
  expect(bridge.invoke.mock.calls.map((c) => c[1].action)).toEqual([
    "interactive", "automatic", "automatic",
  ]);
  host.unmount();
  await vi.advanceTimersByTimeAsync(sixHours);
  expect(bridge.invoke).toHaveBeenCalledTimes(3);
});

it("未提供平台制品时主动展示手动入口，只能跟随固定下载页，说明仅作文本", async () => {
  bridge.invoke.mockResolvedValueOnce(manual);
  mount();
  await screen.findByText("manual");
  const card = announcement();
  expect(card.getByText(/1\.3\.2/)).toBeVisible();
  const link = card.getByRole("link", { name: "前往下载页" });
  expect(link).toHaveAttribute("href", "https://buy.aitongban.cloud/creatoros/#download");
  expect(link).toHaveAttribute("rel", "noopener noreferrer");
  fireEvent.click(card.getByText("查看更新内容"));
  expect(card.getByText(/<a href=/)).toBeVisible();
  expect(card.getAllByRole("link")).toHaveLength(1);
  expect(card.queryByText("安装并重启")).toBeNull();
  expect(bridge.invoke).toHaveBeenCalledTimes(1);
});

it("不替渠道重写下载地址，无可用入口不借用官网", () => {
  expect(updateDownloadUrl("https://a.example/download", "https://b.example")).toBe(
    "https://a.example/download",
  );
  expect(updateDownloadUrl(null, "https://b.example/download")).toBe("https://b.example/download");
  expect(updateDownloadUrl(null)).toBeNull();
});

it("手动检查发现匹配制品可立即更新，下载或校验中不提前安装", async () => {
  const available = { ...manual, phase: "available" as const, notes: null };
  bridge.invoke.mockResolvedValueOnce(available).mockImplementationOnce(() => new Promise(() => {}));
  mount();
  await screen.findByText("available");
  expect(announcement().queryByText("查看更新内容")).toBeNull();
  fireEvent.click(announcement().getByRole("button", { name: "立即更新" }));
  await waitFor(() => expect(bridge.invoke).toHaveBeenLastCalledWith("desktop_update", { action: "download" }));
  act(() => notify({ payload: { ...available, phase: "downloading", downloaded: 7, total: 10 } }));
  expect(announcement().getByRole("progressbar")).toHaveAttribute("value", "7");
  act(() => notify({ payload: { ...available, phase: "verifying" } }));
  expect(announcement().getByText(/校验/)).toBeVisible();
  expect(announcement().queryByText("安装并重启")).toBeNull();
  act(() => notify({ payload: { ...available, phase: "ready" } }));
  expect(announcement().getByRole("button", { name: "安装并重启" })).toBeVisible();
});

it("自动下载刚开始就显示，延后不等待传输，迟到的回执不覆盖就绪或另一版", async () => {
  let reply!: (s: UpdateStatus) => void;
  const start = { ...manual, phase: "downloading" as const, total: 200 };
  bridge.invoke.mockResolvedValueOnce(initial)
    .mockImplementationOnce(() => new Promise(() => {}))
    .mockImplementationOnce(() => new Promise((resolve) => { reply = resolve; }));
  mount();
  await screen.findByText("idle");
  fireEvent(window, new Event("online"));
  await waitFor(() => expect(bridge.invoke).toHaveBeenCalledTimes(2));
  act(() => notify({ payload: start }));
  expect(announcement().getByRole("progressbar")).toHaveAttribute("value", "0");
  fireEvent.click(announcement().getByText("稍后提醒"));
  await waitFor(() => expect(bridge.invoke).toHaveBeenLastCalledWith("desktop_update", {
    action: { remindLater: "1.3.2" },
  }));
  act(() => notify({ payload: { ...start, phase: "ready" } }));
  withoutAnnouncement();
  await act(async () => reply(start));
  expect(screen.getByText("ready")).toBeVisible();
  withoutAnnouncement();
  act(() => notify({ payload: { ...manual, version: "1.3.3" } }));
  expect(announcement().getByText(/1\.3\.3/)).toBeVisible();
  expect(bridge.invoke).toHaveBeenCalledTimes(3);
});

it("恢复已延后的同版提醒，到期后只恢复提示，不重新下载安装", async () => {
  vi.useFakeTimers();
  const reminder = { version: manual.version, untilMs: Date.now() + sixHours };
  const ready = { ...manual, phase: "ready" as const, reminder };
  bridge.invoke.mockResolvedValue(ready);
  await act(async () => { mount(); });
  expect(screen.getByText("ready")).toBeVisible();
  withoutAnnouncement();
  await act(async () => { await vi.advanceTimersByTimeAsync(sixHours - 1); });
  withoutAnnouncement();
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(announcement().getByText("安装并重启")).toBeVisible();
  expect(bridge.invoke.mock.calls.every((call) =>
    ["interactive", "automatic"].includes(call[1].action))).toBe(true);
});

it("重开时没有缓存制品，延后到期能触发已有自动检查", async () => {
  vi.useFakeTimers();
  const reminder = { version: manual.version, untilMs: Date.now() + 300_000 };
  bridge.invoke.mockResolvedValueOnce({ ...initial, reminder })
    .mockResolvedValueOnce(initial).mockResolvedValueOnce(manual);
  await act(async () => { mount(); });
  await act(async () => { await vi.advanceTimersByTimeAsync(299_999); });
  withoutAnnouncement();
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(announcement().getByRole("link")).toBeVisible();
  expect(bridge.invoke.mock.calls.map((c) => c[1].action)).toEqual([
    "interactive", "automatic", "automatic",
  ]);
});

it("不把无新版、回退和没有版本号的错误当成新版本，下载失败可主动重查", async () => {
  mount();
  await screen.findByText("idle");
  for (const phase of ["current", "installed", "rolledBack", "error"] as const) {
    act(() => notify({ payload: { ...initial, phase, version: phase === "error" ? null : "1.3.2" } }));
    withoutAnnouncement();
  }
  act(() => notify({ payload: { ...manual, phase: "error", message: "下载中断" } }));
  expect(announcement().getByText("下载中断")).toBeVisible();
  fireEvent.click(announcement().getByText("重新检查"));
  await waitFor(() => expect(bridge.invoke).toHaveBeenLastCalledWith("desktop_update", { action: "check" }));
});

it("失败和回退不冒充安装成功，重新启动回执才展示成功", async () => {
  bridge.invoke.mockResolvedValueOnce({ ...initial, phase: "error" });
  render(
    <DesktopUpdateProvider>
      <DesktopReady />
      <DesktopUpdateControls />
    </DesktopUpdateProvider>,
  );
  expect(await screen.findByText("本次更新未完成。")).toBeVisible();
  act(() => notify({ payload: { ...initial, phase: "rolledBack", version: "1.3.1" } }));
  expect(screen.getByText(/已恢复原版本/)).toBeVisible();
  expect(screen.queryByText(/已更新至/)).toBeNull();
  act(() => notify({ payload: { ...initial, phase: "installed", version: "1.3.2" } }));
  expect(screen.getByText("已更新至 1.3.2。")).toBeVisible();
});
