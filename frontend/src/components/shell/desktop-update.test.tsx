import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { beginForegroundActivity } from "@/lib/foreground-activity";
import type { UpdateStatus } from "@/lib/native-update";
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
  bridge.listen.mockReset().mockImplementation(async (_: string, fn: typeof notify) => {
    notify = fn;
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
  fireEvent.click(screen.getByRole("button", { name: "稍后" }));
  expect(screen.queryByText("稍后")).toBeNull();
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
    await waitFor(() => expect(bridge.listen).toHaveBeenCalledTimes(1));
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
  fireEvent.click(screen.getByText("稍后"));
  fireEvent.click(screen.getByRole("button", { name: "安装并重启" }));
  expect(await screen.findByText("还有任务正在执行，请稍后再安装。")).toBeVisible();
  expect(bridge.invoke.mock.calls.map((call) => call[1])).toEqual(
    ["interactive", "disable", "download", "install"].map((action) => ({ action })),
  );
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
