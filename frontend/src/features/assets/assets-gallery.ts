import type { ENDPOINTS } from "@creatoros/contract";
import type { AssetType } from "@/types/domain";

export const ASSET_TYPES = ["image", "video", "audio", "document", "subtitle"] as const;
export const TYPE_LABEL: Record<AssetType, string> = {
  image: "图片",
  video: "视频",
  audio: "音频",
  document: "文档",
  subtitle: "字幕",
};
export type GallerySearch = Partial<
  Record<
    "type" | "q" | "page" | "pageSize" | "view" | "project" | "unfiled" | "item" |
    "returnPage" | "returnSize" | "returnItem" | "folderPage" | "folderSize",
    string
  >
>;
export type GalleryRequest = ReturnType<typeof ENDPOINTS.getAssetGallery.query.parse>;
export type GalleryResponse = ReturnType<typeof ENDPOINTS.getAssetGallery.response.parse>;
export type GalleryScope = Pick<GalleryRequest, "view" | "projectId" | "unfiled" | "itemId"> & {
  returnPage?: number;
  returnSize?: number;
  returnItem?: string;
  folderPage?: number;
  folderSize?: number;
};
export type PageInfo = Pick<
  GalleryResponse,
  "total" | "page" | "pageSize" | "typeCounts" | "generalCount" | "projectTotal"
>;

function positive(raw: string | undefined, fallback: number) {
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : fallback;
}

export function galleryRequest(params: GallerySearch): GalleryRequest {
  const view = params.view === "byProject" || params.view === "trash" ? params.view : "all";
  const type = ASSET_TYPES.find((t) => t === params.type);
  return {
    view,
    type,
    q: params.q?.trim() ?? "",
    page: positive(params.page, 1),
    pageSize: positive(params.pageSize, 24),
    itemId: params.item || undefined,
    projectId: view === "byProject" ? params.project || undefined : undefined,
    unfiled: view === "byProject" && !params.project && params.unfiled === "1",
  };
}

export function galleryScope(params: GallerySearch): GalleryScope {
  const { view, projectId, unfiled, itemId, pageSize } = galleryRequest(params);
  return {
    view, projectId, unfiled, itemId,
    returnPage: positive(params.returnPage, 1),
    returnSize: positive(params.returnSize, pageSize),
    returnItem: view === "all" ? undefined : params.returnItem || undefined,
    folderPage: positive(params.folderPage, 1),
    folderSize: positive(params.folderSize, pageSize),
  };
}

export function buildAssetsHref(params: {
  page?: number;
  pageSize?: number;
  activeType: string | null;
  query: string;
  scope?: GalleryScope;
}): string {
  const sp = new URLSearchParams();
  if (params.activeType) sp.set("type", params.activeType);
  if (params.query.trim()) sp.set("q", params.query.trim());
  if (params.page && params.page > 1) sp.set("page", String(params.page));
  if (params.pageSize) sp.set("pageSize", String(params.pageSize));
  const scope = params.scope;
  // 返回位置只用于导航。回到“全部”才按 item 重新核对归属和所在页。
  if (scope?.returnItem) sp.set(scope.view === "all" ? "item" : "returnItem", scope.returnItem);
  if (scope && scope.view !== "all") {
    sp.set("view", scope.view);
    if (scope.view === "byProject" && scope.projectId) sp.set("project", scope.projectId);
    if (scope.view === "byProject" && scope.unfiled) sp.set("unfiled", "1");
    if (scope.view === "trash" || scope.projectId || scope.unfiled) {
      if (scope.folderPage && scope.folderPage > 1) sp.set("folderPage", String(scope.folderPage));
      if (scope.folderSize && scope.folderSize !== (params.pageSize ?? 24)) sp.set("folderSize", String(scope.folderSize));
    }
    if (scope.returnPage && scope.returnPage > 1) sp.set("returnPage", String(scope.returnPage));
    if (scope.returnSize && scope.returnSize !== (params.pageSize ?? 24)) sp.set("returnSize", String(scope.returnSize));
  }
  const qs = sp.toString();
  return qs ? "/assets?" + qs : "/assets";
}
