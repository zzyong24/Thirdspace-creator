import * as React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { KnowledgeLibrary } from "./knowledge-library";

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(location.search),
  useRouter: () => ({ refresh: vi.fn() }),
}));
vi.mock("./knowledge-detail-preview", () => ({
  KnowledgeDetailPreview: ({ knowledgeId }: { knowledgeId: string }) => <p>已打开 {knowledgeId}</p>,
}));

const library = {
  folders: [],
  error: null,
  folderError: null,
  items: Array.from({ length: 26 }, (_, i) => ({
    id: "k" + i,
    title: i === 25 ? "All in" : "同名资料",
    knowledgeType: "reference",
    folderId: null,
    assetId: null,
    status: "active",
    createdAt: "2026-01-01",
    updatedAt: "2026-01-01",
  })),
};
const view = () => <KnowledgeLibrary initial={library} scope={{ groupId: "g" }} />;
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

describe("资料检索和直达", () => {
  it("输入 all 是可搜索文字，保留分类并重置选择和页码", () => {
    window.history.replaceState(null, "", "/knowledge?type=reference&page=2&item=k24");
    const { rerender } = render(view());
    expect(screen.getByText("已打开 k24")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("搜索资料标题"), { target: { value: "all" } });
    expect(location.search).toBe("?type=reference&q=all");
    rerender(view());
    expect(screen.getByText("1 份")).toBeTruthy();
    expect(screen.getByText("All in")).toBeTruthy();
    expect(screen.queryByText("已打开 k24")).toBeNull();
  });
  it("旧组目录和已归档的目标不可回显，仍能看到当前组列表", () => {
    window.history.replaceState(null, "", "/knowledge?folder=old&item=absent");
    render(view());
    expect(screen.getByText("26 份")).toBeTruthy();
    expect(screen.getByText(/当前列表中找不到这份资料/)).toBeTruthy();
    expect(screen.queryByText(/^已打开/)).toBeNull();
  });
});
