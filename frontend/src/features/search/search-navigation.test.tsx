import * as React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import SearchRoutePage from "@/app/(creator)/search/page";
import { SearchPage } from "./search-page";
import { globalSearchPageToViewModel } from "./search-view-model";

const nav = vi.hoisted(() => ({
  search: "",
  push: vi.fn(),
  getSearchFacets: vi.fn(),
  getGlobalSearch: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: nav.push }),
  useSearchParams: () => new URLSearchParams(nav.search),
}));
vi.mock("@/lib/contract-client", () => ({ client: { getSearchFacets: nav.getSearchFacets } }));
vi.mock("@/lib/session.server", () => ({ resolveSession: async () => ({ ctx: { groupId: "group" } }) }));
vi.mock("@/lib/contract-client.server", () => ({
  createServerClient: () => ({ getGlobalSearch: nav.getGlobalSearch }),
}));
vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    prefetch,
    ...props
  }: React.ComponentProps<"a"> & { prefetch?: boolean }) => (
    <a href={href} data-prefetch={prefetch} {...props}>
      {children}
    </a>
  ),
}));

const q = "正文 & 50%";
const facets = {
  query: q,
  entityType: [{ value: "knowledge", count: 23 }],
  tag: [{ value: "设计", count: 21 }],
};
const data = {
  query: q,
  resultTabs: [
    { id: "knowledge", label: "知识", count: 23 },
    { id: "asset", label: "素材", count: 1 },
  ],
  projects: [],
  videos: [],
  history: [],
  quickActions: [],
  tips: [],
  filters: [],
  knowledge: [{ id: "k&1", title: "同名资料", excerpt: "标题没有关键词", tags: [] }],
  assets: [{ id: "a/1", title: "素材标题", assetType: "image" }],
};
const params = (type?: string, page?: number) =>
  new URLSearchParams({
    q,
    ...(type ? { type } : {}),
    ...(page ? { page: String(page) } : {}),
  }).toString();
const url = (type?: string, page?: number) => "/search?" + params(type, page);
function show(type?: string, page = 1) {
  nav.search = params(type, page);
  const viewModel = globalSearchPageToViewModel({ ...data, facets, pagination: { page, pageSize: 20 } });
  return render(<SearchPage initialQuery={q} activeType={type} viewModel={viewModel} />);
}
beforeEach(() => {
  nav.search = params();
  nav.getSearchFacets.mockResolvedValue(facets);
  nav.getGlobalSearch.mockResolvedValue(data);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("同一次检索复用完整分面，知识及素材卡按 ID 直达，更多在原全文范围内", () => {
  const { container } = show();
  expect(nav.getSearchFacets).not.toHaveBeenCalled();
  expect(screen.getByText("设计")).toBeTruthy();
  expect(container.querySelector("[data-knowledge-id] a")?.getAttribute("href")).toBe(
    "/knowledge?item=k%261",
  );
  expect(container.querySelector("[data-asset-id]")?.getAttribute("href")).toBe("/assets?item=a%2F1");
  const link = container.querySelector('[data-slot="knowledge-result-view-all"]');
  expect(link?.getAttribute("href")).toBe(url("knowledge"));
  expect(link?.getAttribute("data-prefetch")).toBe("false");
});

it("全文翻页保留原始关键词与类型，切换类型和标签后重置页码", () => {
  const { container, unmount } = show("knowledge");
  expect(screen.getByText("下一页").getAttribute("href")).toBe(url("knowledge", 2));
  expect(container.querySelector('[data-result-group="asset"]')).toBeNull();
  unmount();
  const current = show("knowledge", 2);
  expect(screen.getByText("上一页").getAttribute("href")).toBe(url("knowledge"));
  expect(screen.queryByText("下一页")).toBeNull();
  fireEvent.click(current.container.querySelector('[data-tab-id="asset"]')!);
  expect(nav.push).toHaveBeenLastCalledWith(url("asset"), { scroll: false });
  fireEvent.click(current.container.querySelector('[data-facet-dimension="tag"] button')!);
  const query = new URLSearchParams({ q: q + " 设计", type: "knowledge" });
  expect(nav.push).toHaveBeenLastCalledWith("/search?" + query.toString(), { scroll: false });
});

it("服务端仅在有效单类型搜索时传入整数页码", async () => {
  const read = (type: string, page: string) =>
    SearchRoutePage({ searchParams: Promise.resolve({ q, type, page }) });
  await read("knowledge", "2");
  expect(nav.getGlobalSearch).toHaveBeenLastCalledWith(
    expect.objectContaining({
      query: { q, type: "knowledge", page: 2 },
    }),
  );
  await read("knowledge", "2.5");
  expect(nav.getGlobalSearch).toHaveBeenLastCalledWith(
    expect.objectContaining({ query: { q, type: "knowledge" } }),
  );
  await read("invalid", "2");
  expect(nav.getGlobalSearch).toHaveBeenLastCalledWith(
    expect.objectContaining({ query: { q, type: undefined } }),
  );
});

it("旧版响应或不同关键词必须重读分面", async () => {
  const view = (stale: boolean) => (
    <SearchPage
      initialQuery={q}
      viewModel={globalSearchPageToViewModel({
        ...data,
        ...(stale ? { facets: { ...facets, query: "旧关键词" } } : {}),
      })}
    />
  );
  const first = render(view(false));
  await waitFor(() => expect(nav.getSearchFacets).toHaveBeenCalledTimes(1));
  first.unmount();
  render(view(true));
  await waitFor(() => expect(nav.getSearchFacets).toHaveBeenCalledTimes(2));
});
