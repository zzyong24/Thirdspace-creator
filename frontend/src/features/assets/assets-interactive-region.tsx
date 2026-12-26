"use client";
import { formatLocalDay } from "@/lib/date-time";

/**
 * `AssetsInteractiveRegion` is the Client island for the Assets Center
 * page (Task 20 / page-specs §12).
 *
 * Selection of the currently-active asset requires local UI state, so
 * the gallery (3-col grid + pagination) and the fixed right-rail
 * detail panel live together in this single Client island. The page
 * (`assets-page.tsx`) stays a Server Component.
 *
 * The island renders:
 *  - GalleryControls (view toggle + sort),
 *  - AssetCardGrid (three-column grid of AssetCard),
 *  - Pagination (page-specs §12),
 *  - AssetDetailPanel (MediaPreview + AssetActions + AssetMetadata +
 *    Tags + UsageHistory; fixed right-rail — NOT a dialog/modal).
 *
 * Determinism: every visual is rendered from props derived from
 * canonical fixtures. No `Date.now`/`Math.random`/network.
 */

import * as React from "react";
import { Folder, FolderOpen } from "lucide-react";
import { useRouter } from "next/navigation";

import { client } from "@/lib/contract-client";
import { fetchCreatorApi } from "@/lib/http-transport";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { AssetCard } from "@/components/resources/asset-card";
import { AssetDetailPanel } from "@/components/resources/asset-detail-panel";
import type { AssetSummary, AssetsViewModel } from "./assets-page";
// [T-381] 统一「按新旧」排序(独立模块;从 assets-page 直导会拖 server-only 链进 client)。
import {buildAssetsHref,type GalleryScope} from "./assets-gallery";
import { sortAssetsByNewest } from "./assets-sort";

// A project the user can attach an asset to (用料链 consumption from the library).
export interface ProjectOption {
  readonly count?:number;
  readonly id: string;
  readonly title: string;
}

// Plan D1: the derived gallery the page hands to the island — filtered + paged
// REAL `assets.list` rows, real paging meta, and the projects picker source.
export interface GalleryProps {
  readonly scope?: GalleryScope;
  readonly generalCount?: number;
  readonly assets: ReadonlyArray<AssetSummary>;
  readonly totalCount: number;
  readonly currentPage: number;
  readonly pageSize: number;
  readonly totalPages: number;
  readonly activeType: string | null;
  readonly query: string;
  readonly projects: ReadonlyArray<ProjectOption>;
}

// ---------------------------------------------------------------------------
// AssetsInteractiveRegion
// ---------------------------------------------------------------------------

interface AssetsInteractiveRegionProps {
  readonly viewModel: Pick<AssetsViewModel, "assets" | "trashedAssets" | "usageHistory">;
  // Optional so the unit test (which passes only `viewModel`) keeps rendering
  // the full fixture list, page 1, no filter — its DOM-shape assertions hold.
  readonly gallery?: GalleryProps;
}

function subscribeToHistory(onChange: () => void) {
  window.addEventListener("popstate", onChange);
  return () => window.removeEventListener("popstate", onChange);
}

// 同页只改地址和本地选中态，不为点卡片再请求整页。浏览器前进、后退或
// 从其他页恢复时，缓存的服务端 props 可能仍是点击前的 item，以当前地址为准。
function useAssetSelection(scope?: GalleryScope) {
  const initialId = scope?.itemId ?? null;
  const [local, setLocal] = React.useState<{ initialId: string | null; id: string } | null>(null);
  if (local && local.initialId !== initialId) setLocal(null);
  const selectedId = React.useSyncExternalStore(
    subscribeToHistory,
    () => scope && window.location.pathname === "/assets"
      ? new URLSearchParams(window.location.search).get("item") || null
      : local?.id ?? initialId,
    () => initialId,
  );
  const select = React.useCallback((id: string) => {
    if (scope && window.location.pathname === "/assets") {
      const url = new URL(window.location.href);
      if (url.searchParams.get("item") === id) return;
      url.searchParams.set("item", id);
      window.history.pushState(null, "", url.pathname + url.search + url.hash);
    }
    setLocal({ initialId, id });
  }, [scope, initialId]);
  return { selectedId, select };
}

export function AssetsInteractiveRegion({
  viewModel,
  gallery,
}: AssetsInteractiveRegionProps) {
  // When the page supplies a derived gallery, render its filtered+paged rows
  // (already newest-first per [T-381]); otherwise (tests) fall back to the
  // whole view-model list, sorted newest-first for the same 统一新旧序。
  const allAssets = React.useMemo(
    // 不信任上游输入顺序：服务端分页、客户端刷新和测试 seam 都在这里经过同一个
    // createdAt DESC + id ASC 规则，避免 gallery 存在时绕过排序导致每次进来顺序变化。
    () => sortAssetsByNewest(gallery?.assets ?? viewModel.assets),
    [gallery?.assets, viewModel.assets],
  );
  // [T-060③b] 视图切换:全部 | 按项目(项目=文件夹,点进去看该项目素材)。
  // 分组键来自 usageHistory(material_links 反查):asset ∈ 其挂过的每个项目;
  // 没挂任何项目的进「通用素材」组(素材中心直传的那批)。
  // [T-248 批B] 新增「回收站」视图:assets.list?status=deleted 真读的已回收素材,
  // 每项带「还原」(assets.restore)—— 补上 trash 之后看得见、回得来的闭环。
  const [localView, setView] = React.useState<"all" | "byProject" | "trash">("all");
  const scope=gallery?.scope;
  const view=scope?.view ?? localView;
  // [T-381] 分页回收站的 gallery.assets 已是本页回收行，只对旧入口单独排序。
  const trashRows = React.useMemo(
    () => scope ? allAssets : sortAssetsByNewest(viewModel.trashedAssets ?? []),
    [scope, allAssets, viewModel.trashedAssets],
  );
  const [localProjectId, setOpenProjectId] = React.useState<string | null>(null);
  const openProjectId = scope ? (scope.unfiled ? "__general__" : scope.projectId ?? null) : localProjectId;
  const projectGroups = React.useMemo(() => {
    if (scope) return {
      groups:(gallery?.projects ?? []).map(p=>({projectId:p.id,title:p.title,count:p.count ?? 0,assetIds:new Set<string>()})),
      generalCount:gallery?.generalCount ?? 0,linked:new Set<string>(),
    };
    const byProject = new Map<
      string,
      { title: string; assetIds: Set<string> }
    >();
    for (const row of viewModel.usageHistory) {
      const g = byProject.get(row.projectId) ?? {
        title: row.projectTitle,
        assetIds: new Set<string>(),
      };
      g.assetIds.add(row.assetId);
      byProject.set(row.projectId, g);
    }
    const linked = new Set(
      viewModel.usageHistory.map((r) => r.assetId),
    );
    const general = allAssets.filter((a) => !linked.has(a.id));
    const groups = [...byProject.entries()].map(([projectId, g]) => ({
      projectId,
      title: g.title,
      count: [...g.assetIds].filter((id) =>
        allAssets.some((a) => a.id === id),
      ).length,
      assetIds: g.assetIds,
    }));
    return { groups, generalCount: general.length, linked };
  }, [viewModel.usageHistory, allAssets,scope,gallery?.projects,gallery?.generalCount]);
  const galleryAssets = React.useMemo(() => {
    if (scope || view !== "byProject" || !openProjectId) return allAssets;
    if (openProjectId === "__general__") {
      return allAssets.filter((a) => !projectGroups.linked.has(a.id));
    }
    const g = projectGroups.groups.find((x) => x.projectId === openProjectId);
    return g ? allAssets.filter((a) => g.assetIds.has(a.id)) : allAssets;
  }, [view, openProjectId, allAssets, projectGroups,scope]);
  const { selectedId, select } = useAssetSelection(scope);
  const directory = view === "byProject" && !openProjectId;
  const showDetail = view !== "trash" && !directory;
  // 目录可能刚好因为调大容量缩成一页，仍需提供调回入口。
  const showPager = gallery && (view !== "trash" || scope) && (!directory ||
    (scope && (gallery.totalPages > 1 || gallery.projects.length > PAGE_SIZE_OPTIONS[0] || gallery.pageSize !== 24)));

  // Module 07 E3–E6 needs-backend detail-panel actions. Each calls its mapped
  // contract op over the typed client (→ /api/v1 dispatch → the same pglite
  // store the page reads), then router.refresh() so the gallery reflects the
  // mutation. Determinism: no Date.now/Math.random; signed URLs / object reads
  // are minted server-side by the AssetsService + MockObjectStorage.
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();

  // GAP-AST-1: an honest aria-live status line for the wired actions.
  // [T-231③] 复制链接已改常驻 disabled + 「规划中」徽标(asset-detail-panel.tsx),
  // 不再经此状态行播报。
  // 未指定 item 时，首项也有真实身份。刷新换了首项或撤销权限后，
  // 上一件素材的回执不能继续出现在新详情旁。
  const currentAsset = !showDetail ? null : selectedId
    ? galleryAssets.find(a => a.id === selectedId) ?? null
    : galleryAssets[0] ?? null;
  const currentId = currentAsset?.id ?? null;
  const [notice, setNotice] = React.useState<{
    view: typeof view; itemId: string | null; text: string; trashed: boolean;
  } | null>(null);
  const setActionStatus = React.useCallback((text: string, trashed = false) => {
    // 成功回收会让目标从列表消失，保留该回执直到用户重选素材。
    setNotice({ view, itemId: trashed ? selectedId : currentId, text, trashed });
  }, [view, selectedId, currentId]);
  if (notice && (notice.view !== view || notice.itemId !== (notice.trashed ? selectedId : currentId))) setNotice(null);
  const selected = !selectedId && notice?.trashed ? null : currentAsset;
  const missingItem = showDetail && selectedId && !selected && !notice?.trashed;

  // 深链可能只有 item。仅在当前页确认目标后补上页码，移走该项再刷新仍有落点。
  const locatedPage = scope?.itemId && scope.itemId === selected?.id ? gallery?.currentPage : undefined;
  React.useEffect(() => {
    if (!locatedPage || window.location.pathname !== "/assets") return;
    const url = new URL(window.location.href);
    if (url.searchParams.get("item") !== scope?.itemId ||
      Number(url.searchParams.get("page") ?? 1) === locatedPage) return;
    if (locatedPage === 1) url.searchParams.delete("page");
    else url.searchParams.set("page", String(locatedPage));
    window.history.replaceState(null, "", url.pathname + url.search + url.hash);
  }, [locatedPage, scope?.itemId]);

  function navigateTo(view:GalleryScope["view"],projectId?:string,unfiled=false) {
    if (!scope || !gallery) {
      setView(view);
      setOpenProjectId(unfiled ? "__general__" : projectId ?? null);
      return;
    }
    if (scope.view === view && scope.projectId === projectId && scope.unfiled === unfiled &&
      !missingItem && !notice?.trashed) return;
    const fromAll = scope.view === "all";
    const fromFolders = directory;
    const returnPage = fromAll ? gallery.currentPage : scope.returnPage;
    const returnSize = fromAll ? gallery.pageSize : scope.returnSize;
    const returnItem = fromAll ? (selectedId && selected ? selected.id : undefined) : scope.returnItem;
    const folderPage = fromFolders ? gallery.currentPage : scope.folderPage;
    const folderSize = fromFolders ? gallery.pageSize : scope.folderSize;
    const backToFolders = view === "byProject" && !projectId && !unfiled;
    const size = view === "all" ? returnSize : backToFolders ? folderSize : undefined;
    router.push(buildAssetsHref({
      activeType:gallery.activeType, query:gallery.query, pageSize:size ?? gallery.pageSize,
      scope:{view,projectId,unfiled,returnPage,returnSize,returnItem,folderPage,folderSize},
      page:view === "all" ? returnPage : backToFolders ? folderPage : 1,
    }));
  }

  // E3 下载: GET assets.get confirms ownership + currentFileId, but the real
  // signed URL points at `mock://object-storage` (no byte store this wave). We
  // do NOT fabricate a download — the op call is the wired part, and the status
  // line is honest that byte download is 规划中.
  // [T-055d SPEC §7.2] 下载做真:assets.downloadUrl 换签名 GET URL(local-fs = token 门
  // blob route)→ <a download> 触发浏览器保存对话框(下载 = 复制到用户选的位置)。
  const handleDownload = React.useCallback(
    (assetId: string) => {
      startTransition(async () => {
        try {
          const dto = (await client.getDownloadUrl({
            params: { assetId },
            query: undefined,
            body: undefined,
          })) as unknown as { url: string; fileName: string };
          const a = document.createElement("a");
          a.href = dto.url;
          a.download = dto.fileName || "download";
          document.body.appendChild(a);
          a.click();
          a.remove();
          setActionStatus(`已开始下载「${dto.fileName}」。`);
        } catch {
          setActionStatus("下载失败,文件可能已被移除,请刷新后重试。");
        }
      });
    },
    [setActionStatus],
  );

  // [T-381] 复制地址:/api/v1/local/path 解析该 asset 的本机绝对路径(media-root+
  // storageKey,route 侧 gate-F1 三重防护)→ 写剪贴板 → 状态行「已复制」。桌面版语义:
  // 路径只在本机有意义(用途:把原图路径喂给外部 AI 生图工具)。
  const handleCopyPath = React.useCallback(
    (assetId: string) => {
      startTransition(async () => {
        try {
          const res = await fetchCreatorApi("/api/v1/local/path", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ assetId }),
          });
          if (!res.ok) {
            setActionStatus(
              res.status === 404
                ? "复制地址失败：文件已不存在或不可访问。"
                : "复制地址失败，请重试。",
            );
            return;
          }
          const data = (await res.json()) as { path?: string };
          if (!data.path) {
            setActionStatus("复制失败,请重试。");
            return;
          }
          await navigator.clipboard.writeText(data.path);
          setActionStatus("已复制文件地址。");
        } catch {
          setActionStatus("复制失败,请重试。");
        }
      });
    },
    [setActionStatus],
  );

  // [T-055d/T-788 SPEC §7.2] 在系统文件管理器中显示；route 先做 gate-F1 三重路径防护，
  // 再按平台选择 Explorer / open / xdg-open。
  const handleReveal = React.useCallback(
    (assetId: string) => {
      startTransition(async () => {
        try {
          const res = await fetchCreatorApi("/api/v1/local/reveal", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ assetId }),
          });
          if (!res.ok) {
            // [T-133] route 的 error 是英文内部码(path rejected / unauthorized…),
            // 不直接渲给用户;按状态码给人话。dev 才留原始 error 进 console 排查。
            const data = (await res.json().catch(() => null)) as
              | { error?: string }
              | null;
            if (process.env.NODE_ENV !== "production") {
              console.error("[reveal] failed:", res.status, data?.error);
            }
            setActionStatus(
              res.status === 404
                ? "定位失败：文件已不存在或不可访问。"
                : "没能在文件管理器中显示，请重试。",
            );
            return;
          }
          setActionStatus("已在文件管理器中显示。");
        } catch {
          setActionStatus("没能在文件管理器中显示，请稍后重试。");
        }
      });
    },
    [setActionStatus],
  );

  // [T-231③] E4 复制链接:真实对象存储签名链接尚未接入,原实现往剪贴板写
  // `mock://` 死链误导用户。按钮改为常驻 disabled + 「规划中」徽标(见
  // asset-detail-panel.tsx),不再写剪贴板、不再发 assets.get。

  // E5 收藏 (Toggle favorite): REAL. POST assets.favorite.toggle flips the
  // asset's persisted isFavorite flag (replacing the old misleading
  // `assets.files.create { storageKey: favorites/... }` file-version hack), then
  // refreshes so the gallery reflects the new 收藏 state.
  const handleFavorite = React.useCallback(
    (assetId: string) => {
      startTransition(async () => {
        try {
          const updated = await client.toggleFavorite({
            params: { assetId },
            query: undefined,
            body: undefined,
          });
          setActionStatus(updated.isFavorite ? "已加入收藏。" : "已取消收藏。");
        } catch {
          setActionStatus("收藏操作失败，请检查素材状态或访问权限。");
        }
        router.refresh();
      });
    },
    [router, setActionStatus],
  );

  // E6 更多 → 移入回收站: POST assets.trash (active → deleted), then refresh so
  // the trashed asset drops out of the active gallery.
  // [T-056⑥][T-097] 危险操作确认 —— 系统级 Dialog 双按钮取代浏览器原生
  // window.confirm(全站禁原生弹窗):点「移入回收站」先记下候选 id 弹确认框,
  // 确认才执行 assets.trash,取消只关框不动数据。
  const [trashCandidateId, setTrashCandidateId] = React.useState<string | null>(
    null,
  );
  if (trashCandidateId && trashCandidateId !== selected?.id) setTrashCandidateId(null);
  const handleTrash = React.useCallback((assetId: string) => {
    setTrashCandidateId(assetId);
  }, []);
  const handleTrashConfirm = React.useCallback(() => {
    const assetId = trashCandidateId;
    if (!assetId) return;
    setTrashCandidateId(null);
    startTransition(async () => {
      try {
        await client.trashAsset({
          params: { assetId },
          query: undefined,
          body: undefined,
        });
        setActionStatus("已移入回收站。", true);
      } catch {
        setActionStatus("移入回收站失败，请检查素材状态或访问权限。");
      }
      router.refresh();
    });
  }, [router, trashCandidateId, setActionStatus]);

  // [T-248 批B] 回收站还原: POST assets.restore (deleted → active),Dialog 双按钮
  // 确认门(全站禁原生 window.confirm,同 [T-097] 移入回收站模式):点「还原」先记
  // 候选 id 弹确认框,确认才执行 assets.restore + refresh(素材回到活跃库),取消只
  // 关框不动数据。
  const [restoreCandidateId, setRestoreCandidateId] = React.useState<
    string | null
  >(null);
  if (restoreCandidateId && (view !== "trash" || !trashRows.some(row => row.id === restoreCandidateId))) {
    setRestoreCandidateId(null);
  }
  const handleRestore = React.useCallback((assetId: string) => {
    setRestoreCandidateId(assetId);
  }, []);
  const handleRestoreConfirm = React.useCallback(() => {
    const assetId = restoreCandidateId;
    if (!assetId) return;
    setRestoreCandidateId(null);
    startTransition(async () => {
      try {
        await client.restoreAsset({
          params: { assetId },
          query: undefined,
          body: undefined,
        });
        setActionStatus("已还原到素材库。");
      } catch {
        setActionStatus("还原失败，请检查素材状态或访问权限。");
      }
      router.refresh();
    });
  }, [router, restoreCandidateId, setActionStatus]);

  // [T-060③a] 「附到项目」退役 —— 素材只两条来路(素材中心=通用,项目内上传=项目素材)。
  const actionStatus = (
    <p data-slot="asset-action-status" role="status" aria-live="polite"
      className={notice ? "px-2 text-sm text-muted-foreground" : "sr-only"}>
      {notice?.text}
    </p>
  );

  return (
    <div
      data-slot="assets-interactive-region"
      data-view={view}
      data-folder-open={Boolean(openProjectId)}
      className="grid grid-cols-1 gap-card-gap lg:grid-cols-[minmax(0,1fr)_312px]"
    >
      <div
        id="asset-gallery"
        data-slot="asset-gallery"
        aria-label="素材画廊"
        className="flex flex-col gap-3"
      >
        <GalleryHeader
          title={view === "trash" ? "回收站" : view === "byProject" && !openProjectId ? "项目素材" : "素材库"}
          totalCount={
            view === "trash" && !scope
              ? trashRows.length
              : gallery?.totalCount ?? allAssets.length
          }
        />
        {/* [T-060③b] 视图切换:全部 | 按项目(文件夹)| [T-248 批B] 回收站。 */}
        <div data-slot="assets-view-switch" role="group" aria-label="素材视图" className="flex items-center gap-1.5">
          {(
            [
              { key: "all", label: "全部" },
              { key: "byProject", label: "按项目" },
              { key: "trash", label: "回收站" },
            ] as const
          ).map((v) => (
            <button
              key={v.key}
              type="button"
              data-slot={`assets-view-${v.key}`}
              data-active={view === v.key}
              aria-pressed={view === v.key}
              onClick={() => navigateTo(v.key)}
              className={
                "h-7 rounded-control px-2.5 text-xs transition-colors " +
                (view === v.key
                  ? "bg-brand text-brand-foreground"
                  : "border border-border text-muted-foreground hover:text-foreground")
              }
            >
              {v.label}
            </button>
          ))}
          {view === "byProject" && openProjectId ? (
            <button
              type="button"
              data-slot="assets-folder-back"
              onClick={() => navigateTo("byProject")}
              className="ml-1 text-xs text-brand underline underline-offset-2"
            >
              ← 全部项目
            </button>
          ) : null}
        </div>
        {!selected && actionStatus}
        {missingItem && <p role="status" className="text-sm text-muted-foreground">未找到该素材，请检查筛选条件或当前账号组。</p>}
        {selected ? <a data-slot="asset-detail-jump" href="#asset-detail">查看所选素材 ↓</a> : null}
        {view === "trash" ? (
          // [T-248 批B] 回收站视图:已回收素材列表,每项带「还原」确认门。
          <TrashList
            assets={trashRows}
            filtered={Boolean(scope && (gallery?.activeType || gallery?.query))}
            pending={pending}
            onRestore={handleRestore}
          />
        ) : view === "byProject" && !openProjectId ? (
          <div
            data-slot="assets-folder-grid"
            className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 xl:grid-cols-4"
          >
            {projectGroups.groups.map((g) => (
              <button
                key={g.projectId}
                type="button"
                data-slot="assets-folder"
                data-project-id={g.projectId}
                onClick={() => navigateTo("byProject",g.projectId)}
                className="flex flex-col items-start gap-1 rounded-card border border-border bg-surface px-3 py-3 text-left transition-colors hover:border-brand/50"
              >
                <Folder aria-hidden="true" className="size-5 text-brand" />
                <span className="w-full truncate text-xs font-medium text-foreground">
                  {g.title}
                </span>
                <span className="text-[11px] text-text-subtle">{g.count} 件</span>
              </button>
            ))}
            <button
              type="button"
              data-slot="assets-folder"
              data-project-id="__general__"
              onClick={() => navigateTo("byProject",undefined,true)}
              className="flex flex-col items-start gap-1 rounded-card border border-dashed border-border bg-surface-subtle/50 px-3 py-3 text-left transition-colors hover:border-brand/50"
            >
              <FolderOpen aria-hidden="true" className="size-5 text-brand" />
              <span className="text-xs font-medium text-foreground">通用素材</span>
              <span className="text-[11px] text-text-subtle">
                {projectGroups.generalCount} 件 · 未挂项目
              </span>
            </button>
          </div>
        ) : (
          <AssetCardGrid
            assets={galleryAssets}
            selectedId={selected?.id ?? null}
            onSelect={select}
          />
        )}
        {showPager ? (
          <Pagination
            key={gallery.currentPage}
            scope={scope}
            currentPage={gallery.currentPage}
            totalPages={gallery.totalPages}
            pageSize={gallery.pageSize}
            activeType={gallery.activeType}
            query={gallery.query}
          />
        ) : null}
      </div>
      <div id="asset-detail" data-slot="asset-detail-rail" hidden={!showDetail} className="flex flex-col gap-2">
        <a data-slot="asset-gallery-jump" href="#asset-gallery">← 返回素材</a>
        <AssetDetailPanel
          compact
          asset={selected}
          usageHistory={viewModel.usageHistory}
          onDownload={handleDownload}
          onCopyPath={handleCopyPath}
          onFavorite={handleFavorite}
          onTrash={handleTrash}
          onReveal={handleReveal}
          actionsPending={pending}
        />
        {selected && actionStatus}
      </div>
      {/* [T-097] 移入回收站确认框 —— Dialog 双按钮(确认执行/取消关闭),替代原生 confirm。 */}
      <Dialog
        open={trashCandidateId !== null}
        onOpenChange={(open) => {
          if (!open) setTrashCandidateId(null);
        }}
      >
        <DialogContent data-slot="asset-trash-confirm" className="max-w-sm">
          <DialogHeader>
            <DialogTitle>移入回收站?</DialogTitle>
            <DialogDescription>
              确定把这份素材移入回收站?可在回收站恢复。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              data-slot="asset-trash-cancel"
              onClick={() => setTrashCandidateId(null)}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="destructive"
              data-slot="asset-trash-confirm-button"
              disabled={pending}
              onClick={handleTrashConfirm}
            >
              移入回收站
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {/* [T-248 批B] 还原确认框 —— Dialog 双按钮(确认执行 assets.restore/取消关闭),
          同 [T-097] 模式,全站禁原生 confirm。 */}
      <Dialog
        open={restoreCandidateId !== null}
        onOpenChange={(open) => {
          if (!open) setRestoreCandidateId(null);
        }}
      >
        <DialogContent data-slot="asset-restore-confirm" className="max-w-sm">
          <DialogHeader>
            <DialogTitle>还原素材?</DialogTitle>
            <DialogDescription>
              确定把这份素材从回收站还原?还原后回到素材库。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              data-slot="asset-restore-cancel"
              onClick={() => setRestoreCandidateId(null)}
            >
              取消
            </Button>
            <Button
              type="button"
              data-slot="asset-restore-confirm-button"
              disabled={pending}
              onClick={handleRestoreConfirm}
            >
              还原
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ---------------------------------------------------------------------------
// TrashList — [T-248 批B] 回收站视图(已回收素材 + 还原入口)
// ---------------------------------------------------------------------------
//
// assets.list?status=deleted 真读的行。每行带「还原」按钮(先确认门再
// assets.restore)。空态诚实:「回收站是空的」,不摆假行。

function TrashList({
  assets,
  filtered,
  pending,
  onRestore,
}: {
  readonly assets: ReadonlyArray<AssetSummary>;
  readonly filtered: boolean;
  readonly pending: boolean;
  readonly onRestore: (assetId: string) => void;
}) {
  if (assets.length === 0) {
    return (
      <p
        data-slot="assets-trash-empty"
        className="rounded-card border border-dashed border-border bg-surface-subtle/50 px-4 py-8 text-center text-sm text-muted-foreground"
      >
        {filtered ? "当前筛选下没有已回收素材" : "回收站是空的"}
      </p>
    );
  }
  return (
    <ul
      data-slot="assets-trash-list"
      aria-label="回收站素材"
      className="flex flex-col gap-2"
    >
      {assets.map((asset) => (
        <li
          key={asset.id}
          data-slot="assets-trash-item"
          data-asset-id={asset.id}
          className="flex items-center justify-between gap-3 rounded-card border border-border bg-surface px-3 py-2.5"
        >
          <span className="flex min-w-0 flex-col">
            <span className="truncate text-sm text-foreground">
              {asset.name}
            </span>
            <span className="text-[11px] text-muted-foreground">
              {formatLocalDay(asset.updatedAt)}
            </span>
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-slot="asset-restore-button"
            data-asset-id={asset.id}
            disabled={pending}
            onClick={() => onRestore(asset.id)}
          >
            还原
          </Button>
        </li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------------------
// Plan D1 cleanup — removed decorative controls that had no real backing:
//   • 5 toolbar filter chips (类型/来源/项目/标签/更多) + 清除筛选 → no `assets.list`
//     param backs them. Real type filtering is the type sidebar (`?type=`).
//   • 批量操作 ▾ menu (no bulk op exists).
//   • Sidebar duplicate search field.
//   • 全选 checkbox, 网格/列表 view toggle, 排序方式 select → no backing op.
//   • The fabricated "共 12,846 个素材" count → now the REAL filtered count.
// Wired controls: toolbar search (`?q=`), type sidebar (`?type=`), real
// pagination (`?page=`/`?pageSize=`), upload (real file input), the 4 detail
// actions, card selection, and 附到项目 (materialLinks.create).
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// GalleryHeader — the REAL result count (no fabricated number)
// ---------------------------------------------------------------------------

function GalleryHeader({ totalCount, title }: { readonly totalCount: number; readonly title: string }) {
  return (
    <div
      data-slot="gallery-controls"
      aria-label="画廊控制"
      className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground"
    >
      <h2 className="text-base font-semibold text-foreground">{title}</h2>
      <span className="text-sm text-foreground">
        共{" "}
        <span
          data-slot="gallery-total-count"
          className="font-medium tabular-nums"
        >
          {totalCount.toLocaleString("en-US")}
        </span>{" "}
        个素材
      </span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// AssetCardGrid
// ---------------------------------------------------------------------------

interface AssetCardGridProps {
  readonly assets: ReadonlyArray<AssetSummary>;
  readonly selectedId: string | null;
  readonly onSelect: (assetId: string) => void;
}

function AssetCardGrid({ assets, selectedId, onSelect }: AssetCardGridProps) {
  // [T-332 S4·§6.2] 新号零素材:诚实空态 + 指向常驻上传入口(工具栏「上传」),
  // 不渲染空网格(一片空白像坏了)。
  if (assets.length === 0) {
    return (
      <div
        data-slot="assets-gallery-empty"
        data-testid="assets-gallery-empty"
        className="flex flex-col items-center gap-1.5 rounded-card border border-dashed border-border bg-surface p-10 text-center"
      >
        <p className="text-sm font-medium text-foreground">
          当前没有可显示的素材
        </p>
        <p className="max-w-md text-xs text-muted-foreground">
          素材按账号组分别管理。你可以调整筛选条件，或点击上方「上传素材」添加图片、视频等素材。
        </p>
      </div>
    );
  }
  return (
    <div
      data-slot="asset-card-grid"
      aria-label="素材卡片网格"
      className="grid grid-cols-1 gap-card-gap sm:grid-cols-2 lg:grid-cols-3"
    >
      {assets.map((asset) => (
        <AssetCard
          key={asset.id}
          asset={asset}
          libraryLayout
          selected={asset.id === selectedId}
          onSelect={onSelect}
        />
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Pagination — Plan D1: REAL `assets.list` paging via the URL `?page=`/`?pageSize=`
// query. Each control navigates `/assets?...`, the Server Component re-reads the
// list at the new page, and the gallery re-renders.
// ---------------------------------------------------------------------------

const PAGE_SIZE_OPTIONS = [12, 24, 48, 60, 100] as const;

function Pagination({
  scope,
  currentPage,
  totalPages,
  pageSize,
  activeType,
  query,
}: {
  readonly scope?: GalleryScope;
  readonly currentPage: number;
  readonly totalPages: number;
  readonly pageSize: number;
  readonly activeType: string | null;
  readonly query: string;
}) {
  const router = useRouter();
  const go = React.useCallback(
    (page: number, nextPageSize: number) => {
      const clamped = Math.min(Math.max(1, page), Math.max(1, totalPages));
      if (clamped === currentPage && nextPageSize === pageSize) return;
      router.push(
        buildAssetsHref({
          scope,
          page: clamped,
          pageSize: nextPageSize,
          activeType,
          query,
        }),
      );
    },
    [router, totalPages, currentPage, pageSize, activeType, query, scope],
  );

  // Render the first 4 pages, an ellipsis, and the last page so the nav stays
  // compact even when `totalPages` is large.
  const visible: Array<number | "ellipsis"> = [];
  const first = totalPages <= 7 ? 1 : Math.max(2,Math.min(totalPages-3,currentPage-1));
  const last = totalPages <= 7 ? totalPages : Math.min(totalPages-1,first+2);
  if (first>1) visible.push(1);
  if (first>2) visible.push("ellipsis");
  for (let n=first;n<=last;n++) visible.push(n);
  if (last<totalPages-1) visible.push("ellipsis");
  if (last<totalPages) visible.push(totalPages);

  return (
    <div
      data-slot="pagination-row"
      className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs text-muted-foreground"
    >
      <nav
        data-slot="pagination"
        aria-label={scope?.view === "byProject" && !scope.projectId && !scope.unfiled ? "项目目录分页" : "素材分页"}
        className="flex flex-wrap items-center justify-center gap-1 text-xs"
      >
        <button type="button" aria-label="上一页" disabled={currentPage<=1}
          onClick={()=>go(currentPage-1,pageSize)}
          className="inline-flex h-7 min-w-7 items-center justify-center rounded-full border border-border hover:text-foreground disabled:opacity-40">‹</button>
        {visible.map((entry, idx) => {
          if (entry === "ellipsis") {
            return (
              <span
                key={`ellipsis-${idx}`}
                aria-hidden="true"
                className="px-1 text-muted-foreground"
              >
                …
              </span>
            );
          }
          const isCurrent = entry === currentPage;
          return (
            <button
              key={entry}
              type="button"
              data-slot="pagination-page"
              data-page-current={isCurrent ? "true" : "false"}
              aria-current={isCurrent ? "page" : undefined}
              aria-label={`第 ${entry} 页`}
              onClick={() => go(entry, pageSize)}
              className={
                "inline-flex h-7 min-w-7 items-center justify-center rounded-full px-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 " +
                (isCurrent
                  ? "bg-brand text-brand-foreground"
                  : "text-muted-foreground hover:bg-surface-subtle hover:text-foreground")
              }
            >
              {entry}
            </button>
          );
        })}
        <button
          type="button"
          data-slot="pagination-next"
          aria-label="下一页"
          disabled={currentPage >= totalPages}
          onClick={() => go(currentPage + 1, pageSize)}
          className="ml-1 inline-flex h-7 min-w-7 items-center justify-center rounded-full px-2 text-muted-foreground hover:bg-surface-subtle hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-40"
        >
          ›
        </button>
      </nav>
      {totalPages>1 && (
        <form className="flex items-center gap-1" onSubmit={event=>{
          event.preventDefault();
          const page=Number(new FormData(event.currentTarget).get("page"));
          if (Number.isSafeInteger(page) && page>0 && page<=totalPages) go(page,pageSize);
        }}>
          <label className="flex items-center gap-1">跳至
            <input type="number" name="page" aria-label="跳至页码" min={1} max={totalPages}
              defaultValue={currentPage} required className="h-7 w-16 rounded-control border border-border bg-surface px-1 text-foreground" />
            / {totalPages} 页
          </label>
          <button type="submit" className="h-7 rounded-control border border-border px-2 text-foreground">跳转</button>
        </form>
      )}
      <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <span>每页</span>
        <select
          data-slot="pagination-page-size"
          value={String(pageSize)}
          aria-label="每页条数"
          onChange={(e) => go(1, Number(e.target.value))}
          className="h-7 rounded-control border border-border bg-surface px-1.5 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
        >
          {!PAGE_SIZE_OPTIONS.some(size=>size===pageSize) && <option value={pageSize}>{pageSize} 条/页</option>}
          {PAGE_SIZE_OPTIONS.map((size) => (
            <option key={size} value={size}>
              {size} 条/页
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}
