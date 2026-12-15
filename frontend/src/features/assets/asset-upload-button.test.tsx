import { desktopUpdateBlocker } from "@/lib/desktop-update-guard";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AssetUploadButton } from "./asset-upload-button";

const client = vi.hoisted(() => ({ createUpload: vi.fn(), completeUpload: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({refresh: vi.fn()}) }));
vi.mock("@/lib/creation-workspace-scope", () => ({
  useCreationScope: () => ({}),
  useCreationWorkspace: () => ({ capture: () => ({ client, assertCurrent() {} }) }),
}));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("素材上传离开页面后仍拦更新，失败立即释放", async () => {
  const pending = Promise.withResolvers<Response>();
  client.createUpload.mockResolvedValueOnce({uploadId:"id", uploadUrl:"https://upload.invalid"});
  vi.stubGlobal("fetch", vi.fn(() => pending.promise));
  const view = render(<AssetUploadButton />);
  expect(desktopUpdateBlocker()).toBeNull();
  fireEvent.change(view.container.querySelector("input")!, {
    target: {files: [new File(["video"], "video.mp4", {type:"video/mp4"})]},
  });
  await waitFor(() => expect(fetch).toHaveBeenCalledOnce());
  view.unmount();
  const during = desktopUpdateBlocker();
  await act(async () => pending.reject(Error("上传中断")));
  await waitFor(() => expect(desktopUpdateBlocker()).toBeNull());
  expect(during).toContain("上传");
  expect(client.completeUpload).not.toHaveBeenCalled();
});
