/**
 * Contract tests for the Assets Center page (Task 20).
 *
 * Locks the structural invariants from page-specs §12 + decision-log D-003:
 *  - The TopHeader renders in `global` mode with the page title "素材中心".
 *  - The shared Sidebar marks "素材中心" as the active nav item.
 *  - The page exposes an `AssetToolbar` at the top.
 *  - The AssetWorkspace contains an INTERNAL AssetTypeSidebar (NOT the
 *    global Sidebar). The internal sidebar uses a distinct `data-slot`
 *    ("asset-type-sidebar") so it cannot be confused with the global
 *    Sidebar ("app-sidebar").
 *  - The AssetGallery renders a THREE-column grid of AssetCard rows
 *    (three cards per row, distinct thumbnails per media type).
 *  - Selecting an asset updates the fixed right-side `AssetDetailPanel`
 *    (panel is NOT a dialog/modal — page-specs §12 "禁止改变").
 *  - MediaPreview renders DETERMINISTIC, TYPE-DISTINCT thumbnails per
 *    asset type (video / image / audio / document). Each type has its
 *    own `data-asset-type` slot.
 *  - The StorageUsageCard appears on the same page (lower-left region).
 *  - The page lives inside exactly ONE AppShell. There is exactly one
 *    global Sidebar and one TopHeader (no second Sidebar/TopHeader is
 *    rendered — page-internal AssetTypeSidebar is permitted but must
 *    not be confused with the global Sidebar).
 *  - On `/assets`, the global Sidebar uses the approved `storage`
 *    contextual-card variant (D-003).
 *
 * The page is a Server Component. The test renders it inside the
 * shared AppShell the same way `(creator)/layout.tsx` does so the
 * header-mode / sidebar-active / single-shell assertions run against
 * the same DOM shape a real route render would produce.
 */

import * as React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { AppShell } from "@/components/shell/app-shell";
import { AssetsPage } from "./assets-page";
import { buildAssetsViewModel } from "@/fixtures/selectors";

// Stub `next/navigation` so the client islands (AssetUploadButton +
// AssetsInteractiveRegion, module 07 E2–E6) can call `useRouter()` without an
// App Router provider mounted in the unit test.
const navigate = vi.hoisted(()=>vi.fn());
vi.mock("next/navigation", () => ({
  usePathname: () => window.location.pathname,
  useSearchParams: () => new URLSearchParams(window.location.search),
  useRouter: () => ({
    refresh: vi.fn(),
    replace: vi.fn(),
    push: navigate,
    back: vi.fn(),
  }),
}));

// Stub `next/link` so we can assert href values without the Next.js
// runtime mounting a router.
vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    prefetch,
    ...rest
  }: {
    children: ReactNode;
    href: string;
    prefetch?: boolean;
  }) => (
    <a href={href} data-prefetch={String(prefetch)} {...rest}>
      {children}
    </a>
  ),
}));

// [T-115] The global Sidebar `storage` card (SidebarStorageCard) client-fetches
// settings.storage.get on mount. jsdom has no HTTP backend → mock the client so
// the card resolves deterministically instead of hammering a dead transport.
vi.mock("@/lib/contract-client", () => ({
  client: {
    getStorage: vi.fn(async () => ({
      backend: "local",
      rootPath: "~/CreatorOS/media",
      usedBytes: 107_374_182,
      totalBytes: 530_842_000_000,
      breakdown: [],
    })),
  },
}));

type AssetsPageProps = React.ComponentProps<typeof AssetsPage>;

// The (creator)/layout already mounts the shared AppShell. For the
// unit test we replicate that wrapper so the "Assets active in
// sidebar" check runs against the same DOM shape a real page render
// would produce.
async function renderAssets(overrides: Partial<AssetsPageProps> = {}) {
  // AssetsPage is an async Server Component after the module-07 E1 read switch.
  // Render it through the `viewModel?` override seam so the unit test stays sync
  // + fixture-driven (no pglite read) — the DOM it produces is identical to a
  // real route render fed by the seeded `assets.list` op (F4).
  const viewModel = overrides.viewModel ?? buildAssetsViewModel();
  const element = await AssetsPage({ ...overrides, viewModel });
  return render(
    <AppShell
      pathname="/assets"
      headerMode="global"
      pageTitle="素材中心"
      contextualCardVariant="storage"
    >
      {element}
    </AppShell>,
  );
}

describe("AssetsPage", () => {
  afterEach(() => {
    cleanup();
  });

  it("mounts the TopHeader in global mode without duplicating the content title", async () => {
    const { container } = await renderAssets();
    const header = container.querySelector('[data-slot="app-top-header"]');
    expect(header).not.toBeNull();
    expect(header!.getAttribute("data-mode")).toBe("global");
    const heading = container.querySelector(
      '[data-slot="header-page-heading"]',
    );
    expect(heading).not.toBeNull();
    expect(heading).toBeEmptyDOMElement();
  });

  it("marks the Assets nav item as the active page in the sidebar", async () => {
    await renderAssets();
    const nav = screen.getByRole("navigation", { name: "主要导航" });
    const active = within(nav).getByRole("link", { current: "page" });
    expect(active).toHaveAttribute("href", "/assets");
    expect(active.textContent?.trim()).toBe("素材中心");
  });

  it("renders an AssetToolbar at the top of the page", async () => {
    const { container } = await renderAssets();
    const toolbar = container.querySelector(
      '[data-slot="asset-toolbar"]',
    ) as HTMLElement;
    expect(toolbar).not.toBeNull();
  });

  it("分类链接只在用户选择时加载，保留每个真实目标", async () => {
    const {container}=await renderAssets();
    const filters=Array.from(container.querySelectorAll("a[data-slot=asset-type-row]"));
    expect(filters.length).toBeGreaterThan(1);
    for(const filter of filters){
      expect(filter.getAttribute("href")).toMatch(/^\/assets(\?|$)/);
      expect(filter).toHaveAttribute("data-prefetch","false");
    }
  });

  it("renders the internal AssetTypeSidebar with a distinct data-slot from the global Sidebar", async () => {
    const { container } = await renderAssets();
    const globalSidebar = container.querySelector(
      '[data-slot="app-sidebar"]',
    );
    expect(globalSidebar).not.toBeNull();
    // Internal AssetTypeSidebar uses a different data-slot so it can
    // never be confused with the global Sidebar (page-specs §12).
    const internalSidebar = container.querySelector(
      '[data-slot="asset-type-sidebar"]',
    ) as HTMLElement;
    expect(internalSidebar).not.toBeNull();
    // The internal sidebar must NOT carry the same data-slot as the
    // global Sidebar. The page renders BOTH sidebars but they are
    // visually and semantically distinct.
    expect(internalSidebar.getAttribute("data-slot")).toBe("asset-type-sidebar");
    expect(internalSidebar.getAttribute("data-slot")).not.toBe(
      globalSidebar!.getAttribute("data-slot"),
    );
    // The internal sidebar exposes type-filter entries.
    const entries = internalSidebar.querySelectorAll(
      '[data-asset-type]',
    );
    expect(entries.length).toBeGreaterThanOrEqual(2);
  });

  it("renders the AssetGallery in a three-column grid", async () => {
    const { container } = await renderAssets();
    const grid = container.querySelector(
      '[data-slot="asset-card-grid"]',
    ) as HTMLElement;
    expect(grid).not.toBeNull();
    // The grid declares three CSS columns (page-specs §12 invariant:
    // "中央保持三列素材卡网格"). We assert via the class marker so we
    // do not depend on Tailwind's runtime compilation.
    expect(grid.className).toMatch(/grid-cols-3|grid-cols-\[repeat\(3/);
    // And it actually renders multiple cards.
    const cards = grid.querySelectorAll('[data-slot="asset-card"]');
    expect(cards.length).toBeGreaterThanOrEqual(3);
  });

  it("renders the fixed right-side AssetDetailPanel (not a dialog)", async () => {
    const { container } = await renderAssets();
    const panel = container.querySelector(
      '[data-slot="asset-detail-panel"]',
    ) as HTMLElement;
    expect(panel).not.toBeNull();
    // The detail panel must NOT be rendered as a dialog/modal — the
    // spec explicitly forbids converting it to one ("不把详情面板改成
    // 弹窗").
    expect(
      panel.closest('[role="dialog"]'),
    ).toBeNull();
    // The detail panel is always mounted (page-specs §12: "右侧详情
    // 面板固定展示当前选中素材").
    expect(panel.textContent ?? "").not.toBe("");
  });

  it("updates the AssetDetailPanel when a different asset is selected", async () => {
    const { container } = await renderAssets();
    const panel = container.querySelector(
      '[data-slot="asset-detail-panel"]',
    ) as HTMLElement;
    expect(panel).not.toBeNull();
    const initialAssetId = panel.getAttribute("data-asset-id");
    expect(initialAssetId).not.toBeNull();

    // Pick a different card by selecting one with a different asset id.
    const cards = container.querySelectorAll(
      '[data-slot="asset-card"]',
    ) as NodeListOf<HTMLElement>;
    const targetCard = Array.from(cards).find(
      (card) => card.getAttribute("data-asset-id") !== initialAssetId,
    );
    expect(targetCard).toBeDefined();
    // The asset cards are wrapped in <button>s so they activate via
    // a click. Server-rendered pages render real <button> elements so
    // fireEvent.click works the same way.
    const button = targetCard!.querySelector(
      'button',
    ) as HTMLButtonElement;
    fireEvent.click(button);

    const updatedAssetId = panel.getAttribute("data-asset-id");
    expect(updatedAssetId).not.toBeNull();
    expect(updatedAssetId).not.toBe(initialAssetId);
    expect(button).toHaveAttribute("aria-pressed", "true");
    expect(panel.querySelector("h2")?.textContent).toBe(button.getAttribute("aria-label"));
  });

  it("renders distinct deterministic MediaPreview thumbnails per asset type", async () => {
    const { container } = await renderAssets();
    const cards = container.querySelectorAll(
      '[data-slot="asset-card"]',
    ) as NodeListOf<HTMLElement>;
    expect(cards.length).toBeGreaterThanOrEqual(4);

    // Gather each preview's `data-asset-type` slot and its
    // `data-asset-thumbnail-token` slot. The token must be deterministic
    // (same value across renders) and distinct per asset type.
    const previewSlots = container.querySelectorAll(
      '[data-slot="media-preview"]',
    );
    expect(previewSlots.length).toBeGreaterThanOrEqual(4);
    const tokensByType = new Map<string, string>();
    for (const node of previewSlots) {
      const el = node as HTMLElement;
      const type = el.getAttribute("data-asset-type") ?? "";
      const token = el.getAttribute("data-asset-thumbnail-token") ?? "";
      expect(type).not.toBe("");
      expect(token).not.toBe("");
      tokensByType.set(type, token);
    }
    // We must see all four canonical media types.
    for (const type of ["video", "image", "audio", "document"]) {
      expect(tokensByType.has(type)).toBe(true);
    }
    // Tokens across different types must be distinct (no two media
    // types share a thumbnail token).
    const tokens = Array.from(tokensByType.values());
    const uniqueTokens = new Set(tokens);
    expect(uniqueTokens.size).toBe(tokens.length);

    // Deterministic: rendering twice yields the same tokens.
    cleanup();
    const second = await renderAssets();
    const secondTokens = Array.from(
      second.container
        .querySelectorAll('[data-slot="media-preview"]'),
    ).map(
      (node) =>
        (node as HTMLElement).getAttribute("data-asset-thumbnail-token") ??
        "",
    );
    const secondTokensByType = new Map<string, string>();
    for (const node of second.container.querySelectorAll(
      '[data-slot="media-preview"]',
    )) {
      const el = node as HTMLElement;
      secondTokensByType.set(
        el.getAttribute("data-asset-type") ?? "",
        el.getAttribute("data-asset-thumbnail-token") ?? "",
      );
    }
    for (const [type, token] of tokensByType.entries()) {
      expect(secondTokensByType.get(type)).toBe(token);
    }
    // Defensive — secondTokens must be non-empty.
    expect(secondTokens.some((t) => t.length > 0)).toBe(true);
  });

  it("never renders NaN SVG geometry for hexadecimal preview tokens", async () => {
    const { container } = await renderAssets();
    const geometryNodes = container.querySelectorAll(
      "svg [width], svg [height], svg [x], svg [y]",
    );

    expect(geometryNodes.length).toBeGreaterThan(0);
    for (const node of geometryNodes) {
      for (const name of ["width", "height", "x", "y"]) {
        const value = node.getAttribute(name);
        if (value !== null) {
          expect(value, `${node.tagName.toLowerCase()}[${name}]`).not.toBe(
            "NaN",
          );
        }
      }
    }
  });

  it("renders the StorageUsageCard with deterministic usage data", async () => {
    const { container } = await renderAssets();
    const card = container.querySelector(
      '[data-slot="storage-usage-card"]',
    ) as HTMLElement;
    expect(card).not.toBeNull();
    // It carries a stable progressbar role.
    const bar = card.querySelector('[role="progressbar"]');
    expect(bar).not.toBeNull();
  });

  it("keeps the page inside the single AppShell — exactly one global Sidebar and one TopHeader", async () => {
    const { container } = await renderAssets();
    const shells = container.querySelectorAll('[data-slot="app-shell"]');
    expect(shells).toHaveLength(1);
    // The global Sidebar is rendered exactly once.
    const sidebars = container.querySelectorAll('[data-slot="app-sidebar"]');
    expect(sidebars).toHaveLength(1);
    // The global TopHeader is rendered exactly once.
    const headers = container.querySelectorAll('[data-slot="app-top-header"]');
    expect(headers).toHaveLength(1);
    // The page-internal AssetTypeSidebar is also present (page-specs
    // §12 requires it) but it lives inside the page content region,
    // not inside the global Sidebar.
    const internal = container.querySelector(
      '[data-slot="asset-type-sidebar"]',
    );
    expect(internal).not.toBeNull();
    expect(
      internal!.closest('[data-slot="app-sidebar"]'),
    ).toBeNull();
  });

  it("uses the approved storage contextual-card variant on the global Sidebar (D-003)", async () => {
    const { container } = await renderAssets();
    const card = container.querySelector(
      '[data-slot="sidebar-contextual-card"]',
    );
    expect(card).not.toBeNull();
    expect(card!.getAttribute("data-variant")).toBe("storage");
  });

  // ── Plan D1: real filters / counts / pagination ─────────────────────────

  it("shows REAL type-filter counts in the sidebar (not fabricated numbers)", async () => {
    const vm = buildAssetsViewModel();
    const { container } = await renderAssets();
    // The "全部素材" row's count equals the real active-asset total.
    const allRow = container.querySelector(
      '[data-slot="asset-type-row"][data-asset-type="all"]',
    ) as HTMLElement;
    expect(allRow).not.toBeNull();
    expect(allRow.getAttribute("data-type-count")).toBe(
      String(vm.assets.length),
    );
    // Each per-type row carries the real count for that type.
    const videoCount = vm.assets.filter((a) => a.type === "video").length;
    const videoRow = container.querySelector(
      '[data-slot="asset-type-row"][data-asset-type="video"]',
    ) as HTMLElement;
    expect(videoRow.getAttribute("data-type-count")).toBe(String(videoCount));
    // Type rows are real filter links carrying the `?type=` query.
    expect(videoRow.getAttribute("href")).toBe("/assets?type=video");
  });

  it("`?type=` filters the gallery to that asset type", async () => {
    const vm = buildAssetsViewModel();
    const { container } = await renderAssets({ viewModel: vm, type: "video" });
    const cards = container.querySelectorAll('[data-slot="asset-card"]');
    const videoCount = vm.assets.filter((a) => a.type === "video").length;
    expect(cards.length).toBe(videoCount);
    expect(videoCount).toBeGreaterThan(0);
  });

  it("`?q=` filters the gallery by a name/description/tag substring", async () => {
    const vm = buildAssetsViewModel();
    const target = vm.assets[0]!;
    // Use a distinctive slice of the first asset's name as the needle.
    const needle = target.name.slice(0, Math.min(3, target.name.length));
    const expected = vm.assets.filter((a) =>
      [a.name, a.description, ...a.tags]
        .join(" ")
        .toLowerCase()
        .includes(needle.toLowerCase()),
    ).length;
    const { container } = await renderAssets({ viewModel: vm, q: needle });
    const cards = container.querySelectorAll('[data-slot="asset-card"]');
    expect(cards.length).toBe(expected);
  });

  it.each(["清空", "提交"])("搜索%s回执迟到时保留新草稿，后退和前进仍跟随地址", async action => {
    const user = userEvent.setup();
    const viewModel = buildAssetsViewModel();
    const page = (q: string) => AssetsPage({ viewModel, q });
    const search = () => screen.getByRole("searchbox", { name: "搜索素材" });
    const original = window.location.href;
    try {
      window.history.replaceState(null, "", "/assets?q=旧");
      const ui = render(await page("旧"));
      navigate.mockClear();
      if (action === "清空") await user.clear(search());
      else await user.type(search(), "{End}稿{Enter}");
      expect(navigate).toHaveBeenCalledOnce();
      const target = new URL(navigate.mock.lastCall![0], window.location.href);
      const submitted = action === "清空" ? "" : "旧稿";
      expect(target.searchParams.get("q") ?? "").toBe(submitted);
      await user.type(search(), "{End}新");
      window.history.pushState(null, "", target.href);
      ui.rerender(await page(submitted));
      expect(search()).toHaveValue(submitted + "新");
      for (const [direction, q] of [["back", "旧"], ["forward", submitted]] as const) {
        window.history[direction]();
        await waitFor(() => expect(new URLSearchParams(window.location.search).get("q") ?? "").toBe(q));
        ui.rerender(await page(q));
        expect(search()).toHaveValue(q);
      }
      expect(navigate).toHaveBeenCalledOnce();
    } finally {
      window.history.replaceState(null, "", original);
    }
  });

  it("首次提交回执迟到时保留新草稿，立即清空也能取消在途的筛选", async () => {
    const user = userEvent.setup();
    await renderAssets();
    const search = screen.getByRole("searchbox", { name: "搜索素材" });
    navigate.mockClear();
    await user.type(search, "海报{Enter}");
    await user.clear(search);
    await user.type(search, "封面");
    expect(search).toHaveValue("封面");
    expect(navigate.mock.calls.map(([href]) => new URL(href, location.href).searchParams.get("q")))
      .toEqual(["海报", null]);
  });

  it("类型切换取代在途的清空导航后，再次清空仍能解除该类型的旧筛选", async () => {
    const user = userEvent.setup();
    const viewModel = buildAssetsViewModel();
    const search = () => screen.getByRole("searchbox", { name: "搜索素材" });
    const ui = render(await AssetsPage({ viewModel, q: "旧" }));
    navigate.mockClear();
    await user.clear(search());
    await user.type(search(), "新词");
    // 列表先切到了图片，第一次清空的导航被替换，地址中的关键词没变。
    ui.rerender(await AssetsPage({ viewModel, q: "旧", type: "image" }));
    expect(search()).toHaveValue("新词");
    await user.clear(search());
    expect(navigate).toHaveBeenCalledTimes(2);
    const params = new URL(navigate.mock.lastCall![0], window.location.href).searchParams;
    expect(params.get("type")).toBe("image");
    expect(params.get("q")).toBeNull();
  });

  it("第二页手选后重复点击当前类型不跳页或重置，其他类型链接仍有效", async () => {
    const user = userEvent.setup();
    const vm = buildAssetsViewModel();
    const assets = Array.from({ length: 14 }, (_, i) => ({
      ...vm.assets[0]!, type: "image" as const, id: String(i).padStart(2, "0"), name: `图${i}`,
    }));
    const original = window.location.href;
    // Link 的替身是原生锚点。记录浏览器本会跟随的链接，避免 jsdom 真正离开页面。
    const follow = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!link || event.defaultPrevented) return;
      event.preventDefault();
      navigate(link.getAttribute("href"));
    };
    try {
      window.history.replaceState(null, "", "/assets?type=image&page=2&pageSize=12");
      const { container } = await renderAssets({
        type: "image", page: "2", pageSize: "12", viewModel: { ...vm, assets },
      });
      await user.click(screen.getByRole("button", { name: "图13" }));
      const selected = window.location.href;
      expect(new URL(selected).searchParams.get("item")).toBe("13");
      navigate.mockClear();
      document.addEventListener("click", follow);
      const active = container.querySelector<HTMLAnchorElement>('a[data-slot="asset-type-row"][data-asset-type="image"]')!;
      await user.click(active);
      expect(navigate).not.toHaveBeenCalled();
      expect(window.location.href).toBe(selected);
      expect(screen.getByRole("button", { name: "第 2 页" })).toHaveAttribute("aria-current", "page");
      expect(container.querySelector('[data-slot="asset-detail-panel"]')).toHaveAttribute("data-asset-id", "13");
      fireEvent.click(active, { ctrlKey: true });
      expect(navigate).toHaveBeenCalledWith(active.getAttribute("href"));
      navigate.mockClear();
      await user.click(container.querySelector<HTMLAnchorElement>('a[data-slot="asset-type-row"][data-asset-type="video"]')!);
      expect(navigate).toHaveBeenCalledOnce();
      const target = new URL(navigate.mock.lastCall![0], window.location.href);
      expect(target.pathname).toBe("/assets");
      expect(Object.fromEntries(target.searchParams)).toEqual({ type: "video", pageSize: "12" });
    } finally {
      document.removeEventListener("click", follow);
      window.history.replaceState(null, "", original);
    }
  });

  it("按项目在全集中分组，打开只关联第 25 件的项目时能显示它和正确计数",async()=>{
    const vm=buildAssetsViewModel();
    const assets=Array.from({length:25},(_,i)=>({...vm.assets[0]!,id:"item"+String(i).padStart(2,"0"),name:"素材 "+i}));
    const viewModel={...vm,assets,usageHistory:[{id:"l",assetId:"item24",projectId:"p",projectTitle:"末页项目",note:"引用",dateLabel:"2025-01-01"}]};
    const projects=[{id:"p",title:"末页项目"},{id:"empty",title:"空项目"}];
    const index=await renderAssets({viewModel,projects,view:"byProject"});
    expect(index.container.querySelector('[data-project-id=p]')?.textContent).toContain("1 件");
    expect(index.container.querySelector('[data-project-id=empty]')?.textContent).toContain("0 件");
    expect(index.container.querySelector('[data-slot=pagination]')).toBeNull();
    index.unmount();
    const folder=await renderAssets({viewModel,projects,view:"byProject",project:"p"});
    expect(folder.container.querySelectorAll('[data-slot=asset-card]')).toHaveLength(1);
    expect(folder.container.querySelector('[data-slot=asset-detail-panel]')).toHaveAttribute("data-asset-id","item24");
  });

  it("项目目录只显示当前页和通用素材，并记住素材与目录各自的页码",async()=>{
    const projects=Array.from({length:49},(_,i)=>({id:"project"+i,title:"工程"+i,count:0}));
    const common={view:"byProject",returnPage:"6",pageSize:"24",q:"讲义"};
    const {container,unmount}=await renderAssets({...common,projects,page:"3"});
    expect(container.querySelectorAll('[data-slot=assets-folder]')).toHaveLength(2);
    expect(container.querySelector('[data-slot=pagination-page][aria-current=page]')).toHaveTextContent("3");
    fireEvent.click(container.querySelector('[data-project-id=project48]')!);
    const enter=new URL(navigate.mock.lastCall?.[0],"http://localhost");
    expect(Object.fromEntries(enter.searchParams)).toMatchObject({folderPage:"3",returnPage:"6",project:"project48",q:"讲义"});
    unmount();
    const folder=await renderAssets({...common,projects,project:"project48",folderPage:"3"});
    fireEvent.click(folder.container.querySelector('[data-slot=assets-folder-back]')!);
    const back=new URL(navigate.mock.lastCall?.[0],"http://localhost");
    expect(Object.fromEntries(back.searchParams)).toMatchObject({page:"3",returnPage:"6",view:"byProject"});
    expect(back.searchParams.has("project")).toBe(false);
  });

  it("项目目录调大到只有一页后，仍能切回原来的每页条数",async()=>{
    const projects=Array.from({length:25},(_,i)=>({id:"p"+i,title:"项目"+i}));
    await renderAssets({view:"byProject",pageSize:"48",projects});
    fireEvent.change(screen.getByRole("combobox",{name:"每页条数"}),{target:{value:"24"}});
    expect(navigate.mock.lastCall?.[0]).toContain("pageSize=24");
  });

  it("项目内改容量后，返回原目录和全部时保持原页、容量和原素材",async()=>{
    const folder=await renderAssets({view:"byProject",project:"p24",folderPage:"2",pageSize:"24",
      returnPage:"4",returnItem:"b"});
    fireEvent.change(screen.getByRole("combobox",{name:"每页条数"}),{target:{value:"12"}});
    const params=()=>Object.fromEntries(new URL(navigate.mock.lastCall?.[0],"http://localhost").searchParams);
    expect(params()).toMatchObject({view:"byProject",project:"p24",folderPage:"2",pageSize:"12"});
    folder.unmount();
    const next=await renderAssets(params());
    fireEvent.click(next.container.querySelector('[data-slot=assets-folder-back]')!);
    expect(params()).toMatchObject({page:"2",pageSize:"24",view:"byProject",returnPage:"4"});
    next.unmount();
    const index=await renderAssets(params());
    fireEvent.click(index.container.querySelector('[data-slot=assets-view-all]')!);
    expect(params()).toMatchObject({page:"4",pageSize:"24",item:"b"});
    expect(params()).not.toHaveProperty("returnItem");
  });

  it("回收站有素材但筛选未命中时不误报为空，改搜后也不再携带旧选中项",async()=>{
    const vm=buildAssetsViewModel();
    const ui=await renderAssets({view:"trash",q:"不存在的素材",viewModel:{...vm,trashedAssets:[vm.assets[0]!]},
      returnPage:"4",returnItem:"b"});
    expect(screen.queryByText("回收站是空的")).toBeNull();
    expect(screen.getByText(/当前筛选下没有已回收素材/)).toBeVisible();
    const search=ui.container.querySelector("#assets-search") as HTMLInputElement;
    fireEvent.change(search,{target:{value:"新查询"}});
    fireEvent.submit(search.form!);
    const params = new URL(navigate.mock.lastCall?.[0],"http://localhost").searchParams;
    expect(params.get("q")).toBe("新查询");
    expect(params.has("returnItem")).toBe(false);
    expect(params.has("returnPage")).toBe(false);
  });

  it("项目索引按项目数显示末页，素材零命中也能打开空目录",async()=>{
    const {container}=await renderAssets({view:"byProject",page:"3",projects:[{id:"p",title:"最后一个项目",count:0}],
      pageInfo:{projectTotal:49,pageSize:24,page:3,total:0,generalCount:0,
        typeCounts:{image:0,video:0,audio:0,document:0,subtitle:0}}});
    expect(container.querySelector('[data-project-id=p]')).toHaveTextContent("最后一个项目");
    expect(container.querySelector('[data-slot=pagination-page][aria-current=page]')).toHaveTextContent("3");
  });

  it("直达深页选中准确素材，缺失时不得展示第一项冒充目标",async()=>{
    const vm=buildAssetsViewModel();
    const assets=Array.from({length:200},(_,i)=>({...vm.assets[0]!,id:"item"+String(i).padStart(3,"0"),name:"作品 "+i,type:"image" as const}));
    const viewModel={...vm,assets};
    const deep=await renderAssets({viewModel,item:"item108",q:"作品",type:"image"});
    expect(deep.container.querySelector('[data-slot=asset-detail-panel]')).toHaveAttribute("data-asset-id","item108");
    expect(screen.getByRole("button",{name:"第 5 页"})).toHaveAttribute("aria-current","page");
    fireEvent.click(screen.getByRole("button",{name:"上一页"}));
    expect(navigate.mock.lastCall?.[0]).toContain("page=4");
    const jump=screen.getByRole("spinbutton",{name:"跳至页码"});
    fireEvent.change(jump,{target:{value:"8"}});
    fireEvent.submit(jump.closest("form")!);
    const url=new URL(navigate.mock.lastCall?.[0],"http://localhost");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({type:"image",q:"作品",page:"8"});
    expect(url.searchParams.has("item")).toBe(false);
    deep.unmount();
    const missing=await renderAssets({viewModel,item:"missing"});
    expect(screen.getByText(/未找到该素材/)).toBeInTheDocument();
    expect(missing.container.querySelector('[data-slot=asset-detail-panel]')?.getAttribute("data-asset-id")).toBeFalsy();
  });

  it("25条素材在12条分页下正确显示中间页和末页边界", async () => {
    const vm = buildAssetsViewModel();
    const assets = Array.from({ length: 25 }, (_, index) => ({
      ...vm.assets[0]!, id: `pagination-${String(index).padStart(2, "0")}`,
      name: `分页素材 ${index}`, type: "image" as const,
    }));
    const middle = await renderAssets({ viewModel: { ...vm, assets }, type: "image", q: "分页素材", page: "2", pageSize: "12" });
    expect(middle.container.querySelectorAll('[data-slot="asset-card"]')).toHaveLength(12);
    expect(screen.getByRole("button", { name: "第 2 页" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("button", { name: "下一页" })).toBeEnabled();
    middle.unmount();
    const last = await renderAssets({ viewModel: { ...vm, assets }, type: "image", q: "分页素材", page: "3", pageSize: "12" });
    expect(last.container.querySelectorAll('[data-slot="asset-card"]')).toHaveLength(1);
    expect(screen.getByRole("button", { name: "下一页" })).toBeDisabled();
  });

  it("removed the fabricated decorative controls (filter chips / batch menu / view toggle)", async () => {
    const { container } = await renderAssets();
    // The 5 fake filter chips + 清除筛选 are gone.
    expect(
      container.querySelector('[data-slot="assets-filter-type"]'),
    ).toBeNull();
    expect(
      container.querySelector('[data-slot="assets-filter-source"]'),
    ).toBeNull();
    expect(
      container.querySelector('[data-slot="assets-filter-clear"]'),
    ).toBeNull();
    // The 批量操作 menu, view toggle, and sort select are gone.
    expect(
      container.querySelector('[data-slot="assets-batch-button"]'),
    ).toBeNull();
    expect(
      container.querySelector('[data-slot="gallery-view-toggle"]'),
    ).toBeNull();
    expect(container.querySelector('[data-slot="gallery-sort"]')).toBeNull();
    expect(
      container.querySelector('[data-slot="gallery-select-all"]'),
    ).toBeNull();
  });

  it("renders the REAL gallery total count (not a fabricated number)", async () => {
    const vm = buildAssetsViewModel();
    const { container } = await renderAssets();
    const total = container.querySelector(
      '[data-slot="gallery-total-count"]',
    ) as HTMLElement;
    expect(total).not.toBeNull();
    expect(total.textContent).toBe(vm.assets.length.toLocaleString("en-US"));
  });
});


describe('T1341 原详情标签consumer三态',()=>{
 afterEach(()=>cleanup());
 it.each([{state:'known' as const,tags:[],text:'—'},{state:'known' as const,tags:['中文真实','原图保真'],text:'中文真实'},{state:'unavailable' as const,tags:[],text:'标签暂不可用'}])('原panel状态 $state $text 保预览/下载操作',async family=>{
  const vm=buildAssetsViewModel(),original=vm.assets[0]!;const asset={...original,tags:family.tags,tagsReadState:family.state};
  const {AssetDetailPanel}=await import('@/components/resources/asset-detail-panel');const {container}=render(<AssetDetailPanel asset={asset} usageHistory={[]}/>);const section=container.querySelector('[data-slot="asset-tags"]')!;expect(section.textContent).toContain(family.text);expect(container.querySelector('[data-slot="asset-detail-panel"]')?.getAttribute('data-asset-id')).toBe(asset.id);expect(container.querySelector('button[aria-label*="下载"],button[title*="下载"]')??screen.getByText('下载')).toBeTruthy();
 },180000);
 it('真实标签值参与既有q搜索且保同一详情标签',async()=>{
  const vm=buildAssetsViewModel(),first=vm.assets[0]!;const asset={...first,name:'没有搜索词的素材',description:'',tags:['T1341真实标签搜索'],tagsReadState:'known' as const};const {container}=await renderAssets({viewModel:{...vm,assets:[asset]},q:'T1341真实标签搜索'});expect(container.querySelector(`[data-asset-id="${asset.id}"]`)).toBeTruthy();expect(container.querySelector('[data-slot="asset-tags"]')?.textContent).toContain('T1341真实标签搜索');
 },180000);
});
