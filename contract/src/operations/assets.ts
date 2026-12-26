import { z } from "zod";
import { defineEndpoint } from "../endpoint-definition";
import { id, iso8601, paginationQuery, assetType } from "../primitives";
import { assetResource, assetFileResource } from "../resources/assets";
import {assetDeleteImpactPreview} from "../resources/account-groups";
import { materialLinkResource } from "../resources/material-links";

const assetParams = z.object({ assetId: id });
const uploadParams = z.object({ uploadId: id });

// Upload session DTO returned by POST /assets/uploads (presigned upload init).
const assetUpload = z.object({
  uploadId: id,
  assetId: id,
  storageKey: z.string(),
  uploadUrl: z.string(),
  expiresAt: iso8601,
});

// SPEC §13 "素材库" (assets) group.
export const assetsOperations = {
  previewAssetDelete:defineEndpoint({id:'assets.previewDelete',method:'POST',path:'/assets/:assetId/delete-preview',params:assetParams,response:assetDeleteImpactPreview,fr:['FR-ASSETS-DELETE-IMPACT']}),
  searchAssets: defineEndpoint({
    id: "assets.search", method: "GET", path: "/assets/search",
    query: z.object({query:z.string().trim().max(500).default(""),limit:z.coerce.number().int().min(1).max(100).default(24),cursor:z.string().max(2048).nullable().optional(),assetTypes:z.array(assetType).min(1).max(5).optional()}).strict(),
    response:z.object({items:z.array(assetResource),nextCursor:z.string().nullable()}),
    fr:["FR-ASSETS-SEARCH"],
  }),
  getAssetGallery: defineEndpoint({
    id: "assets.gallery", method: "GET", path: "/assets/gallery",
    query: z.object({
      view: z.enum(["all","byProject","trash"]).default("all"),
      type: assetType.optional(),
      q: z.string().trim().default(""),
      page: z.coerce.number().int().positive().default(1),
      pageSize: z.coerce.number().int().positive().max(200).default(24),
      projectId: id.optional(),
      unfiled: z.union([z.boolean(),z.enum(["true","false"])]).transform(v=>v===true || v==="true").optional(),
      itemId: id.optional(),
      // 旧调用方保留完整目录。paged 在目录页按项目翻页，打开后只取页内素材用过的项目。
      projectList: z.enum(["all","used","paged"]).optional(),
    }).strict(),
    response: z.object({
      items: z.array(assetResource),
      total: z.number().int().nonnegative(),
      page: z.number().int().positive(),
      pageSize: z.number().int().positive(),
      typeCounts: z.object({
        image:z.number().int().nonnegative(),video:z.number().int().nonnegative(),
        audio:z.number().int().nonnegative(),document:z.number().int().nonnegative(),subtitle:z.number().int().nonnegative(),
      }),
      projects: z.array(z.object({id,title:z.string(),count:z.number().int().nonnegative().optional()})),
      projectTotal: z.number().int().nonnegative().optional(),
      generalCount: z.number().int().nonnegative().optional(),
      usage: z.array(z.object({id,projectId:id,entityId:id,role:z.string(),stage:z.string(),createdAt:iso8601})),
    }),
    fr:["FR-ASSETS-LIST","FR-ASSETS-SEARCH"],
  }),
  listAssets: defineEndpoint({
    id: "assets.list",
    method: "GET",
    path: "/assets",
    // [T-248 批B] additive 可选 status 过滤:缺省 = active(既有调用行为不变);
    // "deleted" = 回收站视图读回已回收素材(assets.restore 的读侧配套,否则素材
    // 进了回收站就再也看不见、无处还原)。
    query: paginationQuery.extend({
      status: z.enum(["active", "deleted"]).optional(),
    }),
    response: assetResource,
    isList: true,
    fr: ["FR-ASSETS-LIST"],
  }),
  // [T-055d SPEC §7.2] 下载 = 复制:换取当前文件的带签名 GET URL(local-fs = token 门
  // blob route;s3 = presigned GET)。前端 <a download> 触发系统保存对话框。
  getDownloadUrl: defineEndpoint({
    id: "assets.downloadUrl",
    method: "GET",
    path: "/assets/:assetId/download-url",
    params: z.object({ assetId: id }),
    response: z.object({ url: z.string(), fileName: z.string() }),
    fr: ["FR-ASSETS-DOWNLOAD-URL"],
  }),
  getAssetFileDownloadUrl: defineEndpoint({
    id: "assets.fileDownloadUrl",
    method: "GET",
    path: "/assets/:assetId/files/:assetFileId/download-url",
    params: z.object({assetId: id, assetFileId: id}),
    response: z.object({url: z.string(), fileName: z.string()}),
    fr: ["FR-ASSETS-DOWNLOAD-URL"],
  }),
  createUpload: defineEndpoint({
    id: "assets.uploads.create",
    method: "POST",
    path: "/assets/uploads",
    body: z.object({
      assetType,
      mimeType: z.string().min(1),
      fileSize: z.number().int().positive(),
      // [T-055d SPEC §7.1] 目录规则:带 projectId → 落 projects/<safe-title>-<id6>/素材/;
      // 不带 → inbox/。fileName 原名保真(local-fs 落盘名);均可选,旧调用不变。
      projectId: id.optional(),
      fileName: z.string().min(1).optional(),
    }),
    response: assetUpload,
    fr: ["FR-ASSETS-UPLOAD-INIT"],
  }),
  completeUpload: defineEndpoint({
    id: "assets.uploads.complete",
    method: "POST",
    path: "/assets/uploads/:uploadId/complete",
    params: uploadParams,
    body: z.object({ name: z.string().min(1) }),
    response: assetResource,
    fr: ["FR-ASSETS-UPLOAD-COMPLETE"],
  }),
  getAsset: defineEndpoint({
    id: "assets.get",
    method: "GET",
    path: "/assets/:assetId",
    params: assetParams,
    response: assetResource,
    fr: ["FR-ASSETS-GET"],
  }),
  addAssetFile: defineEndpoint({
    id: "assets.files.create",
    method: "POST",
    path: "/assets/:assetId/files",
    params: assetParams,
    body: z.object({ storageKey: z.string().min(1) }),
    response: assetFileResource,
    fr: ["FR-ASSETS-FILE-ADD"],
  }),
  trashAsset: defineEndpoint({
    id: "assets.trash",
    method: "POST",
    path: "/assets/:assetId/trash",
    params: assetParams,
    response: assetResource,
    fr: ["FR-ASSETS-TRASH"],
  }),
  restoreAsset: defineEndpoint({
    id: "assets.restore",
    method: "POST",
    path: "/assets/:assetId/restore",
    params: assetParams,
    response: assetResource,
    fr: ["FR-ASSETS-RESTORE"],
  }),
  // [T-219] 确认门:把 AI 写入的 pending asset(截图)翻成 active 才进素材库 + stamp 当前号
  // (铁律②「所有 AI 写入需人确认」)。mirror restoreAsset(状态转移,返回更新后 item)。幂等:
  // 非 pending / 越权 / 不存在 → 404(OwnershipError,不泄露存在性)。
  commitPendingAsset: defineEndpoint({
    id: "assets.commit",
    method: "POST",
    path: "/assets/:assetId/commit",
    params: assetParams,
    body: z.object({ expectedSourceUrl: z.string().url().optional() }).optional(),
    response: assetResource,
    fr: ["FR-ASSETS-COMMIT"],
  }),
  // 收藏翻转 (mirror trashAsset): POST flips the asset's isFavorite flag and
  // returns the updated Asset. Persists 收藏 so the gallery affordance survives
  // reloads (replaces the old storageKey=favorites/ file-version hack).
  toggleFavorite: defineEndpoint({
    id: "assets.favorite.toggle",
    method: "POST",
    path: "/assets/:assetId/favorite",
    params: assetParams,
    response: assetResource,
    fr: ["FR-ASSETS-FAVORITE-TOGGLE"],
  }),
  // 用料反查 (mirror materialLinks.list, inverse direction): which 创作 (用料链
  // edges) reference THIS asset. The 料库⇄创作 BillOfMaterials read by entityId
  // instead of projectId — no N-project walk on the FE.
  listAssetUsage: defineEndpoint({
    id: "assets.usage.list",
    method: "GET",
    path: "/assets/:assetId/usage",
    params: assetParams,
    response: materialLinkResource,
    isList: true,
    fr: ["FR-ASSETS-USAGE-LIST"],
  }),
} as const;
