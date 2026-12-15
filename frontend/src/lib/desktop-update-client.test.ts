import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { requestDesktopUpdate, useDesktopUpdate, type DesktopUpdateStatus } from "./desktop-update-client";

const ipc = vi.hoisted(() => ({
  invoke: vi.fn(), check: vi.fn(), desktop: vi.fn(), version: vi.fn(),
  listen: vi.fn(), events: new Map<string, (event: {payload: unknown}) => void>(),
}));
vi.mock("@tauri-apps/api/core", () => ({invoke: ipc.invoke}));
vi.mock("@tauri-apps/api/event", () => ({listen: ipc.listen}));
vi.mock("./desktop-updater", () => ({
  isDesktopRuntimeClient: ipc.desktop, getAppVersion: ipc.version, checkLatestVersion: ipc.check,
}));

function status(over: Partial<DesktopUpdateStatus> = {}): DesktopUpdateStatus {
  return {
    phase: "idle", mode: "auto", revision: 0, installOnExit: false, canResume: false,
    version: null, notes: null, message: null, incremental: false,
    downloadedBytes: 0, totalBytes: 0, fullBytes: 0, ...over,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  ipc.events.clear();
  ipc.desktop.mockReturnValue(true);
  ipc.version.mockResolvedValue("1.0.0");
  ipc.invoke.mockResolvedValue(status());
  ipc.listen.mockImplementation(async (key, cb) => {
    ipc.events.set(key, cb);
    return () => ipc.events.delete(key);
  });
});
afterEach(cleanup);

it("Web 与 SSR 不发任何状态、更新或自动检查命令", async () => {
  ipc.desktop.mockReturnValue(false);
  const {result} = renderHook(() => useDesktopUpdate(true));
  await act(async () => { await requestDesktopUpdate("check"); });
  expect(result.current.desktop).toBe(false);
  expect(ipc.listen).not.toHaveBeenCalled();
  expect(ipc.invoke).not.toHaveBeenCalled();
  expect(ipc.check).not.toHaveBeenCalled();
  expect(ipc.version).not.toHaveBeenCalled();
});

it("初次读取和旧事件晚到，均不得回退新版本的进度", async () => {
  let finish!: (value: DesktopUpdateStatus) => void;
  ipc.invoke.mockImplementationOnce(() => new Promise(resolve => {finish = resolve;}));
  const {result} = renderHook(() => useDesktopUpdate());
  await waitFor(() => expect(ipc.invoke).toHaveBeenCalledWith("desktop_update", {action: "status"}));
  const latest = status({phase: "ready", revision: 9, version: "2.0.0"});
  await act(async () => {
    const emit = ipc.events.get("desktop-update-state")!;
    emit({payload: latest});
    emit({payload: status({phase: "downloading", revision: 8})});
    finish(status());
  });
  expect(result.current.status).toEqual(latest);
  expect(ipc.invoke).toHaveBeenCalledTimes(1);
});

it("设置和全局入口共享一份状态，状态命令不含安装路径和网址，切换模式以桌面回执为准", async () => {
  const card = renderHook(() => useDesktopUpdate());
  await waitFor(() => expect(card.result.current.status?.mode).toBe("auto"));
  const second = renderHook(() => useDesktopUpdate());
  ipc.invoke.mockResolvedValue(status({mode: "manual", revision: 1}));
  await act(async () => { await requestDesktopUpdate("setMode", "manual"); });
  expect(ipc.invoke).toHaveBeenLastCalledWith("desktop_update", {action: "setMode", mode: "manual"});
  expect(card.result.current.status?.mode).toBe("manual");
  expect(second.result.current.status).toEqual(card.result.current.status);
  expect(ipc.check).not.toHaveBeenCalled();
  card.unmount();
  expect(ipc.events.size).toBeGreaterThan(0);
  second.unmount();
  expect(ipc.events.size).toBe(0);
});

it("只在新清单未接通时以旧版手动检查兜底；验签失败绝不降级为可安装", async () => {
  const {result} = renderHook(() => useDesktopUpdate());
  await waitFor(() => expect(result.current.status?.phase).toBe("idle"));
  ipc.invoke.mockResolvedValueOnce(status({phase: "error", revision: 1, message: "更新包验证失败"}));
  await act(async () => { await requestDesktopUpdate("check"); });
  expect(ipc.check).not.toHaveBeenCalled();
  expect(result.current.status?.phase).toBe("error");
  ipc.invoke.mockResolvedValueOnce(status({phase: "unavailable", revision: 2}));
  ipc.check.mockResolvedValueOnce({kind: "uptodate", currentVersion: "1.0.0"});
  await act(async () => { await requestDesktopUpdate("check"); });
  expect(ipc.check).toHaveBeenCalledTimes(1);
  expect(result.current.legacy?.kind).toBe("uptodate");
});

it("保留可用的旧版手动检查，但不会对旧桥触发自动下载安装", async () => {
  ipc.invoke.mockRejectedValue(new Error("Command desktop_update not found"));
  ipc.check.mockResolvedValue({kind: "uptodate", currentVersion: "1.0.0"});
  const {result} = renderHook(() => useDesktopUpdate(true));
  await waitFor(() => expect(ipc.invoke).toHaveBeenCalledTimes(1));
  expect(ipc.check).not.toHaveBeenCalled();
  await act(async () => { await requestDesktopUpdate("check"); });
  expect(ipc.check).toHaveBeenCalledTimes(1);
  expect(result.current.legacy?.kind).toBe("uptodate");
});

it("不信任未知状态、非法字节数和未确认的安装调用", async () => {
  const {result} = renderHook(() => useDesktopUpdate());
  await waitFor(() => expect(result.current.status?.phase).toBe("idle"));
  await act(async () => {
    const emit = ipc.events.get("desktop-update-state")!;
    emit({payload: status({phase: "ready", revision: 7, totalBytes: -1})});
    emit({payload: {...status(), phase: "unknown", revision: 8}});
    await requestDesktopUpdate("install");
  });
  expect(result.current.status?.phase).toBe("idle");
  expect(ipc.invoke.mock.calls.map(call => call[1].action)).toEqual(["status"]);
});

it("主窗口卸载后才完成订阅时，立即解除旧监听并放弃自动检查", async () => {
  const cleanupListener = vi.fn();
  let finish!: () => void;
  ipc.listen.mockImplementationOnce(() => new Promise(resolve => {finish = () => resolve(cleanupListener);}));
  const {unmount} = renderHook(() => useDesktopUpdate(true));
  await waitFor(() => expect(ipc.listen).toHaveBeenCalledTimes(3));
  unmount();
  await act(async () => { finish(); });
  expect(ipc.invoke).not.toHaveBeenCalled();
  expect(cleanupListener).toHaveBeenCalledTimes(1);
});

it("下载命令晚于暂停回执完成，保留已暂停状态", async () => {
  ipc.invoke.mockResolvedValue(status({phase:"available", version:"1.1.0"}));
  const card = renderHook(() => useDesktopUpdate());
  await waitFor(() => expect(card.result.current.status?.phase).toBe("available"));
  let done!: () => void;
  const downloading = status({phase:"downloading", version:"1.1.0", revision:1});
  ipc.invoke.mockImplementationOnce(() => new Promise(resolve => {done = () => resolve(downloading);}));
  let request!: Promise<void>;
  await act(async () => { request = requestDesktopUpdate("download"); });
  const paused = {...downloading, phase:"paused", revision:2};
  ipc.invoke.mockResolvedValueOnce(paused);
  await act(async () => {
    ipc.events.get("desktop-update-state")!({payload: downloading});
    await requestDesktopUpdate("pause");
    done();
    await request;
  });
  expect(card.result.current.status).toEqual(paused);
  expect(card.result.current.busy).toBeNull();
});

it("长期开启的窗口恢复可见时提醒宿主判断间隔，下载中不抢占任务，关闭后不再触发", async () => {
  const bridge = renderHook(() => useDesktopUpdate(true));
  await waitFor(() => expect(ipc.invoke).toHaveBeenCalledTimes(2));
  await act(async () => {
    ipc.events.get("desktop-update-state")!({payload: status({phase:"available", mode:"notify", revision:2})});
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(ipc.invoke).toHaveBeenCalledTimes(3);
  expect(ipc.invoke).toHaveBeenLastCalledWith("desktop_update", {action:"check", automatic:true});
  await act(async () => {
    ipc.events.get("desktop-update-state")!({payload: status({phase:"downloading", revision:3})});
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(ipc.invoke).toHaveBeenCalledTimes(3);
  bridge.unmount();
  document.dispatchEvent(new Event("visibilitychange"));
  expect(ipc.invoke).toHaveBeenCalledTimes(3);
});

it("监听桌面状态失败时保留手动检查，不发起无法完成确认的自动更新", async () => {
  ipc.listen.mockRejectedValue(new Error("event unavailable"));
  ipc.check.mockResolvedValue({kind:"uptodate", currentVersion:"1.0.0"});
  const bridge = renderHook(() => useDesktopUpdate(true));
  await waitFor(() => expect(ipc.listen).toHaveBeenCalled());
  await act(async () => { await requestDesktopUpdate("check"); });
  expect(ipc.invoke.mock.calls.some(c => c[1].automatic)).toBe(false);
  expect(ipc.check).toHaveBeenCalledTimes(1);
  expect(bridge.result.current.status).toBeNull();
});

it("只保留显示所需的状态字段，忽略原生事件中的下载地址和本地路径", async () => {
  ipc.invoke.mockResolvedValue({...status({phase: "available"}), url:"https://invalid.example.org", localPath:"/isolated/app"});
  const card = renderHook(() => useDesktopUpdate());
  await waitFor(() => expect(card.result.current.status?.phase).toBe("available"));
  expect(card.result.current.status).toEqual(status({phase:"available"}));
});

it("新清单未接入且再次检查时桌面连接中断，仍可从原入口检查", async () => {
  ipc.invoke.mockResolvedValueOnce(status({phase: "unavailable"}));
  const card = renderHook(() => useDesktopUpdate());
  await waitFor(() => expect(card.result.current.status?.phase).toBe("unavailable"));
  ipc.invoke.mockRejectedValueOnce(new Error("IPC disconnected"));
  ipc.check.mockResolvedValue({kind:"uptodate", currentVersion:"1.0.0"});
  await act(async () => { await requestDesktopUpdate("check"); });
  expect(ipc.check).toHaveBeenCalledTimes(1);
  expect(card.result.current.legacy?.kind).toBe("uptodate");
});
