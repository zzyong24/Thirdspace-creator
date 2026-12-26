import {productionScriptReadBody,productionScriptProposeBody,workEditorContext,workEditorCandidate} from '../resources/work-editor';
import {productionRoughCutCreateBody,productionRoughCutCreated,productionRoughCutRequest,productionRoughCutAdoptBody} from '../resources/production-rough-cut';
import {productionConversionPrepareBody,productionConversionAdoptBody,productionConversionRequest} from '../resources/production-conversion';
import {productionTranscriptCreateBody,productionTranscriptAdoptBody,productionTranscriptRequest} from '../resources/production-transcripts';
import {productionSourceRetryBody,productionSourcePrepareBody,productionSourceAdoptBody,productionSourceRequest} from "../resources/production-editor";
import { z } from "zod";
import { defineEndpoint } from "../endpoint-definition";
import { id, iso8601 } from "../primitives";
import {
  productionResource,
  productionSegmentResource,
  exportRecordResource,
  materialExportResource,
} from "../resources/production";
import { productionEditorDocument,productionEditorVersion,productionEditorHistory,productionEditorHistoryQuery,
  productionEditorSaveBody,productionEditorApplyBody,productionEditorRestoreBody,productionEditorRequestId,
  productionEditorRenderBody,productionEditorRenderRequest,productionEditorRenders,productionEditorPreviewBody,productionEditorPreview } from "../resources/production-editor";

const outputParams = z.object({ outputId: id });
const productionParams = z.object({ productionId: id });
const exportParams = z.object({ exportId: id });

// SPEC §13 "制作 / Production" group.
export const productionOperations = {
  readProductionEditorScript:defineEndpoint({id:'outputs.production.editor.script.read',method:'POST',path:'/outputs/:outputId/production/editor/script/read',params:outputParams,body:productionScriptReadBody,response:workEditorContext,fr:['FR-1274-01']}),
  proposeProductionEditorScript:defineEndpoint({id:'outputs.production.editor.script.propose',method:'POST',path:'/outputs/:outputId/production/editor/script/propose',params:outputParams,body:productionScriptProposeBody,response:workEditorCandidate,fr:['FR-1274-01']}),
 prepareProductionEditorConversion:defineEndpoint({id:"outputs.production.editor.convert.prepare",method:"POST",path:"/outputs/:outputId/production/editor/convert",params:outputParams,body:productionConversionPrepareBody,response:productionConversionRequest,fr:["FR-850-1"]}),
 getProductionEditorConversion:defineEndpoint({id:"outputs.production.editor.convert.get",method:"GET",path:"/outputs/:outputId/production/editor/convert/:requestId",params:outputParams.extend({requestId:productionEditorRequestId}),response:productionConversionRequest,fr:["FR-850-1"]}),
 adoptProductionEditorConversion:defineEndpoint({id:"outputs.production.editor.convert.adopt",method:"POST",path:"/outputs/:outputId/production/editor/convert/adopt",params:outputParams,body:productionConversionAdoptBody,response:productionEditorVersion,fr:["FR-850-1"]}),
 createProductionEditorTranscript:defineEndpoint({id:"outputs.production.editor.transcripts.create",method:"POST",path:"/outputs/:outputId/production/editor/transcripts",params:outputParams,body:productionTranscriptCreateBody,response:productionTranscriptRequest,fr:["FR-850-1"]}),
 getProductionEditorTranscript:defineEndpoint({id:"outputs.production.editor.transcripts.get",method:"GET",path:"/outputs/:outputId/production/editor/transcripts/:requestId",params:outputParams.extend({requestId:productionEditorRequestId}),response:productionTranscriptRequest,fr:["FR-850-1"]}),
 adoptProductionEditorTranscript:defineEndpoint({id:"outputs.production.editor.transcripts.adopt",method:"POST",path:"/outputs/:outputId/production/editor/transcripts/adopt",params:outputParams,body:productionTranscriptAdoptBody,response:productionEditorVersion,fr:["FR-850-1"]}),
 retryProductionEditorSource:defineEndpoint({id:"outputs.production.editor.sources.retry",method:"POST",path:"/outputs/:outputId/production/editor/sources/retry",params:outputParams,body:productionSourceRetryBody,response:productionSourceRequest,fr:["FR-850-1"]}),
 prepareProductionEditorSource:defineEndpoint({id:"outputs.production.editor.sources.prepare",method:"POST",path:"/outputs/:outputId/production/editor/sources",params:outputParams,body:productionSourcePrepareBody,response:productionSourceRequest,fr:["FR-850-1"]}),
 getProductionEditorSource:defineEndpoint({id:"outputs.production.editor.sources.get",method:"GET",path:"/outputs/:outputId/production/editor/sources/:requestId",params:outputParams.extend({requestId:productionEditorRequestId}),response:productionSourceRequest,fr:["FR-850-1"]}),
 adoptProductionEditorSource:defineEndpoint({id:"outputs.production.editor.sources.adopt",method:"POST",path:"/outputs/:outputId/production/editor/sources/adopt",params:outputParams,body:productionSourceAdoptBody,response:productionEditorVersion,fr:["FR-850-1"]}),
  previewProductionEditor:defineEndpoint({id:"outputs.production.editor.preview",method:"POST",path:"/outputs/:outputId/production/editor/preview",params:outputParams,body:productionEditorPreviewBody,response:productionEditorPreview,fr:["FR-1035-2"]}),
  createProductionRoughCut:defineEndpoint({id:'outputs.production.editor.rough-cut.create',method:'POST',path:'/outputs/:outputId/production/editor/rough-cut',params:outputParams,body:productionRoughCutCreateBody,response:productionRoughCutCreated,fr:['FR-850']}),
  getProductionRoughCut:defineEndpoint({id:'outputs.production.editor.rough-cut.get',method:'GET',path:'/outputs/:outputId/production/editor/rough-cut/:requestId',params:outputParams.extend({requestId:productionEditorRequestId}),response:productionRoughCutRequest,fr:['FR-850']}),
  adoptProductionRoughCut:defineEndpoint({id:'outputs.production.editor.rough-cut.adopt',method:'POST',path:'/outputs/:outputId/production/editor/rough-cut/adopt',params:outputParams,body:productionRoughCutAdoptBody,response:productionEditorVersion,fr:['FR-850']}),
  getProductionEditor:defineEndpoint({id:"outputs.production.editor.get",method:"GET",path:"/outputs/:outputId/production/editor",params:outputParams,response:productionEditorDocument,fr:["FR-1035-1"]}),
  saveProductionEditor:defineEndpoint({id:"outputs.production.editor.save",method:"PUT",path:"/outputs/:outputId/production/editor",params:outputParams,body:productionEditorSaveBody,response:productionEditorVersion,fr:["FR-1035-5"]}),
  applyProductionEditor:defineEndpoint({id:"outputs.production.editor.apply",method:"POST",path:"/outputs/:outputId/production/editor/apply",params:outputParams,body:productionEditorApplyBody,response:productionEditorVersion,fr:["FR-1035-3"]}),
  restoreProductionEditor:defineEndpoint({id:"outputs.production.editor.restore",method:"POST",path:"/outputs/:outputId/production/editor/restore",params:outputParams,body:productionEditorRestoreBody,response:productionEditorVersion,fr:["FR-1035-5"]}),
  listProductionEditorVersions:defineEndpoint({id:"outputs.production.editor.versions.list",method:"GET",path:"/outputs/:outputId/production/editor/versions",params:outputParams,query:productionEditorHistoryQuery,response:productionEditorHistory,fr:["FR-1035-5"]}),
  getProductionEditorVersion:defineEndpoint({id:"outputs.production.editor.versions.get",method:"GET",path:"/outputs/:outputId/production/editor/versions/:revision",params:outputParams.extend({revision:z.number().int().nonnegative()}),response:productionEditorVersion,fr:["FR-1035-5"]}),
  getProductionEditorReceipt:defineEndpoint({id:"outputs.production.editor.receipt.get",method:"GET",path:"/outputs/:outputId/production/editor/receipts/:requestId",params:outputParams.extend({requestId:productionEditorRequestId}),response:productionEditorVersion.nullable(),fr:["FR-1035-5"]}),
  renderProductionEditor:defineEndpoint({id:"outputs.production.editor.render",method:"POST",path:"/outputs/:outputId/production/editor/render",params:outputParams,body:productionEditorRenderBody,response:productionEditorRenderRequest,fr:["FR-1035-5"]}),
  listProductionEditorRenders:defineEndpoint({id:"outputs.production.editor.renders.list",method:"GET",path:"/outputs/:outputId/production/editor/renders",params:outputParams,query:productionEditorHistoryQuery,response:productionEditorRenders,fr:["FR-1035-5"]}),
  getOutputProduction: defineEndpoint({
    id: "outputs.production.get",
    method: "GET",
    path: "/outputs/:outputId/production",
    params: outputParams,
    response: productionResource,
    fr: ["FR-PRODUCTION-GET"],
  }),
  putOutputProduction: defineEndpoint({
    id: "outputs.production.put",
    method: "PUT",
    path: "/outputs/:outputId/production",
    params: outputParams,
    body: z.object({
      productionMode: z
        .enum(["remote_recording", "screen_capture", "studio"])
        .optional(),
      status: z
        .enum(["drafting", "recording", "editing", "rendering", "ready"])
        .optional(),
      recordingConfig: z.record(z.string(), z.unknown()).optional(),
      subtitleConfig: z.record(z.string(), z.unknown()).optional(),
    }),
    response: productionResource,
    fr: ["FR-PRODUCTION-UPDATE"],
  }),
  confirmProductionEditingPlan: defineEndpoint({
    id: "outputs.production.editingPlan.confirm",
    method: "PUT",
    path: "/outputs/:outputId/production/editing-plan",
    params: outputParams,
    body: z.object({
      expectedRevision: z.number().int().nonnegative(),
      plan: z.object({
        sourceTaskId: id.nullable(),
        sourceRenderTaskId: id.nullable().optional(),
        // 复用项目统一 ISO 时间契约。禁止调用 Zod 4 的 deprecated `.datetime()`：
        // Next 16 Turbopack 会在 client chunk 内触发 classic/schemas ↔ iso 的 TDZ 循环，
        // 导致整个桌面页面在 hydration 时白屏。
        confirmedAt: iso8601,
        decisions: z.record(z.string(), z.unknown()),
        renderProps: z.record(z.string(), z.unknown()),
        // 与本次分镜同源的项目素材快照；刷新后 B-roll 下拉不得只剩 assetId。
        inventory: z.array(z.record(z.string(), z.unknown())).optional(),
        // 用户明确剔除的素材是当前分镜版本的一部分；刷新、重试和局部调整都必须继承。
        excludedAssetIds: z.array(id).optional(),
      }),
    }),
    response: productionResource,
    fr: ["FR-703-EDITING-PLAN-CONFIRM"],
  }),
  removeProductionEditingPlanBroll: defineEndpoint({
    id: "outputs.production.editingPlan.broll.remove",
    method: "PUT",
    path: "/outputs/:outputId/production/editing-plan/broll/remove",
    params: outputParams,
    body: z.object({
      expectedRevision: z.number().int().nonnegative(),
      assetId: id,
    }),
    response: productionResource,
    fr: ["FR-703-13", "FR-881-BROLL-REMOVE"],
  }),
  createProductionSegment: defineEndpoint({
    id: "productions.segments.create",
    method: "POST",
    path: "/productions/:productionId/segments",
    params: productionParams,
    body: z.object({
      title: z.string().min(1),
      position: z.number().int(),
      startMs: z.number().int(),
      endMs: z.number().int(),
      // SEAM-04:拍摄章节溯源到脚本段。调用方按位置对应(第 N 章 ↔ 脚本第 N 段)填脚本段 id;
      // 无对应来源时省略 → 落 null(诚实空,不编造溯源)。
      scriptSectionId: id.optional(),
    }),
    response: productionSegmentResource,
    fr: ["FR-PRODUCTION-SEGMENT-CREATE"],
  }),
  // [T-051 2e] 章节列表读 op —— create 写了但此前无读回,时间线永远空(写真读假)。
  listSegments: defineEndpoint({
    id: "productions.segments.list",
    method: "GET",
    path: "/productions/:productionId/segments",
    params: productionParams,
    response: productionSegmentResource,
    isList: true,
    fr: ["FR-PRODUCTION-SEGMENTS-LIST"],
  }),
  createProductionExport: defineEndpoint({
    id: "productions.exports.create",
    method: "POST",
    path: "/productions/:productionId/exports",
    params: productionParams,
    body: z.object({
      format: z.string().min(1),
      resolution: z.string().min(1),
      aspectRatio: z.string().min(1),
    }),
    response: exportRecordResource,
    fr: ["FR-PRODUCTION-EXPORT-CREATE"],
  }),
  estimateProductionMaterials: defineEndpoint({
    id: "productions.exports.materials.estimate",
    method: "GET",
    path: "/projects/:projectId/exports/materials/estimate",
    params: z.object({ projectId: id }),
    response: z.object({
      fileCount: z.number().int().nonnegative(),
      totalBytes: z.number().int().nonnegative(),
      missingCount: z.number().int().nonnegative(),
      excludedCount: z.number().int().nonnegative(),
    }),
    fr: ["FR-PRODUCTION-EXPORT-MATERIALS"],
  }),
  // [T-366b] 素材包统一导出:项目关联全部素材 + 口播稿 + 编导说明 readme + manifest
  // 本地打包成 zip 后只落对象存储的一次性下载产物，不创建 asset，返回签名下载 URL。诚实门:包是「原素材+
  // 编导说明」,不是可一键导入的剪映工程(VP-05,文案在前端与 readme 头)。
  exportProductionMaterials: defineEndpoint({
    id: "productions.exports.materials",
    method: "POST",
    path: "/productions/:productionId/exports/materials",
    params: productionParams,
    response: materialExportResource,
    fr: ["FR-PRODUCTION-EXPORT-MATERIALS"],
  }),
  completeExport: defineEndpoint({
    id: "exports.complete",
    method: "POST",
    path: "/exports/:exportId/complete",
    params: exportParams,
    body: z.object({ resultAssetId: id }),
    // 首次确认关联成功时无需额外读取。回执重复或派生写失败时核对当前主成片。
    response: exportRecordResource.extend({ primaryLinkNeedsCheck: z.literal(true).optional() }),
    fr: ["FR-PRODUCTION-EXPORT-COMPLETE"],
  }),
} as const;
