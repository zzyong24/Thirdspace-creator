import { createElement } from "react";
import { cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { beginForegroundActivity, hasForegroundActivity, resetForegroundActivitiesForTest } from "./foreground-activity";
import { beginDesktopUpdateGuard, desktopUpdateBlocker, useDesktopUpdateGuard } from "./desktop-update-guard";

import { BriefWorkbench } from "@/features/project-overview/brief-workbench";

const patchProject = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({useRouter: () => ({ refresh: vi.fn() })}));
vi.mock("@/lib/contract-client", () => ({client: {patchProject}}));

afterEach(() => {
  cleanup();
  resetForegroundActivitiesForTest();
});

it("未保存、正在保存和生成中的窗口不能重启，编辑器卸载后恢复", () => {
  const editor = renderHook((dirty) => useDesktopUpdateGuard("图文有未保存的修改", dirty), { initialProps: true });
  expect(desktopUpdateBlocker()).toContain("图文");
  expect(hasForegroundActivity()).toBe(false);
  editor.rerender(false);
  expect(desktopUpdateBlocker()).toBeNull();
  const finish = beginForegroundActivity("脚本正在保存");
  expect(desktopUpdateBlocker()).toContain("脚本正在保存");
  finish();
  editor.rerender(true);
  editor.unmount();
  expect(desktopUpdateBlocker()).toBeNull();
});

it("复用画布和视频等编辑器的退出保护，预检不会实际关闭窗口", () => {
  const hold = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
  window.addEventListener("beforeunload", hold);
  try {
    expect(desktopUpdateBlocker()).toContain("未保存");
  } finally {
    window.removeEventListener("beforeunload", hold);
  }
  expect(desktopUpdateBlocker()).toBeNull();
});


it("项目卡片存在未确认的用户改动时拦住重启，写入成功后解锁", async () => {
  patchProject.mockResolvedValue({id:"draft"});
  render(createElement(BriefWorkbench, {projectId:"draft", projectTitle:"保存测试", briefDetail:{targetPlatforms:[]}}));
  expect(desktopUpdateBlocker()).toBeNull();
  fireEvent.click(screen.getByTestId("brief-orientation-portrait"));
  expect(desktopUpdateBlocker()).toContain("未保存");
  fireEvent.click(screen.getByTestId("brief-save"));
  expect(desktopUpdateBlocker()).not.toBeNull();
  await waitFor(() => expect(desktopUpdateBlocker()).toBeNull());
  expect(patchProject).toHaveBeenCalledTimes(1);
});

it("并发同名操作各自释放，重复清理不影响其它操作或切号", () => {
  const first = beginDesktopUpdateGuard("正在打包");
  const second = beginDesktopUpdateGuard("正在打包");
  try {
    expect(hasForegroundActivity()).toBe(false);
    first();
    first();
    expect(desktopUpdateBlocker()).toContain("正在打包");
  } finally {
    second();
    first();
  }
  expect(desktopUpdateBlocker()).toBeNull();
});
