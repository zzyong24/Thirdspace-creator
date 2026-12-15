import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { DesktopUpdateStatus } from "@/lib/desktop-update-client";
import { DesktopUpdateCard } from "./desktop-update-card";

const shell = vi.hoisted(() => ({ invoke: vi.fn(), listen: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({invoke: shell.invoke}));
vi.mock("@tauri-apps/api/event", () => ({listen: shell.listen}));
vi.mock("@/lib/desktop-updater", () => ({
  getAppVersion: async () => "1.0.0", isDesktopRuntimeClient: () => true,
  PACKAGE_DOWNLOAD_URL: "https://brand.example.com/download", checkLatestVersion: vi.fn(),
}));
let status: DesktopUpdateStatus;
let emit: (e: {payload: DesktopUpdateStatus}) => void;
beforeEach(() => {
  vi.resetAllMocks();
  status = {
    phase: "available", mode: "notify", revision: 2, version: "2.0.0", installOnExit: false,
    message: null, notes: "改善导出速度", incremental: true, downloadedBytes: 0,
    totalBytes: 2 * 1024 * 1024, fullBytes: 16 * 1024 * 1024, canResume: false,
  };
  shell.invoke.mockImplementation(async () => status);
  shell.listen.mockImplementation(async (name, handler) => {
    if (name === "desktop-update-state") emit = handler;
    return () => {};
  });
});
async function update(next: Partial<DesktopUpdateStatus>) {
  status = { ...status, ...next, revision: status.revision + 1 };
  await act(async () => emit({payload: status}));
}
async function clickAction(label: string, action: string) {
  fireEvent.click(await screen.findByRole("button", {name: label}));
  await waitFor(() => expect(shell.invoke).toHaveBeenLastCalledWith("desktop_update", {action}));
}

it("可根据真实增量字节选择下载，显示进度和暂停继续，全量回退不伪造节省", async () => {
  render(<DesktopUpdateCard />);
  expect(await screen.findByText(/增量更新/)).toBeVisible();
  expect(screen.getByText(/节省 14 MB/)).toBeVisible();
  await clickAction("下载更新", "download");
  await update({phase: "downloading", downloadedBytes: 1024 * 1024});
  expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuetext", "50%");
  expect(screen.getByText(/1 MB \/ 2 MB/)).toBeVisible();
  await clickAction("暂停", "pause");
  await update({phase: "paused"});
  await clickAction("继续下载", "download");
  await update({phase: "downloading", incremental: false, totalBytes: status.fullBytes, downloadedBytes: 0});
  expect(await screen.findByText(/完整更新/)).toBeVisible();
  expect(screen.queryByText(/节省/)).toBeNull();
  expect(screen.queryByRole("button", {name:"重启并更新"})).toBeNull();
});

it("退出时安装须主动预约，支持取消；立即重启在存在未保存画布时给出提示", async () => {
  status.phase = "ready";
  status.downloadedBytes = status.totalBytes;
  render(<DesktopUpdateCard />);
  await clickAction("退出时安装", "defer");
  await update({installOnExit: true});
  expect(screen.queryByRole("button", {name:"检查更新"})).not.toBeInTheDocument();
  await clickAction("取消预约", "cancelDefer");
  const warn = (event: BeforeUnloadEvent) => event.preventDefault();
  window.addEventListener("beforeunload", warn);
  try {
    fireEvent.click(await screen.findByRole("button", {name:"重启并更新"}));
    expect(await screen.findByText(/未保存/)).toBeVisible();
    expect(shell.invoke).not.toHaveBeenCalledWith("desktop_update", {action:"install"});
  } finally {
    window.removeEventListener("beforeunload", warn);
  }
});

it("重试遵循原生可恢复性并仅打开固定品牌下载页，不注入远程地址", async () => {
  Object.assign(status, {phase:"error", message:"下载中断", canResume:true, url:"https://invalid.example.org"});
  render(<DesktopUpdateCard />);
  expect(await screen.findByText(/下载中断/)).toBeVisible();
  expect(screen.getByRole("link", {name:/下载完整安装包/})).toHaveAttribute("href", "https://brand.example.com/download");
  await clickAction("重试下载", "download");
  await update({phase:"error", message:"检查失败", canResume:false});
  await clickAction("重新检查", "check");
  expect(document.body.innerHTML).not.toContain("invalid.example.org");
});

it("设置页挂载只取状态，改变方式后以壳返回的选择显示", async () => {
  status.phase = "idle";
  render(<DesktopUpdateCard />);
  const mode = await screen.findByRole("combobox", {name:"更新方式"});
  expect(shell.invoke).toHaveBeenCalledTimes(1);
  expect(shell.invoke).toHaveBeenLastCalledWith("desktop_update", {action:"status"});
  expect(mode).toHaveValue("notify");
  status = {...status, mode:"manual", revision:4};
  fireEvent.change(mode, {target:{value:"manual"}});
  await waitFor(() => expect(mode).toHaveValue("manual"));
  expect(shell.invoke).toHaveBeenLastCalledWith("desktop_update", {action:"setMode", mode:"manual"});
  await clickAction("检查更新", "check");
});

it.each(["ready","paused"] as const)("处于 %s 时仍可主动检查新版本", async (phase) => {
  status.phase = phase;
  render(<DesktopUpdateCard />);
  expect(await screen.findByText(phase === "ready" ? /更新已就绪/ : /下载已暂停/)).toBeVisible();
  await clickAction("检查更新", "check");
});

it("展示完成首启验证的准确版本，避免把一次启动误报为远端最新", async () => {
  status = {...status, phase:"current", version:null, message:"已更新到 1.0.0。"};
  render(<DesktopUpdateCard />);
  expect(await screen.findByText("已更新到 1.0.0。")).toBeVisible();
  expect(screen.queryByText("已是最新版。")).toBeNull();
});
