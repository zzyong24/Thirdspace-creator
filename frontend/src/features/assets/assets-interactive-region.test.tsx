import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildAssetSummariesFromResources } from "@/fixtures/selectors/assets";
import { AssetsInteractiveRegion } from "./assets-interactive-region";
import type { AssetSummary } from "./assets-page";

const { router, client } = vi.hoisted(() => ({
  router: { push: vi.fn(), refresh: vi.fn() },
  client: {
    getDownloadUrl: vi.fn(async () => ({ url: "/test-preview" })),
    restoreAsset: vi.fn(async () => ({ status: "active" })),
    trashAsset: vi.fn(async () => ({ status: "deleted" })),
    toggleFavorite: vi.fn(async () => ({ isFavorite: true })),
  },
}));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/lib/contract-client", () => ({ client }));

function asset(id: string): AssetSummary {
  return {
    id,
    name: id + ".txt",
    type: "document",
    mimeType: "text/plain",
    description: "",
    fileSizeBytes: 10,
    width: null,
    height: null,
    durationMs: null,
    tags: [],
    thumbnailToken: id,
    updatedAt: "2026-12-25T00:00:00.000Z",
  };
}

function region(itemId?: string, ids = ["a", "b"], currentPage = 1, trash = false) {
  const rows = ids.map(asset);
  return (
    <AssetsInteractiveRegion
      viewModel={{ assets: trash ? [] : rows, trashedAssets: trash ? rows : [], usageHistory: [] }}
      gallery={{
        scope: { view: trash ? "trash" : "all", unfiled: false, itemId },
        assets: rows,
        totalCount: 25,
        currentPage,
        pageSize: 24,
        totalPages: 2,
        activeType: null,
        query: "",
        projects: [],
      }}
    />
  );
}

function detail() {
  return document.querySelector('[data-slot="asset-detail-panel"]')?.getAttribute("data-asset-id");
}

function clickSlot(slot: string) {
  fireEvent.click(document.querySelector('[data-slot="' + slot + '"]')!);
}

function select(id: string) {
  fireEvent.click(
    document.querySelector('[data-asset-id="' + id + '"] [data-slot="asset-card-button"]')!,
  );
}

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
  vi.clearAllMocks();
});

describe("素材中心选中态与回收站", () => {
  it("旧库无文件保留详情和回收入口，不预览或展示虚构大小，正常邻项仍能下载", async () => {
    const [broken] = buildAssetSummariesFromResources([{
      id: "blank", currentFileId: "", assetType: "image", name: "旧图", description: "",
      updatedAt: "2026-12-25T00:00:00.000Z", fileSize: null, mimeType: null,
    }]);
    const rows = [broken!, asset("b")];
    const { container } = render(<AssetsInteractiveRegion
      viewModel={{ assets: rows, usageHistory: [] }}
      gallery={{
        scope: { view: "all", unfiled: false, itemId: "blank" }, assets: rows, totalCount: 2, currentPage: 1,
        pageSize: 24, totalPages: 1, activeType: null, query: "", projects: [],
      }}
    />);
    expect(detail()).toBe("blank");
    expect(screen.getByText(/暂时无法预览或下载/)).toBeInTheDocument();
    expect(container.querySelector('[data-slot="asset-action-download"]')).toBeDisabled();
    expect(container.querySelector('[data-slot="asset-action-copy-path"]')).toBeDisabled();
    expect(container.querySelector('[data-slot="asset-action-reveal"]')).toBeDisabled();
    expect(container.querySelector('[data-slot="asset-action-trash"]')).toBeEnabled();
    expect(container.querySelector('[data-slot="asset-action-favorite"]')).toBeEnabled();
    expect(container.querySelector('[data-slot="asset-metadata"]')).not.toHaveTextContent(/0 B|octet-stream/);
    expect(client.getDownloadUrl).not.toHaveBeenCalled();
    select("b");
    expect(detail()).toBe("b");
    expect(container.querySelector('[data-slot="asset-action-download"]')).toBeEnabled();
  });

  it("在本页选择时保留筛选和页码，后退、前进与重新打开均指向同一素材", async () => {
    const params = "type=document&q=abc&page=2&pageSize=24&returnPage=3";
    window.history.replaceState(null, "", "/assets?" + params + "&item=a#asset-detail");
    const ui = render(region("a", ["a", "b"], 2));
    select("b");
    expect(detail()).toBe("b");
    expect(window.location.search + window.location.hash).toBe("?" + params + "&item=b#asset-detail");
    const historySize = window.history.length;
    select("b");
    expect(window.history.length).toBe(historySize);
    expect(router.push).not.toHaveBeenCalled();
    expect(router.refresh).not.toHaveBeenCalled();
    window.history.back();
    await waitFor(() => expect(detail()).toBe("a"));
    window.history.forward();
    await waitFor(() => expect(detail()).toBe("b"));
    ui.unmount();
    render(region(new URLSearchParams(window.location.search).get("item")!, ["a", "b"], 2));
    expect(detail()).toBe("b");
  });

  it("重新点当前视图、页码或跳转到本页时保留手选项，不取新页", () => {
    window.history.replaceState(null, "", "/assets?page=2");
    render(region(undefined, ["a", "b"], 2));
    select("b");
    clickSlot("assets-view-all");
    fireEvent.click(screen.getByRole("button", { name: "第 2 页" }));
    fireEvent.submit(screen.getByRole("spinbutton", { name: "跳至页码" }).closest("form")!);
    expect(detail()).toBe("b");
    expect(router.push).not.toHaveBeenCalled();
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it("重新点回收站不离开当前页", () => {
    render(region(undefined, ["a", "b"], 2, true));
    clickSlot("assets-view-trash");
    expect(router.push).not.toHaveBeenCalled();
  });

  it("深链定位后保留真实页码，即使该素材随后被移走也能停留在该页", () => {
    window.history.replaceState(null, "", "/assets?q=图&item=b#asset-detail");
    const historySize = window.history.length;
    render(region("b", ["a", "b"], 2));
    expect(detail()).toBe("b");
    expect(Object.fromEntries(new URLSearchParams(window.location.search))).toEqual({
      item:"b", q:"图", page:"2",
    });
    expect(window.location.hash).toBe("#asset-detail");
    expect(window.history.length).toBe(historySize);
    expect(router.push).not.toHaveBeenCalled();
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it("从全部进回收站时带上手选项，不能把它当作回收站内的目标", () => {
    window.history.replaceState(null, "", "/assets?page=2");
    render(region(undefined, ["a", "b"], 2));
    select("b");
    clickSlot("assets-view-trash");
    const target = new URL(router.push.mock.lastCall![0],"http://localhost");
    expect(Object.fromEntries(target.searchParams)).toMatchObject({
      view:"trash", returnPage:"2", returnItem:"b",
    });
    expect(target.searchParams.has("item")).toBe(false);
  });

  it("同页与跨页接收服务端直达，正确覆盖之前的选中、失效和返回状态", () => {
    window.history.replaceState(null, "", "/assets?item=a");
    const ui = render(region("a"));
    window.history.replaceState(null, "", "/assets?item=b");
    ui.rerender(region("b"));
    expect(detail()).toBe("b");
    window.history.replaceState(null, "", "/assets?item=gone");
    ui.rerender(region("gone"));
    expect(detail()).toBe("");
    expect(screen.getByText(/未找到该素材/)).toBeVisible();
    window.history.replaceState(null, "", "/assets?item=d");
    ui.rerender(region("d", ["c", "d"], 2));
    expect(detail()).toBe("d");
    expect(screen.queryByText(/未找到该素材/)).toBeNull();
    window.history.replaceState(null, "", "/assets?item=a");
    ui.rerender(region("a"));
    expect(detail()).toBe("a");
  });

  it("本地选中项撤权时清空详情并明确反馈，继续选其他项可恢复", () => {
    const ui = render(region("a"));
    select("b");
    ui.rerender(region("a", ["a"]));
    expect(detail()).toBe("");
    expect(screen.getByText(/未找到该素材/)).toBeVisible();
    select("a");
    expect(detail()).toBe("a");
    expect(screen.queryByText(/未找到该素材/)).toBeNull();
  });

  it("移入回收站后保留真实回执，不会把其他素材当作选中项", async () => {
    const ui = render(region("a"));
    select("b");
    clickSlot("asset-action-trash");
    clickSlot("asset-trash-confirm-button");
    await waitFor(() => expect(router.refresh).toHaveBeenCalledTimes(1));
    ui.rerender(region("b", ["a"]));
    expect(detail()).toBe("");
    expect(screen.getByText("已移入回收站。")).toBeVisible();
    expect(screen.queryByText(/未找到该素材/)).toBeNull();
    ui.rerender(region("a", ["a"]));
    expect(detail()).toBe("a");
    expect(screen.queryByText("已移入回收站。")).toBeNull();
  });

  it("默认首项被回收后不会让下一项出现在成功回执旁", async () => {
    const ui = render(region());
    clickSlot("asset-action-trash");
    clickSlot("asset-trash-confirm-button");
    await waitFor(() => expect(router.refresh).toHaveBeenCalledTimes(1));
    ui.rerender(region(undefined, ["b"]));
    expect(detail()).toBe("");
    expect(screen.getByText("已移入回收站。")).toBeVisible();
    select("b");
    expect(detail()).toBe("b");
    expect(screen.queryByText("已移入回收站。")).toBeNull();
  });

  it.each(["成功", "失败"])("默认首项已被替换，迟到的收藏%s回执不能挂到新首项", async (outcome) => {
    const task = Promise.withResolvers<{ isFavorite: boolean }>();
    client.toggleFavorite.mockReturnValueOnce(task.promise);
    const ui = render(region());
    expect(detail()).toBe("a");
    clickSlot("asset-action-favorite");
    expect(client.toggleFavorite).toHaveBeenCalledWith(
      expect.objectContaining({ params: { assetId: "a" } }),
    );
    ui.rerender(region(undefined, ["b"]));
    expect(detail()).toBe("b");
    await act(async () => {
      if (outcome === "成功") task.resolve({ isFavorite: true });
      else task.reject(new Error("forbidden"));
    });
    await waitFor(() => expect(router.refresh).toHaveBeenCalledOnce());
    expect(detail()).toBe("b");
    expect(screen.queryByText(/已加入收藏|收藏操作失败/)).toBeNull();
    expect(client.toggleFavorite).toHaveBeenCalledOnce();
  });

  it("默认首项收藏后，刷新只保留同一素材的回执", async () => {
    const ui = render(region());
    clickSlot("asset-action-favorite");
    await waitFor(() => expect(router.refresh).toHaveBeenCalledOnce());
    ui.rerender(region(undefined, ["a", "b", "c"]));
    expect(screen.getByText("已加入收藏。")).toBeVisible();
    ui.rerender(region(undefined, ["b", "c"]));
    expect(detail()).toBe("b");
    expect(screen.queryByText("已加入收藏。")).toBeNull();
  });

  it("显式选中的素材撤权后，不能同时显示旧收藏回执和未找到提示", async () => {
    const ui = render(region("a"));
    clickSlot("asset-action-favorite");
    await waitFor(() => expect(router.refresh).toHaveBeenCalledOnce());
    expect(screen.getByText("已加入收藏。")).toBeVisible();
    ui.rerender(region("a", ["b"]));
    expect(screen.getByText(/未找到该素材/)).toBeVisible();
    expect(screen.queryByText("已加入收藏。")).toBeNull();
  });

  it("切换素材后不能继续确认旧素材的回收请求", () => {
    const ui = render(region("a"));
    clickSlot("asset-action-trash");
    ui.rerender(region("b"));
    expect(document.querySelector('[data-slot="asset-trash-confirm-button"]')).toBeNull();
    expect(client.trashAsset).not.toHaveBeenCalled();
  });

  it("旧素材的回收响应迟到时不污染新素材详情和状态", async () => {
    const task = Promise.withResolvers<{ status: string }>();
    client.trashAsset.mockReturnValueOnce(task.promise);
    const ui = render(region("a"));
    clickSlot("asset-action-trash");
    clickSlot("asset-trash-confirm-button");
    ui.rerender(region("b"));
    await act(async () => task.resolve({ status: "deleted" }));
    await waitFor(() => expect(router.refresh).toHaveBeenCalledTimes(1));
    expect(detail()).toBe("b");
    expect(screen.queryByText("已移入回收站。")).toBeNull();
  });

  it("撤权时收藏和回收均能反馈失败，不把失败显示为成功", async () => {
    client.toggleFavorite.mockRejectedValueOnce(new Error("forbidden"));
    client.trashAsset.mockRejectedValueOnce(new Error("forbidden"));
    render(region("a"));
    clickSlot("asset-action-favorite");
    await waitFor(() => expect(router.refresh).toHaveBeenCalledTimes(1));
    expect(await screen.findByText(/收藏操作失败/)).toBeVisible();
    expect(screen.queryByText("已加入收藏。")).toBeNull();
    // refresh 在收藏的过渡结束前触发。用户要等操作按钮恢复后才能发起回收。
    await waitFor(() => expect(document.querySelector('[data-slot="asset-action-trash"]')).toBeEnabled());
    clickSlot("asset-action-trash");
    expect(client.trashAsset).not.toHaveBeenCalled();
    clickSlot("asset-trash-confirm-button");
    await waitFor(() => expect(router.refresh).toHaveBeenCalledTimes(2));
    expect(client.toggleFavorite).toHaveBeenCalledTimes(1);
    expect(client.trashAsset).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(/移入回收站失败/)).toBeVisible();
    expect(screen.queryByText("已移入回收站。")).toBeNull();
  });

  it("回收站展示已回收行，隐藏的详情不取预览，还原结果可见", async () => {
    const ui = render(region(undefined, ["deleted"], 1, true));
    await act(async () => {});
    expect(client.getDownloadUrl).not.toHaveBeenCalled();
    expect(screen.getByText("deleted.txt")).toBeVisible();
    clickSlot("asset-restore-button");
    clickSlot("asset-restore-confirm-button");
    await waitFor(() => expect(router.refresh).toHaveBeenCalledTimes(1));
    ui.rerender(region(undefined, [], 1, true));
    expect(screen.getByText("已还原到素材库。")).toBeVisible();
    expect(screen.getByText("回收站是空的")).toBeVisible();
  });

  it("还原失败后刷新当前权限可读列表，不出现成功回执", async () => {
    client.restoreAsset.mockRejectedValueOnce(new Error("forbidden"));
    render(region(undefined, ["denied"], 1, true));
    clickSlot("asset-restore-button");
    clickSlot("asset-restore-confirm-button");
    await waitFor(() => expect(router.refresh).toHaveBeenCalledTimes(1));
    expect(screen.getByText(/还原失败/)).toBeVisible();
    expect(screen.queryByText("已还原到素材库。")).toBeNull();
  });
});
