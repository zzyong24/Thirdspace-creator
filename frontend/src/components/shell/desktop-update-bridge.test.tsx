import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { beginForegroundActivity, resetForegroundActivitiesForTest } from "@/lib/foreground-activity";
import { requestDesktopUpdate, type DesktopUpdateStatus } from "@/lib/desktop-update-client";
import { DesktopUpdateBridge } from "./desktop-update-bridge";

const mock = vi.hoisted(() => ({
  invoke: vi.fn(), listen: vi.fn(), desktop: vi.fn(), downloadUrl: vi.fn(), events: new Map<string, (e: {payload: unknown}) => void>(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mock.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: mock.listen }));
vi.mock("@/lib/desktop-updater", () => ({
  getAppVersion: async () => "1.0.0", isDesktopRuntimeClient: mock.desktop,
  get PACKAGE_DOWNLOAD_URL() {return mock.downloadUrl();}, checkLatestVersion: vi.fn(),
}));

let status: DesktopUpdateStatus;
function actions() { return mock.invoke.mock.calls.map(call => call[1]); }
async function emit(event: string, payload: unknown = event === "desktop-update-exit-request" ? 1 : 2) {
  await act(async () => { mock.events.get(event)!({ payload }); });
}
async function mountBridge() {
  const mounted = render(<StrictMode><div data-slot="sidebar-identity-footer" /><DesktopUpdateBridge /></StrictMode>);
  await waitFor(() => expect(actions()).toContainEqual({ action: "check", automatic: true }));
  return mounted;
}
beforeEach(() => {
  vi.resetAllMocks();
  mock.events.clear();
  mock.desktop.mockReturnValue(true);
  mock.downloadUrl.mockReturnValue("https://brand.example.org/download");
  status = {
    phase: "ready", mode: "auto", revision: 5, version: "2.0.0", installOnExit: false,
    message: null, notes: "改善导出速度", incremental: true, downloadedBytes: 2048,
    totalBytes: 2048, fullBytes: 16384, canResume: false,
  };
  mock.invoke.mockImplementation(async (_, args) => {
    if (args.action === "install") status = { ...status, phase: "installing", revision: status.revision + 1 };
    if (args.action === "cancelExit") status = { ...status, phase: "ready", revision: status.revision + 1 };
    return status;
  });
  mock.listen.mockImplementation(async (key, listener) => {
    mock.events.set(key, listener);
    return () => mock.events.delete(key);
  });
});
afterEach(() => { cleanup(); resetForegroundActivitiesForTest(); });

it("严格模式只启动一次检查，自动下载就绪后仅提醒，不重启；卸载解除所有监听", async () => {
  const mounted = await mountBridge();
  expect(actions()).toEqual([{action: "status"}, {action: "check", automatic: true}]);
  const entry = await screen.findByRole("button", {name: /更新已就绪/});
  expect(entry.closest('[data-slot="sidebar-identity-footer"]')).not.toBeNull();
  fireEvent.click(entry);
  expect(await screen.findByText("改善导出速度")).toBeVisible();
  fireEvent.click(screen.getByRole("button", {name: "稍后提醒"}));
  await waitFor(() => expect(screen.queryByRole("button", {name: /更新已就绪/})).toBeNull());
  expect(actions().some(command => command.action === "install")).toBe(false);
  mounted.unmount();
  expect(mock.events.size).toBe(0);
});

it("Web 不注册桌面事件，不显示全局入口", async () => {
  mock.desktop.mockReturnValue(false);
  const {container} = render(<DesktopUpdateBridge />);
  await act(async () => {});
  expect(mock.invoke).not.toHaveBeenCalled();
  expect(mock.listen).not.toHaveBeenCalled();
  expect(container).toBeEmptyDOMElement();
});

it("预约后退出先核实当前工作区，进入安装前再次核实，期间出现的新草稿会取消", async () => {
  status.installOnExit = true;
  await mountBridge();
  await emit("desktop-update-exit-request");
  expect(actions().at(-1)).toEqual({action: "install", requestId:1});
  expect(await screen.findByText(/正在准备安装/)).toBeVisible();
  beginForegroundActivity("脚本有未保存的修改");
  await emit("desktop-update-install-request");
  expect(actions().at(-1)).toEqual({action: "cancelExit", requestId:2});
  expect(actions().some(command => command.action === "confirmInstall")).toBe(false);
});

it("预约退出时保护未保存草稿，收到不对应安装意图的确认事件也不放行", async () => {
  status.installOnExit = true;
  await mountBridge();
  const finish = beginForegroundActivity("AI 编导正在生成回复");
  await emit("desktop-update-exit-request");
  expect(actions().at(-1)).toEqual({action: "cancelExit", requestId:1});
  finish();
  await emit("desktop-update-install-request");
  expect(actions().some(command => command.action === "confirmInstall")).toBe(false);
  expect(actions().some(command => command.action === "install")).toBe(false);
});

it("预约退出被未保存内容拦下时弹窗说明本次没有退出，关闭后不再遮挡", async () => {
  status.installOnExit = true;
  await mountBridge();
  const finish = beginForegroundActivity("脚本有未保存的修改");
  await emit("desktop-update-exit-request");
  expect(actions().at(-1)).toEqual({action: "cancelExit", requestId:1});
  expect(await screen.findByText("这次没有退出")).toBeVisible();
  expect(screen.getByText("脚本有未保存的修改，请先处理后再重启。")).toBeVisible();
  fireEvent.click(screen.getByRole("button", {name: "知道了"}));
  await waitFor(() => expect(screen.queryByText("这次没有退出")).toBeNull());
  finish();
});

it("用户明确重启后只确认一次，忙碌时不会安装", async () => {
  await mountBridge();
  const finish = beginForegroundActivity("正在导出日报");
  await act(async () => { await requestDesktopUpdate("install"); });
  expect(actions().some(command => command.action === "install")).toBe(false);
  finish();
  await act(async () => { await requestDesktopUpdate("install"); });
  await emit("desktop-update-install-request");
  await emit("desktop-update-install-request");
  expect(actions().filter(c => c.action === "confirmInstall")).toHaveLength(1);
  expect(actions().at(-1)).toEqual({action: "confirmInstall", requestId:2});
});

it("用户可以取消正在准备的更新，延迟到达的确认请求不能重启应用", async () => {
  await mountBridge();
  await act(async () => { await requestDesktopUpdate("install"); });
  fireEvent.click(await screen.findByRole("button", {name: "取消本次重启"}));
  await waitFor(() => expect(actions().at(-1)).toEqual({action: "cancelExit"}));
  await emit("desktop-update-install-request");
  expect(actions().some(command => command.action === "confirmInstall")).toBe(false);
});

it("重试不会关闭更新详情，用户能在同一处看到检查结果", async () => {
  status = {...status, phase:"error", version:null, notes:null, message:"暂时无法检查"};
  await mountBridge();
  fireEvent.click(await screen.findByRole("button", {name:/更新失败/}));
  expect(await screen.findByText("暂时无法检查")).toBeVisible();
  status = {...status, phase:"checking", message:null, revision:6};
  fireEvent.click(screen.getByRole("button", {name:"重新检查"}));
  expect(await screen.findByText("检查中…")).toBeVisible();
  await emit("desktop-update-state", {...status, phase:"current", revision:7});
  expect(await screen.findByText("已是最新版。")).toBeVisible();
});

it("重复退出事件不会在同一次准备中二次安装或撤销用户请求", async () => {
  status.installOnExit = true;
  await mountBridge();
  await emit("desktop-update-exit-request");
  await emit("desktop-update-exit-request");
  expect(actions().filter(command => command.action === "install")).toHaveLength(1);
  expect(actions().some(command => command.action === "cancelExit")).toBe(false);
});

it("安装准备弹层能用 Esc 取消，取消期间即使桌面连接断开也不会锁住窗口", async () => {
  await mountBridge();
  await act(async () => { await requestDesktopUpdate("install"); });
  const modal = await screen.findByRole("dialog");
  mock.invoke.mockRejectedValueOnce(new Error("IPC link closed"));
  fireEvent.keyDown(modal, {key:"Escape", code:"Escape"});
  await waitFor(() => expect(actions().at(-1)).toEqual({action:"cancelExit"}));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await emit("desktop-update-install-request");
  expect(actions().some(command => command.action === "confirmInstall")).toBe(false);
});

it("预约回执只携带本次宿主请求编号，缺失编号或迟到的旧通知不能获准安装", async () => {
  status.installOnExit=true;
  await mountBridge();
  await emit("desktop-update-exit-request",null);
  expect(actions().some(e=>e.action==="install")).toBe(false);
  await emit("desktop-update-exit-request",41);
  expect(actions().at(-1)).toEqual({action:"install",requestId:41});
  await emit("desktop-update-install-request",39);
  expect(actions().some(e=>e.action==="confirmInstall")).toBe(false);
  await emit("desktop-update-install-request",42);
  expect(actions().at(-1)).toEqual({action:"confirmInstall",requestId:42});
});

it("本地服务或回滚未确认时只显示恢复说明和可信下载页，不能继续安装", async () => {
  await mountBridge();
  await emit("desktop-update-state", {...status, phase:"repair", revision:22, message:"本地服务未能安全退出。"});
  expect(await screen.findByText("本地服务未能安全退出。")).toBeVisible();
  expect(screen.getByRole("link", {name:"获取完整安装包"})).toHaveAttribute("href", "https://brand.example.org/download");
  expect(screen.queryByRole("button", {name:/重启并更新|退出时安装/})).toBeNull();
  expect(actions().some(command => command.action === "install")).toBe(false);
});

it("没有内置下载链接的渠道显示原渠道提示，不留下空链接", async () => {
  mock.downloadUrl.mockReturnValue(null);
  await mountBridge();
  await emit("desktop-update-state", {...status, phase:"repair", revision:22, message:"回退未能完成。"});
  expect(await screen.findByText("请联系原安装包提供方获取完整安装包。")).toBeVisible();
  expect(document.querySelector("a")).toBeNull();
});
