/**
 * Assets Center page (Task 20 / page-specs §12).
 *
 * The `/assets` global resource-center landing page. Composes, in spec
 * order (page-specs §12 "组件树"):
 *
 *   AssetsPage
 *   ├── AssetToolbar           (search + filter + upload affordances)
 *   ├── assets-page-body
 *   │   ├── assets-left-rail
 *   │   │   ├── AssetTypeSidebar   (page-internal; distinct `data-slot`
 *   │   │   │                       from the global Sidebar — page-specs §12
 *   │   │   │                       invariant: "页面内部存在素材类型窄栏，
 *   │   │   │                       不可与全局 Sidebar 混淆")
 *   │   │   └── StorageUsageCard   (page-internal; sits at the bottom
 *   │   │                            of the in-page left rail — matches
 *   │   │                            reference "左下保留存储空间卡")
 *   │   └── AssetsInteractiveRegion
 *   │       ├── AssetGallery       (GalleryControls + AssetCardGrid +
 *   │       │                       Pagination — three-column grid)
 *   │       └── AssetDetailPanel   (MediaPreview + AssetActions +
 *   │                               AssetMetadata + Tags + UsageHistory;
 *   │                               fixed right-rail — NOT a dialog/modal
 *   │                               per page-specs §12 "禁止改变")
 *
 * The page is a Server Component (page-specs §12 + D-003 default).
 * Selection of the currently-active asset requires local UI state, so
 * a single Client island (`AssetsInteractiveRegion` in
 * `./assets-interactive-region.tsx`) hosts the card grid AND the
 * detail panel. The toolbar + type sidebar + storage card are pure
 * Server Components.
 *
 * Layout invariants (page-specs §12 + D-003):
 *  - Header region is in `global` mode with page title "素材中心"
 *    (configured by `(creator)/shell-router.tsx`).
 *  - The shared Sidebar uses the approved `storage` contextual-card
 *    variant (D-003). The page itself does NOT render the global
 *    Sidebar — that lives in `(creator)/layout.tsx`.
 *  - The AssetTypeSidebar is page-internal; it is rendered INSIDE the
 *    page content region with a distinct `data-slot` ("asset-type-
 *    sidebar") so it can never be confused with the global Sidebar
 *    ("app-sidebar").
 *  - The AssetGallery is a three-column grid (page-specs §12:
 *    "中央保持三列素材卡网格").
 *  - The AssetDetailPanel is mounted as a fixed right-rail — never as
 *    a dialog/modal (page-specs §12: "不把详情面板改成弹窗").
 *  - Media thumbnails are deterministic per asset type — video,
 *    image, audio, and document each render a distinct, reproducible
 *    thumbnail token. No `Date.now`/`Math.random` is used.
 *  - There is no folder-tree / folder-hierarchy navigation
 *    (page-specs §12 "禁止改变": "不增加文件夹层级导航").
 */

import * as React from "react";
import styles from "./assets-workspace.module.css";
import Link from "next/link";

import { SectionCard } from "@/components/project/section-card";
import { ProgressBar } from "@/components/project/progress-bar";
import { ErrorState } from "@/components/state/page-state";
import type { ViewModelError } from "@/types/view-models";
import type { AssetType } from "@/types/domain";
import {
  AssetsInteractiveRegion,
  type ProjectOption,
} from "./assets-interactive-region";
import { AssetUploadButton } from "./asset-upload-button";
import { AssetsToolbarSearch, CurrentAssetTypeLink } from "./assets-toolbar-search";
import { buildAssetsViewModelReal, type AssetsRouteViewModel } from "./assets-data";
// [T-381] 统一「按新旧」排序(独立模块,client 岛也用,勿并回本文件 —— server-only 链)。
import { sortAssetsByNewest } from "./assets-sort";

import {ASSET_TYPES,TYPE_LABEL,buildAssetsHref,galleryRequest,galleryScope,
  type GalleryScope,type GallerySearch,type PageInfo} from "./assets-gallery";

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export interface AssetsPageProps extends GallerySearch {
  readonly pageInfo?:PageInfo;
  /**
   * The REAL Assets Center ViewModel, produced by the route from a
   * session-scoped contract client (`buildAssetsViewModelReal`). Also the
   * test-override seam: when provided, the page renders it directly and does
   * NOT issue a network read (SSR stays deterministic, F4). An empty
   * `viewModel.assets` renders the honest 空态 gallery (a fresh account sees
   * its own emptiness, not another user's seed).
   */
  readonly viewModel?: AssetsRouteViewModel;
  /**
   * The 附到项目 picker source (real `projects.list`), passed by the route
   * alongside `viewModel`. When omitted (test seam), the picker is empty.
   */
  readonly projects?: ReadonlyArray<ProjectOption>;
  /**
   * Tri-state read outcome. `"error"` makes the page render an error state
   * instead of a (fabricated) gallery — a read failure is NOT dressed as data.
   * Defaults to `"ready"` so the test/fixture seam renders the gallery.
   */
  readonly state?: "ready" | "error";
  /** Error payload rendered when `state === "error"`. */
  readonly error?: ViewModelError;
  /** `?type=` — asset-type filter (one of FILTERABLE_TYPES, or undefined = all). */
  readonly type?: string;
  /** `?q=` — name/description/tag substring filter. */
  readonly q?: string;
  /** `?page=` — 1-based gallery page (real `assets.list` paging). */
  readonly page?: string;
  /** `?pageSize=` — gallery page size (real `assets.list` paging). */
  readonly pageSize?: string;
}

export interface AssetsViewModel {
  readonly assets: ReadonlyArray<AssetSummary>;
  readonly typeCounts: ReadonlyArray<AssetTypeCount>;
  readonly usageHistory: ReadonlyArray<AssetUsageRow>;
  readonly storage: StorageUsage;
  // [T-248 批B] 回收站行(assets.list?status=deleted 真读)。可选:fixture / 旧
  // 测试 seam 不传 = 空回收站,行为不变。
  readonly trashedAssets?: ReadonlyArray<AssetSummary>;
}

export interface AssetSummary {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly type: AssetType;
  readonly mimeType: string;
  readonly fileSizeBytes: number;
  readonly missingFile?: boolean;
  readonly width: number | null;
  readonly height: number | null;
  readonly durationMs: number | null;
  readonly tags: ReadonlyArray<string>;
  readonly tagsReadState?: "known" | "unavailable";
  readonly thumbnailToken: string;
  readonly updatedAt: string;
  // [T-381] 入库时间(assetResource.createdAt)—— 素材中心统一「按新旧」排序的键
  // (asset 无「作品发布时间」字段,createdAt = 该素材进库的时间,最贴近作品新旧)。
  // 可选:旧 fixture/测试 seam 不带时回退 updatedAt 排序。
  readonly createdAt?: string;
  // [T-051 2e] 收藏痕迹(assets.favorite.toggle 写库的 isFavorite 读回)。
  readonly isFavorite?: boolean;
  // [T-146 切片 a] 文档抽取投影(仅 document;非文档缺省)。详情面板据此显资料要点卡 / 诚实失败提示。
  readonly extractStatus?: string | null;
  readonly materialSummary?: {
    readonly keyPoints?: ReadonlyArray<string>;
    readonly facts?: ReadonlyArray<string>;
    readonly sellingPoints?: ReadonlyArray<string>;
  } | null;
  readonly extractedText?: string | null;
  readonly sourceUrl?: string | null;
}

export interface AssetTypeCount {
  readonly type: AssetType;
  readonly label: string;
  readonly count: number;
  readonly tone: "neutral" | "brand" | "success" | "warning" | "info";
}

export interface AssetUsageRow {
  readonly id: string;
  readonly assetId: string;
  /** [T-060③b] 按项目分组用(文件夹视图的分组键)。 */
  readonly projectId: string;
  readonly projectTitle: string;
  readonly note: string;
  readonly dateLabel: string;
}

export interface StorageUsage {
  readonly usedBytes: number;
  readonly totalBytes: number;
  readonly usedLabel: string;
  readonly totalLabel: string;
}

// ---------------------------------------------------------------------------
// Derived gallery state (Plan D1)
// ---------------------------------------------------------------------------
//
interface GalleryState {
  readonly scope: GalleryScope;
  readonly generalCount?: number;
  readonly assets: ReadonlyArray<AssetSummary>;
  readonly totalCount: number;
  readonly currentPage: number;
  readonly pageSize: number;
  readonly totalPages: number;
  readonly activeType: AssetType | null;
  readonly query: string;
  readonly typeCounts: ReadonlyArray<{ readonly type: AssetType; readonly label: string; readonly count: number }>;
  readonly projects: ReadonlyArray<ProjectOption>;
}

function deriveGallery(
  vm: AssetsRouteViewModel,projects: readonly ProjectOption[],params:GallerySearch,info?:PageInfo,
): GalleryState {
  const request=galleryRequest(params);
  const {type,q:query,pageSize}=request;
  const activeType=type ?? null;
  const scope=galleryScope(params);
  const all=scope.view==="trash" ? vm.trashedAssets ?? [] : vm.assets;
  if (info) {
    return {assets:all,projects,query,activeType,scope,pageSize:info.pageSize,currentPage:info.page,
      totalPages:Math.max(1,Math.ceil((info.projectTotal ?? info.total)/info.pageSize)),totalCount:info.total,
      typeCounts:vm.typeCounts,generalCount:info.generalCount};
  }

  // 无新接口的版本仍可读取全集。先按项目、类型、名称、描述和标签确定范围，再切页。
  const needle=query.toLowerCase();
  let filtered=sortAssetsByNewest(all).filter(a=>
    (!type || type===a.type) && (!needle || [a.name,a.description,...a.tags].join(" ").toLowerCase().includes(needle)));
  let options=projects;
  let generalCount:number|undefined;
  if (scope.view==="byProject") {
    const ids=new Set(filtered.map(a=>a.id));
    const groups=new Map(projects.map(p=>[p.id,{...p,ids:new Set<string>()}]));
    const linked=new Set<string>();
    for (const link of vm.usageHistory) {
      if (!ids.has(link.assetId)) continue;
      const group = groups.get(link.projectId) ?? {id:link.projectId,title:link.projectTitle,ids:new Set<string>()};
      group.ids.add(link.assetId);
      groups.set(group.id,group);
      linked.add(link.assetId);
    }
    options=Array.from(groups.values(),({id,title,ids})=>({id,title,count:ids.size}));
    generalCount=ids.size-linked.size;
    if (scope.unfiled) filtered=filtered.filter(a=>!linked.has(a.id));
    else if (scope.projectId) {
      const selected=groups.get(scope.projectId);
      filtered=filtered.filter(a=>selected?.ids.has(a.id));
    }
  }
  const totalCount=filtered.length;
  const directory = scope.view==="byProject" && !scope.projectId && !scope.unfiled;
  const totalPages=Math.max(1,Math.ceil((directory ? options.length : totalCount)/pageSize));
  const index=!directory && scope.itemId ? filtered.findIndex(a=>a.id===scope.itemId) : -1;
  const currentPage=index>=0 ? Math.floor(index/pageSize)+1 : Math.min(request.page,totalPages);
  const typeCounts=ASSET_TYPES.map(type=>({type,label:TYPE_LABEL[type],count:all.filter(a=>a.type===type).length}));
  return {
    assets:directory ? [] : filtered.slice((currentPage-1)*pageSize,currentPage*pageSize),
    projects:directory ? options.slice((currentPage-1)*pageSize,currentPage*pageSize) : options,scope,generalCount,
    totalCount,totalPages,currentPage,pageSize,query,activeType,typeCounts,
  };
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export async function AssetsPage({
  viewModel,
  projects: projectsProp,
  state = "ready",
  error,
  pageInfo,
  ...params
}: AssetsPageProps = {}) {
  // GAP-AST-tristate: the route (server component) resolves the session, builds
  // the REAL VM with a session-scoped client via `buildAssetsViewModelReal`, and
  // passes `viewModel` + `projects` + `state`/`error` here. The `viewModel?`
  // prop is also the test/fixture seam (deterministic SSR, F4). When NOTHING is
  // passed (e.g. no-session SSR/test direct render), we degrade to the singleton
  // client build — the fixture seam — so the page still renders.
  let vm: AssetsRouteViewModel;
  let projects: ReadonlyArray<ProjectOption>;
  let resolvedState: "ready" | "error" = state;
  let resolvedError: ViewModelError | undefined = error;
  if (viewModel === undefined) {
    const real = await buildAssetsViewModelReal();
    vm = real.viewModel;
    projects = real.projects.map((p) => ({ id: p.id, title: p.title }));
    resolvedState = real.state;
    resolvedError = real.error;
  } else {
    vm = viewModel;
    projects = projectsProp ?? [];
  }

  // Error tri-state: a real read failure renders an honest error state — never a
  // fabricated gallery. The toolbar stays so the page chrome is intact.
  if (resolvedState === "error") {
    return (
      <main
        data-app="creatoros"
        data-page="assets"
        data-assets-id="assets-root"
        data-page-state="error"
        className={styles.page}
      >
        <header><h1 className="text-2xl font-semibold">素材中心</h1></header>
      <AssetToolbar query={(params.q ?? "").trim()} activeType={galleryRequest(params).type ?? null} scope={galleryScope(params)} />
        <ErrorState error={resolvedError ?? null} />
      </main>
    );
  }

  const gallery = deriveGallery(vm,projects,params,pageInfo);
  // 跨组由外层路由重置。只切页或切视图时保留工具栏里的未提交搜索与上传。
  const pageKey = params.item && gallery.assets.some(asset => asset.id === params.item)
    ? String(gallery.currentPage) : params.page ?? "1";
  const total = gallery.typeCounts.reduce((sum,row)=>sum+row.count,0);

  return (
    <main
      data-app="creatoros"
      data-page="assets"
      data-assets-id="assets-root"
      data-page-state={total === 0 ? "empty" : "default"}
      className={styles.page}
    >
      <header><h1 className="text-2xl font-semibold">素材中心</h1></header>
      <AssetToolbar query={gallery.query} activeType={gallery.activeType} scope={gallery.scope} pageSize={params.pageSize ? gallery.pageSize : undefined} />
      <div
        data-slot="assets-page-body" data-studio-layout="library"
        className="grid grid-cols-1 gap-card-gap lg:grid-cols-[216px_minmax(0,1fr)]"
      >
        <div
          data-slot="assets-left-rail"
          className="flex flex-col gap-card-gap"
        >
          <AssetTypeSidebar
            typeCounts={gallery.typeCounts}
            totalCount={total}
            scope={gallery.scope}
            pageSize={params.pageSize ? gallery.pageSize : undefined}
            activeType={gallery.activeType}
            query={gallery.query}
          />
          <details className={styles.storage}>
            <summary>存储空间</summary>
            {vm.storage instanceof Promise ? (
              <React.Suspense fallback={<span role="status">正在读取存储用量…</span>}>
                <PendingStorageUsage storage={vm.storage} />
              </React.Suspense>
            ) : <StorageUsageCard storage={vm.storage} />}
          </details>
        </div>
        <AssetsInteractiveRegion
          key={JSON.stringify([gallery.scope.view, gallery.scope.projectId, gallery.scope.unfiled,
            gallery.activeType, gallery.query, gallery.pageSize, pageKey])}
          viewModel={{assets:vm.assets,trashedAssets:vm.trashedAssets,usageHistory:vm.usageHistory}}
          gallery={gallery}
        />
      </div>
    </main>
  );
}

// ---------------------------------------------------------------------------
// AssetToolbar — wired search + upload (Plan D1)
// ---------------------------------------------------------------------------
//
// The 5 fabricated filter chips (类型/来源/项目/标签/更多筛选) and the 批量操作 ▾
// menu were removed: `assets.list` backs none of them, so they were pure
// decoration. Real type filtering lives in the type sidebar (`?type=`), real
// search is the wired `AssetsToolbarSearch` island (`?q=`).

function AssetToolbar({
  query,
  activeType,
  scope,
  pageSize,
}: {
  readonly scope?:GalleryScope;
  readonly pageSize?:number;
  readonly query: string;
  readonly activeType: AssetType | null;
}) {
  return (
    <div
      data-slot="asset-toolbar"
      aria-label="素材中心工具栏"
      className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3"
    >
      <div
        data-slot="assets-toolbar-filters"
        className="flex flex-wrap items-center gap-2"
      >
        <AssetsToolbarSearch
          scope={scope}
          pageSize={pageSize}
          query={query}
          activeType={activeType}
        />
      </div>
      <div
        data-slot="assets-toolbar-actions"
        className="flex flex-wrap items-center gap-2"
      >
        <AssetUploadButton />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// AssetTypeSidebar — page-internal; DISTINCT from the global Sidebar
// ---------------------------------------------------------------------------

type SidebarIcon =
  | "all"
  | "video"
  | "image"
  | "audio"
  | "document"
  | "cover"
  | "broll"
  | "screenshot"
  | "screen-recording"
  | "favorites"
  | "trash";

const TYPE_ICON: Record<AssetType, SidebarIcon> = {
  image: "image",
  video: "video",
  audio: "audio",
  document: "document",
  subtitle: "document",
};

interface AssetTypeSidebarProps {
  readonly scope?:GalleryScope;
  readonly pageSize?:number;
  readonly typeCounts: ReadonlyArray<{
    readonly type: AssetType;
    readonly label: string;
    readonly count: number;
  }>;
  readonly totalCount: number;
  readonly activeType: AssetType | null;
  readonly query: string;
}

// Plan D1: the type rows are REAL filter links. Each navigates `?type=<type>`
// (preserving the active `?q=`), the server re-reads + re-derives the gallery,
// and the counts come from the real `assets.list` rows — no fabricated numbers.
// The fabricated 截图/录屏/封面/B-roll/我的收藏/回收站 rows + the duplicate search
// field were removed: `assets.list` backs none of them.
function AssetTypeSidebar({
  typeCounts,
  totalCount,
  activeType,
  query,scope,pageSize,
}: AssetTypeSidebarProps) {
  const hrefFor = (type:AssetType|null) => buildAssetsHref({activeType:type,query,pageSize,
    scope:scope ? {...scope,returnPage:1,returnItem:undefined} : undefined});
  const entries: ReadonlyArray<{
    readonly id: string;
    readonly type: AssetType | null;
    readonly label: string;
    readonly count: number;
    readonly icon: SidebarIcon;
  }> = [
    { id: "all", type: null, label: "全部素材", count: totalCount, icon: "all" },
    ...typeCounts.map((entry) => ({
      id: entry.type,
      type: entry.type,
      label: entry.label,
      count: entry.count,
      icon: TYPE_ICON[entry.type],
    })),
  ];
  return (
    <aside
      data-slot="asset-type-sidebar"
      aria-label="素材类型"
      className="flex h-fit flex-col gap-3 rounded-card border border-border bg-surface p-2.5"
    >
      <section data-slot="asset-filter-type" className="flex flex-col gap-1">
        <h2 className="px-2 py-1 text-[13px] font-medium text-foreground">
          素材类型
        </h2>
        <ul data-slot="asset-type-list" className="flex flex-col gap-0.5">
          {entries.map((entry) => {
            const active = entry.type === activeType;
            const TypeLink = active ? CurrentAssetTypeLink : Link;
            return (
              <li key={entry.id}>
                <TypeLink
                  prefetch={false}
                  href={hrefFor(entry.type)}
                  data-asset-type={entry.id}
                  data-slot="asset-type-row"
                  data-type-count={entry.count}
                  aria-current={active ? "true" : undefined}
                  className={
                    "flex h-8 w-full items-center justify-between rounded-control px-2 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 " +
                    (active
                      ? "bg-brand-soft font-medium text-brand"
                      : "text-muted-foreground hover:bg-muted hover:text-foreground")
                  }
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <SidebarGlyph icon={entry.icon} />
                    <span className="truncate">{entry.label}</span>
                  </span>
                  <span className="shrink-0 font-mono tabular-nums text-[11px] text-muted-foreground">
                    {entry.count.toLocaleString("en-US")}
                  </span>
                </TypeLink>
              </li>
            );
          })}
        </ul>
      </section>
    </aside>
  );
}

function SidebarGlyph({ icon }: { icon: SidebarIcon }) {
  const baseClass = "flex size-4 shrink-0 items-center justify-center text-current";
  switch (icon) {
    case "all":
      return (
        <span aria-hidden="true" className={baseClass}>
          <span className="grid grid-cols-2 grid-rows-2 gap-0.5">
            <span className="block size-1.5 rounded-[1.5px] bg-current" />
            <span className="block size-1.5 rounded-[1.5px] bg-current" />
            <span className="block size-1.5 rounded-[1.5px] bg-current" />
            <span className="block size-1.5 rounded-[1.5px] bg-current" />
          </span>
        </span>
      );
    case "video":
      return (
        <svg
          aria-hidden="true"
          viewBox="0 0 16 16"
          className={baseClass}
          fill="none"
          stroke="currentColor"
          strokeWidth={1.4}
        >
          <rect x={2} y={3.5} width={9} height={9} rx={1.2} />
          <path d="M11 6.5 L14 4.5 L14 11.5 L11 9.5 Z" fill="currentColor" stroke="none" />
        </svg>
      );
    case "image":
      return (
        <svg
          aria-hidden="true"
          viewBox="0 0 16 16"
          className={baseClass}
          fill="none"
          stroke="currentColor"
          strokeWidth={1.4}
        >
          <rect x={2} y={3} width={12} height={10} rx={1.2} />
          <circle cx={6.2} cy={7} r={1.2} fill="currentColor" stroke="none" />
          <path d="M2 12 L6 8.5 L9 11 L11.5 9 L14 12" />
        </svg>
      );
    case "audio":
      return (
        <svg
          aria-hidden="true"
          viewBox="0 0 16 16"
          className={baseClass}
          fill="none"
          stroke="currentColor"
          strokeWidth={1.4}
        >
          <path d="M3 11 V6 M6 13 V4 M9 11 V6 M12 9 V8" />
        </svg>
      );
    case "screenshot":
      return (
        <svg
          aria-hidden="true"
          viewBox="0 0 16 16"
          className={baseClass}
          fill="none"
          stroke="currentColor"
          strokeWidth={1.4}
        >
          <rect x={2} y={2.5} width={12} height={11} rx={1.2} />
          <rect x={4.5} y={5} width={7} height={6} rx={0.6} />
        </svg>
      );
    case "screen-recording":
      return (
        <svg
          aria-hidden="true"
          viewBox="0 0 16 16"
          className={baseClass}
          fill="none"
          stroke="currentColor"
          strokeWidth={1.4}
        >
          <rect x={2} y={3.5} width={9} height={9} rx={1.2} />
          <path d="M11 6.5 L14 4.5 L14 11.5 L11 9.5 Z" fill="currentColor" stroke="none" />
          <circle cx={13} cy={3} r={1.5} fill="currentColor" stroke="none" />
        </svg>
      );
    case "document":
      return (
        <svg
          aria-hidden="true"
          viewBox="0 0 16 16"
          className={baseClass}
          fill="none"
          stroke="currentColor"
          strokeWidth={1.4}
        >
          <path d="M3.5 2 H9.5 L12.5 5 V14 H3.5 Z" />
          <path d="M9.5 2 V5 H12.5" />
          <path d="M5.5 8 H10.5 M5.5 10.5 H8" />
        </svg>
      );
    case "cover":
      return (
        <svg
          aria-hidden="true"
          viewBox="0 0 16 16"
          className={baseClass}
          fill="none"
          stroke="currentColor"
          strokeWidth={1.4}
        >
          <rect x={2} y={2.5} width={12} height={11} rx={1.2} />
          <rect x={4} y={4.5} width={8} height={4} rx={0.6} />
          <path d="M4 11 L6.5 9 L9 10.5 L12 8.5" />
        </svg>
      );
    case "broll":
      return (
        <svg
          aria-hidden="true"
          viewBox="0 0 16 16"
          className={baseClass}
          fill="none"
          stroke="currentColor"
          strokeWidth={1.4}
        >
          <circle cx={8} cy={8} r={5.5} />
          <path d="M6.5 6 L11 8 L6.5 10 Z" fill="currentColor" stroke="none" />
        </svg>
      );
    case "favorites":
      return (
        <svg
          aria-hidden="true"
          viewBox="0 0 16 16"
          className={baseClass}
          fill="none"
          stroke="currentColor"
          strokeWidth={1.4}
        >
          <path d="M8 2.5 L9.85 6 L13.5 6.5 L10.75 9 L11.5 12.5 L8 10.8 L4.5 12.5 L5.25 9 L2.5 6.5 L6.15 6 Z" />
        </svg>
      );
    case "trash":
      return (
        <svg
          aria-hidden="true"
          viewBox="0 0 16 16"
          className={baseClass}
          fill="none"
          stroke="currentColor"
          strokeWidth={1.4}
        >
          <path d="M3 4 H13 M5.5 4 V2.5 H10.5 V4 M4.5 4 L5 13.5 H11 L11.5 4" />
        </svg>
      );
  }
}

// ---------------------------------------------------------------------------
// StorageUsageCard — storage usage summary
// ---------------------------------------------------------------------------
//
// page-specs §12: "左下保留存储空间卡".

interface StorageUsageCardProps {
  readonly storage: StorageUsage;
}

async function PendingStorageUsage({storage}:{storage:Promise<StorageUsage>}) {
  return <StorageUsageCard storage={await storage} />;
}

function StorageUsageCard({ storage }: StorageUsageCardProps) {
  // [T-196] totalBytes 未知(0,真实磁盘容量读失败/降级)时**不显百分比**——原来以 used 自身为
  //   max → pct 恒 100%,进度条拉满 + 「使用率 100%」是误导(看着像磁盘满了,实际只用了几百KB)。
  //   诚实处理:有真容量才显「已用/总量 + 百分比条」;没有就只显「已使用 X GB」,不摆假分母/假满条。
  const hasTotal = storage.totalBytes > 0 && storage.totalLabel.length > 0;
  const pct = hasTotal
    ? Math.min(100, Math.max(0, Math.round((storage.usedBytes / storage.totalBytes) * 100)))
    : null;
  return (
    <SectionCard
      title="存储空间"
      description="本地素材库使用情况"
      contentClassName="flex flex-col gap-1.5"
    >
      <div data-slot="storage-usage-card" className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between text-xs">
          <span className="text-muted-foreground">已使用</span>
          <span className="font-mono tabular-nums text-foreground">
            {hasTotal
              ? `${storage.usedLabel} / ${storage.totalLabel}`
              : storage.usedLabel}
          </span>
        </div>
        {pct !== null ? (
          <ProgressBar
            value={pct}
            showValue
            label="素材库存储使用率"
            tone="brand"
          />
        ) : (
          // 磁盘总容量未知 → 不显误导的百分比条,给一句诚实说明。
          <p className="text-[11px] text-muted-foreground">
            磁盘总容量未知,仅显示已用量
          </p>
        )}
        <p className="text-[11px] text-muted-foreground">
          {/* ASSET-17:去掉"自动同步已开启"假文案(无同步机制支撑)。 */}
          个人本地素材库
        </p>
      </div>
    </SectionCard>
  );
}
