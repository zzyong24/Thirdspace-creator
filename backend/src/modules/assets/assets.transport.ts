import {VISUAL_TEMPLATE_OP_IDS} from "./visual-template.transport";
import {ENDPOINTS,type Endpoint,type RequestContext,type Transport} from "@creatoros/contract";
import {
  AuthenticationError,
  UnsupportedOperationError,
} from "@creatoros/backend";
import type { AssetsService } from "./assets.service";
import type {
  AssetRow,
  AssetFileRow,
  MaterialLinkRow,
} from "./assets.repository";
import type {
  AssetResource,
  AssetFileResource,
  AssetUpload,
} from "./assets.schema";
import type { MaterialLinkResource } from "@creatoros/contract";

// Assets transport (foundation §5.4) — the module's 7 contract ops served over
// REAL SQL behind the same /api/v1/dispatch route. Mirrors the realized
// knowledge/projects transports: a `Transport` whose request(endpoint,input,ctx)
// switches on endpoint.id, mints a per-ctx service, and returns the SPEC §14
// envelope. A persisted op reached with NO ctx is an unauthenticated dispatch →
// AuthenticationError (→401). Ops this transport does not own throw
// UnsupportedOperationError so the composite never masks a real error.
//
// The opId list is the registry this module owns; persistence-client builds
// PERSISTED_OPS from ASSET_OP_IDS (adding the module = registering it).

export const ASSET_OP_IDS = [
  ...VISUAL_TEMPLATE_OP_IDS,
  "assets.downloadUrl",
  "assets.fileDownloadUrl",
  "assets.list",
  "assets.gallery",
  "assets.search",
  "assets.uploads.create",
  "assets.uploads.complete",
  "assets.get",
  "assets.files.create",
  "assets.trash",
  "assets.restore",
  "assets.commit",
  "assets.favorite.toggle",
  "assets.usage.list",
] as const;

// [T-061] file: the asset's CURRENT asset_file row (投影 mimeType/fileSize/尺寸/时长
// 进 assetResource;此前 list 不带 → 前端 fixture 兜底显示 octet-stream/0B)。null =
// headless row(无文件)→ 字段落 null,诚实不编。
function toAssetResource(row: AssetRow, candidate: AssetFileRow | null, tags: Array<{id:string;name:string}>|null): AssetResource {
  // 兼容旧库中的损坏指针。只投影属于这件素材的当前文件。
  const file = candidate?.assetId === row.id && candidate.id === row.currentFileId ? candidate : null;
  return {
    id: row.id,
    userId: row.userId,
    // currentFileId is nullable in the DB until the first file is linked; the
    // contract DTO is a non-null `id`. A completed asset always has one set; the
    // transport coerces the pre-link null to "" so the wire shape stays valid for
    // the rare (never-listed) headless row.
    currentFileId: row.currentFileId ?? "",
    assetType: row.assetType as AssetResource["assetType"],
    name: row.name,
    description: row.description,
    tags,
    status: row.status as AssetResource["status"],
    isFavorite: row.isFavorite ?? false,
    mimeType: file?.mimeType ?? null,
    fileSize: file?.fileSize ?? null,
    width: file?.width ?? null,
    height: file?.height ?? null,
    durationMs: file?.durationMs ?? null,
    // [T-146 切片 a] 文档抽取投影(current file 派生)。materialSummary 从 mediaMetadata 取
    // (asset-classify 的 aiDescription 与它同库不同键,互不干扰)。非文档/未抽 → null(诚实不编)。
    extractStatus: file?.extractStatus ?? null,
    materialSummary: extractMaterialSummary(file),
    extractedText: file?.extractedText ?? null,
    sourceUrl: extractSourceUrl(file),
    deletedAt: row.deletedAt ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function extractSourceUrl(file: AssetFileRow | null): string | null {
  const meta = (file?.mediaMetadata ?? null) as Record<string, unknown> | null;
  return typeof meta?.sourceUrl === "string" && meta.sourceUrl.trim()
    ? meta.sourceUrl.trim()
    : null;
}

// [T-146 切片 a] 从 current file 的 mediaMetadata 取「资料要点卡」。存在且为对象 → 原样透传
// (wire 已声明 record<string, unknown> nullable);缺省/形状不对 → null(不构造空壳冒充有卡)。
function extractMaterialSummary(
  file: AssetFileRow | null,
): Record<string, unknown> | null {
  const meta = (file?.mediaMetadata ?? null) as Record<string, unknown> | null;
  const summary = meta?.materialSummary;
  if (summary && typeof summary === "object" && !Array.isArray(summary)) {
    return summary as Record<string, unknown>;
  }
  return null;
}

// 用料反查 row → contract materialLinkResource. MaterialLinkRow ($inferSelect)
// already carries the wire fields; coerce the nullable contentOutputId and
// narrow entityType to the DTO union.
function toMaterialLinkResource(row: MaterialLinkRow): MaterialLinkResource {
  return {
    id: row.id,
    userId: row.userId,
    projectId: row.projectId,
    contentOutputId: row.contentOutputId ?? null,
    entityType: row.entityType as MaterialLinkResource["entityType"],
    entityId: row.entityId,
    role: row.role,
    stage: row.stage,
    addedByType: row.addedByType,
    priority: row.priority,
    createdAt: row.createdAt,
  };
}

function toAssetFileResource(row: AssetFileRow): AssetFileResource {
  return {
    id: row.id,
    assetId: row.assetId,
    versionNumber: row.versionNumber,
    storageKey: row.storageKey,
    mimeType: row.mimeType,
    fileSize: row.fileSize,
    checksum: row.checksum,
    width: row.width ?? null,
    height: row.height ?? null,
    durationMs: row.durationMs ?? null,
    mediaMetadata: (row.mediaMetadata ?? {}) as Record<string, unknown>,
    createdAt: row.createdAt,
  };
}

type Input = { params?: unknown; query?: unknown; body?: unknown };

export function createAssetsTransport(
  serviceFactory: (ctx: RequestContext) => AssetsService,
  projection: {readAssetTags?:(ctx:RequestContext,assetIds:string[])=>Promise<Record<string,Array<{id:string;name:string}>>>} = {},
): Transport {
  return {
    async request(endpoint: Endpoint, input, ctx) {
      // All 7 ops are persisted (owned). No ctx ⇒ unauthenticated dispatch ⇒
      // reject before touching the store.
      if (!ctx) throw new AuthenticationError();
      const service = serviceFactory(ctx);
      const withTags=async(rows:AssetRow[],files:Map<string,AssetFileRow>):Promise<AssetResource[]>=>{
        let labels:Record<string,Array<{id:string;name:string}>>|null=null;
        if(rows.length&&projection.readAssetTags){try{labels=await projection.readAssetTags(ctx,rows.map(row=>row.id));}catch(error){console.warn("[assets] tag-read-unavailable",{name:error instanceof Error?error.name:"Other"});}}
        return rows.map(row=>{const value=labels?.[row.id],tags=Array.isArray(value)&&value.every(tag=>tag&&typeof tag.id==="string"&&tag.id.length>0&&typeof tag.name==="string")?value.map(({id,name})=>({id,name})):null;return toAssetResource(row,row.currentFileId?files.get(row.currentFileId)??null:null,tags);});
      };
      // [T-061] Resolve one asset row's current file for the 投影(单行 case 共用)。
      const withFile = async (row: AssetRow): Promise<AssetResource> => {
        const files = row.currentFileId
          ? await service.listFilesByIds(ctx, [row.currentFileId])
          : [];
        return (await withTags([row],new Map(files.map(file=>[file.id,file]))))[0]!;
      };

      const { params, query, body } = (input ?? {}) as Input;
      const p = (params ?? {}) as { assetId?: string; assetFileId?: string; uploadId?: string };
      const q = (query ?? {}) as {
        page?: number;
        pageSize?: number;
        // [T-248 批B] 可选状态过滤(契约 assets.list query.status):缺省 active。
        status?: "active" | "deleted";
      };

      switch (endpoint.id) {
        case "assets.search": {
          const input=(query??{}) as {query?:string;limit?:number;cursor?:string|null;assetTypes?:Array<"image"|"video"|"audio"|"document"|"subtitle">};
          const result=await service.searchAssets(ctx,{query:input.query??"",limit:input.limit??24,cursor:input.cursor,assetTypes:input.assetTypes});
          const ids=result.rows.map(row=>row.currentFileId).filter((id):id is string=>Boolean(id));
          const files=new Map((await service.listFilesByIds(ctx,ids)).map(file=>[file.id,file]));
          return {data:{items:await withTags(result.rows,files),nextCursor:result.nextCursor},meta:{requestId:ctx.requestId}};
        }
        case "assets.gallery": {
          const {rows,files,labels,meta} = await service.gallery(ctx,ENDPOINTS.getAssetGallery.query.parse(query ?? {}));
          const items = rows.map(row => {
            const file = row.currentFileId ? files.get(row.currentFileId) : null;
            return toAssetResource(row,file ?? null,labels.get(row.id) ?? []);
          });
          return {data:{...meta,items},meta:{requestId:ctx.requestId}};
        }
        case "assets.list": {
          const page = q.page ?? 1;
          const pageSize = q.pageSize ?? 20;
          const { rows, files } = await service.listAssetPage(ctx, {
            limit: pageSize,
            cursor: null,
            offset: (page - 1) * pageSize,
            // [T-248 批B] "deleted" = 回收站视图读回已回收素材(供还原)。
            status: q.status,
          });
          return {
            data: await withTags(rows, files),
            meta: {
              requestId: ctx.requestId,
              page,
              pageSize,
              total: rows.length,
            },
          };
        }
        case "assets.uploads.create": {
          const b = (body ?? {}) as {
            assetType: string;
            mimeType: string;
            fileSize: number;
            projectId?: string;
            fileName?: string;
          };
          const dto: AssetUpload = await service.createUpload(ctx, b);
          return { data: dto, meta: { requestId: ctx.requestId } };
        }
        case "assets.uploads.complete": {
          const b = (body ?? {}) as { name: string };
          const row = await service.completeUpload(ctx, p.uploadId ?? "", b);
          return {
            data: await withFile(row),
            meta: { requestId: ctx.requestId },
          };
        }
        case "assets.downloadUrl": {
          // [T-055d SPEC §7.2] 下载 = 复制:签名 GET URL + 建议保存名。
          const dto = await service.getDownloadUrl(ctx, p.assetId ?? "");
          return { data: dto, meta: { requestId: ctx.requestId } };
        }
        case "assets.fileDownloadUrl": {
          const dto = await service.getAssetFileDownloadUrl(ctx, p.assetId ?? "", p.assetFileId ?? "");
          return { data: dto, meta: { requestId: ctx.requestId } };
        }
        case "assets.get": {
          const row = await service.getAsset(ctx, p.assetId ?? "");
          return {
            data: await withFile(row),
            meta: { requestId: ctx.requestId },
          };
        }
        case "assets.files.create": {
          const b = (body ?? {}) as { storageKey: string };
          const row = await service.addAssetFile(ctx, p.assetId ?? "", b);
          return {
            data: toAssetFileResource(row),
            meta: { requestId: ctx.requestId },
          };
        }
        case "assets.trash": {
          const row = await service.trashAsset(ctx, p.assetId ?? "");
          return {
            data: await withFile(row),
            meta: { requestId: ctx.requestId },
          };
        }
        case "assets.restore": {
          const row = await service.restoreAsset(ctx, p.assetId ?? "");
          return {
            data: await withFile(row),
            meta: { requestId: ctx.requestId },
          };
        }
        case "assets.commit": {
          // [T-219] 确认门:pending → active + stamp 当前号,返回更新后 asset(进素材库)。
          const b = (input.body ?? {}) as { expectedSourceUrl?: string };
          const row = await service.commitPendingAsset(
            ctx,
            p.assetId ?? "",
            b.expectedSourceUrl,
          );
          return {
            data: await withFile(row),
            meta: { requestId: ctx.requestId },
          };
        }
        case "assets.favorite.toggle": {
          const row = await service.toggleFavorite(ctx, p.assetId ?? "");
          return {
            data: await withFile(row),
            meta: { requestId: ctx.requestId },
          };
        }
        case "assets.usage.list": {
          const rows = await service.listAssetUsage(ctx, p.assetId ?? "");
          return {
            data: rows.map(toMaterialLinkResource),
            meta: {
              requestId: ctx.requestId,
              page: 1,
              // listEnvelope 要求 pageSize > 0；空用料链的 total 可以为 0，但分页容量不能
              // 跟结果条数一起变成 0，否则客户端在创建第一条项目关联之前就会校验失败。
              pageSize: Math.max(rows.length, 1),
              total: rows.length,
            },
          };
        }
        default:
          throw new UnsupportedOperationError(endpoint.id);
      }
    },
  };
}
