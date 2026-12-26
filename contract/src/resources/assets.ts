import { z } from "zod";
import { id, iso8601, assetType } from "../primitives";

// BaseEntity = { id }; Timestamped = { createdAt, updatedAt }.
const timestamps = { createdAt: iso8601, updatedAt: iso8601 };

// Asset.status is a local literal union in domain.ts (not exported by primitives).
// [T-219] 'pending' = AI 写入待人确认态(截图先落 pending → 素材库 list 按 active 过滤 → 天然
//   不显示;用户在对话确认门点「存入素材库」→ assets.commit 翻 active 才进库,铁律②)。
const assetStatus = z.enum(["active", "archived", "deleted", "pending"]);

// Asset extends BaseEntity + Timestamped.
export const assetResource = z.object({
  id,
  userId: id,
  // 保持旧传输层空串表示尚未关联文件。仅这一处允许空串，且不能同时声明文件属性。
  currentFileId: id.or(z.literal("")),
  assetType,
  name: z.string(),
  description: z.string(),
  // 真实taxonomy只读摘要；null/旧省略=不可用，[]仅真实无关联。
  tags: z.array(z.object({id,name:z.string()})).nullable().optional(),
  status: assetStatus,
  // 收藏 (favorite) flag — toggled by assets.favorite.toggle. Persisted on the
  // asset row so the gallery 收藏 affordance survives reloads (not a client hack).
  isFavorite: z.boolean(),
  // [T-061] 当前文件派生字段(current asset_file 投影)。此前 list 不带文件元数据,
  // 前端只能从 fixture 兜底 → 真上传素材显示 octet-stream/0B 且渲不出真缩略图。
  // 无文件的 headless row → null(诚实,不编)。
  mimeType: z.string().nullable(),
  fileSize: z.number().int().nullable(),
  width: z.number().int().nullable(),
  height: z.number().int().nullable(),
  durationMs: z.number().int().nullable(),
  // [T-146 切片 a] 文档抽取投影(current file 派生,additive nullable — 旧消费不破)。
  //   extractStatus: pending|done|failed|unsupported|null(非文档/未抽 → null)。
  //   materialSummary: 「资料要点卡」({ keyPoints[], facts[], sellingPoints?[] }),
  //     落在 file.mediaMetadata.materialSummary;未生成 → null。
  //   extractedText: 确定性抽取的全文(详情面板「查看全文」);未抽/非文档 → null。
  extractStatus: z.string().nullable(),
  materialSummary: z.record(z.string(), z.unknown()).nullable(),
  extractedText: z.string().nullable(),
  // [T-813] 当前文件 mediaMetadata.sourceUrl 的只读投影；网页正文详情据此显示真实来源。
  sourceUrl: z.string().nullable(),
  deletedAt: iso8601.nullable(),
  ...timestamps,
}).refine(
  (row) => row.currentFileId !== "" || (
    row.mimeType === null && row.fileSize === null && row.width === null && row.height === null &&
    row.durationMs === null && row.extractStatus === null && row.materialSummary === null &&
    row.extractedText === null && row.sourceUrl === null
  ),
  { path: ["currentFileId"], message: "未关联文件的素材不能包含文件属性" },
);
export type AssetResource = z.infer<typeof assetResource>;

// AssetFile extends BaseEntity only (carries its own createdAt, no updatedAt).
export const assetFileResource = z.object({
  id,
  assetId: id,
  versionNumber: z.number().int(),
  storageKey: z.string(),
  mimeType: z.string(),
  fileSize: z.number().int(),
  checksum: z.string(),
  width: z.number().int().nullable(),
  height: z.number().int().nullable(),
  durationMs: z.number().int().nullable(),
  mediaMetadata: z.record(z.string(), z.unknown()),
  createdAt: iso8601,
});
export type AssetFileResource = z.infer<typeof assetFileResource>;

// ProjectAsset extends BaseEntity only.
export const projectAssetResource = z.object({
  id,
  projectId: id,
  assetId: id,
  usageType: z.string(),
});
export type ProjectAssetResource = z.infer<typeof projectAssetResource>;

// ArtifactAsset extends BaseEntity only.
export const artifactAssetResource = z.object({
  id,
  artifactId: id,
  assetId: id,
  usageType: z.string(),
  position: z.number().int(),
});
export type ArtifactAssetResource = z.infer<typeof artifactAssetResource>;

// OutputAsset extends BaseEntity only.
export const outputAssetResource = z.object({
  id,
  contentOutputId: id,
  assetId: id,
  role: z.string(),
});
export type OutputAssetResource = z.infer<typeof outputAssetResource>;
