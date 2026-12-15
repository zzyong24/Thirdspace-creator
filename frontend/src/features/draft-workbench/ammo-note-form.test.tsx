import { desktopUpdateBlocker } from "@/lib/desktop-update-guard";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AmmoNoteForm } from "./ammo-note-form";

const api = vi.hoisted(() => ({ createKnowledge: vi.fn(), createMaterialLink: vi.fn() }));
vi.mock("@/lib/contract-client", () => ({ client: api }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
afterEach(cleanup);

it("记一条的未保存正文拦截更新，取消、恢复编辑和保存均同步保护", async () => {
  api.createKnowledge.mockResolvedValue({id: "note"});
  api.createMaterialLink.mockRejectedValueOnce(new Error("冲突")).mockResolvedValueOnce({});
  render(<AmmoNoteForm projectId="project" />);
  fireEvent.click(screen.getByText("记一条"));
  expect(desktopUpdateBlocker()).toBeNull();
  fireEvent.change(screen.getByLabelText("创作素材正文"), { target: { value: "不应出现在提示的私有内容" } });
  expect(desktopUpdateBlocker()).toContain("未保存");
  expect(desktopUpdateBlocker()).not.toContain("私有内容");
  fireEvent.click(screen.getByText("取消"));
  expect(desktopUpdateBlocker()).toBeNull();
  fireEvent.click(screen.getByText("记一条"));
  expect(desktopUpdateBlocker()).toContain("未保存");
  fireEvent.change(screen.getByLabelText("创作素材标题"), { target: { value: "素材" } });
  fireEvent.click(screen.getByText("保存到项目"));
  await screen.findByText("保存失败,重试");
  expect(desktopUpdateBlocker()).toContain("未保存");
  fireEvent.click(screen.getByText("保存到项目"));
  await waitFor(() => expect(desktopUpdateBlocker()).toBeNull());
});
