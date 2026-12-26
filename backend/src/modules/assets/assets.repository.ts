import {readAssetGallery,type GalleryQuery} from "./assets-gallery";
import {exists, like, lt, or} from "drizzle-orm";
import {withWorkspaceParentWrite, withWorkspaceWrite, type WorkspaceWriteTx} from "../../workspace-write";
import {ConflictError as WorkspaceConflictError} from "../../errors";
import {workspaceFilter,workspaceStamp,assertWritableWorkspace,type WorkspaceKey} from "../../workspace-scope";
import { and, asc, eq, desc, inArray, sql, type Db } from "@creatoros/backend";
import { materialLinks } from "@creatoros/backend";
import { assets, assetFiles, assetUploads } from "./assets.db-schema";
import { OwnershipError, ConflictError } from "./assets.errors";
import type { HeadObjectResult } from "./object-storage";

// Inverse-usage read row (用料反查): the 用料链 edges that reference an asset.
// We import the materialLinks TABLE (not the material-links module/repo — no
// cross-module repo import) for a user-scoped read of the BillOfMaterials edges
// pointing AT this asset. Shape == contract materialLinkResource.
export type MaterialLinkRow = typeof materialLinks.$inferSelect;

// Assets repository (foundation §5.2) — user-scoped queries ONLY. Every
// read/write on `assets`/`asset_uploads` filters on `userId`; `asset_files`
// queries scope by an ownership gate on the parent asset (foundation §1/§2,
// SPEC §10/§20). There is NO unscoped select/update.
//
// `userId` comes from RequestContext, passed per-call (NOT baked into deps): one
// repo instance serves all users; the service threads `ctx.userId`. The clock/id
// generator are injected (`deps`) for deterministic tests.
//
// §12 invariants are enforced by the SERVICE (the repo never transitions on its
// own): the repo only stamps `status='active'` at insert and exposes
// updateAssetStatus for the service to drive trash/restore/archive.

// isFavorite is a notNull(.default(false)) column added for 收藏 persistence.
// We mark it OPTIONAL on the exported AssetRow so external seeders (the shared
// persistence-client `toAssetRow` mapper, outside this module's lane) that build
// an AssetRow literal without 收藏 still type-check — the DB column defaults to
// false on insert, and every reader (transport/service) coalesces `?? false`.
export type AssetRow = Omit<typeof assets.$inferSelect, "isFavorite"> & {
  isFavorite?: boolean;
};
// 归档不解除已有项目引用。待确认、回收项不进入项目素材包。
export const MATERIAL_ASSET_STATUSES: readonly string[] = ["active", "archived"];
type AssetFileDbRow = typeof assetFiles.$inferSelect;
export type AssetUploadRow = typeof assetUploads.$inferSelect;

// fileSize is bigint; pglite returns it as a JS number, but Number() it
// defensively so the DTO stays numeric (assetFileResource.fileSize is int).
export type AssetFileRow = Omit<AssetFileDbRow, "fileSize"> & {
  fileSize: number;
};

export interface RepoDeps {
  now: () => string; // ISO-8601 clock (injected for deterministic tests)
  nextId: (prefix: string) => string; // id generator (deterministic in tests)
}

export interface ListAssetsQuery {
  limit: number;
  cursor: string | null;
  /** page/pageSize transport 的稳定偏移；既有 cursor 调用缺省为 0。 */
  offset?: number;
  // [T-248 批B] 可选状态过滤:缺省 "active"(既有调用不变);"deleted" = 回收站
  // 视图读回已回收素材(还原入口的读侧配套)。
  status?: "active" | "deleted";
}

export interface InsertAssetFileInput {
  assetId: string;
  storageKey: string;
  mimeType: string;
  fileSize: number;
  checksum: string;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  mediaMetadata: Record<string, unknown>;
}

type FirstVersionInput = {
  assetType: string;
  name: string;
  description?: string;
  status: "pending" | "active";
  storageKey: string;
  mimeType: string;
  fileSize: number;
  head: HeadObjectResult;
};

export interface AssetRepository {
  seedAssets(rows: AssetRow[]): Promise<void>;
  seedAssetFiles(rows: AssetFileRow[]): Promise<void>;
  // [T-332 S2] claimOrphanAssets 已退役(SPEC §4.4):清库世界没有孤儿,采集/AI 生成
  //   的 asset 出生即带号(ctx 账号由绑定/job 派生),不存在「先落 NULL 再认领」的窗口。
  // [T-219] 确认门:把 user 名下某 pending asset 翻成 active(幂等:已 active / 不存在 /
  //   越权 → 返 null,不误翻 archived/deleted)。[T-332 S2] accountId 收紧为必填 string 且
  //   叠进 WHERE:pending 出生即带号(ISO-03),跨号确认 → 不命中 → null(§4.6 确认门
  //   二次校验:换号后不能把 A 号的 pending 确认进 B 号)。
  commitPendingAsset(
    userId: string,
    assetId: string,
    accountId: string|WorkspaceKey,
  ): Promise<AssetRow | null>;
  // [T-332 S2] owned-root(assets)方法的 accountId 收紧为**必填 string**(strict 门,
  // SPEC §4.1):service 层断言 requireAccountId 后传入,repo 不再有 undefined 退化全量
  // 的分支。repo 是单例、userId 随调用传,故 accountId 也随调用传(不能 baked 进 deps)。
  searchAssets(userId:string,accountId:string|WorkspaceKey,input:{query:string;limit:number;after?:{createdAt:string;id:string};assetTypes?:string[]}):Promise<AssetRow[]>;
  gallery(userId:string, query:GalleryQuery, scope:WorkspaceKey):ReturnType<typeof readAssetGallery>;
  listAssetMetadata(userId:string, assetIds:string[], scope:WorkspaceKey):Promise<{
    assetId:string;name:string;fileSize:number;mimeType:string;
  }[]>;
  listAssets(
    userId: string,
    query: ListAssetsQuery,
    accountId: string|WorkspaceKey,
  ): Promise<AssetRow[]>;
  listReadableAssetIds(userId:string,assetIds:string[],scope:string|WorkspaceKey):Promise<string[]>;
  getAsset(
    userId: string,
    assetId: string,
    accountId: string|WorkspaceKey,
  ): Promise<AssetRow | null>;
  /**
   * [T-251] 按来源 URL 反查最近一条 document 类 asset(web.read 落库时把 sourceUrl 存进
   * current file 的 mediaMetadata)。**pending/active 都算**(pending = 已抓到全文但用户还没点
   * 「存入素材库」——重读同 URL 不重新抓取的语义对它同样成立)。查不到 → null。user-scoped +
   * strict 按号门(与 getAsset 同门)。
   */
  findAssetBySourceUrl(
    userId: string,
    sourceUrl: string,
    accountId: string|WorkspaceKey,
  ): Promise<AssetRow | null>;
  insertGeneratedAsset(
    userId: string,
    input: FirstVersionInput,
    scope: WorkspaceKey,
  ): Promise<AssetRow>;
  insertAsset(
    userId: string,
    input: {
      assetType: string;
      name: string;
      description?: string;
      currentFileId: string | null;
      // [T-219] 出生态(缺省 active,兼容所有既有调用)。截图端口传 'pending' → 待确认门翻转
      //   才进素材库(list 按 active 过滤,pending 天然不显示)。
      status?: string;
    },
    accountId: string|WorkspaceKey,
  ): Promise<AssetRow>;
  updateAssetStatus(
    userId: string,
    assetId: string,
    patch: {
      status?: string;
      deletedAt?: string | null;
      currentFileId?: string;
      isFavorite?: boolean;
    },
    accountId: string|WorkspaceKey,
  ): Promise<AssetRow | null>;
  // 用料反查 (mirror material-links list, inverse direction): the user-scoped 用料链
  // edges whose entity_type='asset' AND entity_id=assetId — i.e. which 创作 use
  // this asset. Newest-first. No ownership gate on the asset itself here; the
  // SERVICE asserts asset ownership first (requireAsset) before calling this.
  listAssetUsage(userId: string, assetId: string): Promise<MaterialLinkRow[]>;
  // [T-332 S2] 子表(asset_files)方法带必填 accountId:父锚(assets)by-id 门叠号
  // (§4.5 号一致性门),跨号 asset 的文件不可达。
  listAssetFiles(
    userId: string,
    assetId: string,
    accountId: string|WorkspaceKey,
  ): Promise<AssetFileRow[]>;
  /** 文件可能来自前一次素材查询。读取文件的同一条 SQL 仍按当前工作区复核父素材。 */
  listFilesByIds(fileIds: string[], userId: string, scope: WorkspaceKey): Promise<AssetFileRow[]>;
  // [T-055h asset.classify] 把 AI 归类结果(一句话描述等)合并进某 asset 当前文件的
  // mediaMetadata(jsonb merge,不动其他键)。文件不存在 → no-op(诚实静默,分类是增强)。
  mergeFileMetadata(
    userId: string,
    assetId: string,
    patch: Record<string, unknown>,
    accountId: string|WorkspaceKey,
  ): Promise<void>;
  // [T-146 切片 a] 落文档抽取结果到 current file:extractedText(全文,可空)+ extractStatus
  // (done/failed/unsupported)。文件不存在 → no-op(诚实静默,抽取是增强)。要点卡 materialSummary
  // 走 mergeFileMetadata(jsonb),与此分开(全文/状态是独立列,要点卡是 metadata)。
  updateFileExtraction(
    userId: string,
    assetId: string,
    patch: { extractedText?: string | null; extractStatus?: string },
    accountId: string|WorkspaceKey,
  ): Promise<void>;
  /**
   * [T-298] 条件回填旧 local-fs 视频占位元信息。repository 再做一次父资产
   * user+account 归属校验、currentFile 校验和精确旧签名 CAS，避免后台探针在
   * 列表返回后发生竞态时覆盖新文件或人工修正过的数据。
   */
  backfillLegacyMediaMetadata(
    userId: string,
    assetId: string,
    fileId: string,
    patch: {
      durationMs: number;
      width: number;
      height: number;
      backfilledAt: string;
    },
    accountId: string|WorkspaceKey,
    beforeProbe?: Pick<AssetFileRow,"height"|"storageKey"|"checksum">,
  ): Promise<boolean>;
  insertAssetFile(
    userId: string,
    input: InsertAssetFileInput,
    accountId: string|WorkspaceKey,
  ): Promise<AssetFileRow>;
  createUploadSession(
    userId: string,
    input: {
      accountId: string|WorkspaceKey;
      assetId: string;
      assetType: string;
      mimeType: string;
      fileSize: number;
      storageKey: string;
      expiresAt: string;
    },
  ): Promise<AssetUploadRow>;
  getUploadSession(
    userId: string,
    uploadId: string,
    accountId: string|WorkspaceKey,
  ): Promise<AssetUploadRow | null>;
  /**
   * 把上传凭证、首个文件版本与稳定 assetId 在同一事务内物化。重复调用返回同一
   * asset；任一步失败都会回滚，不留下半成品。
   */
  completeUploadSession(
    userId: string,
    uploadId: string,
    accountId: string|WorkspaceKey,
    input: { name: string; head: HeadObjectResult },
  ): Promise<AssetRow | null>;
}

function parseFile(row: AssetFileDbRow): AssetFileRow {
  return { ...row, fileSize: Number(row.fileSize) };
}

export function createAssetRepository(
  db: Db,
  deps: RepoDeps,
): AssetRepository {
  // [T-332 S2] 按号隔离 strict 门:一律 `workspaceFilter(assets, accountId)`,参数必填
  // string(service 层 requireAccountId 断言后传入)—— 不再有 undefined 退化全量的
  // lenient 分支(拍板 ② 废除存量兜底)。asset 出生即带号(ISO-03),读侧永不放宽。
  function accountGate(accountId: string|WorkspaceKey) {
    return workspaceFilter(assets, accountId);
  }

  function readableGate(scope:string|WorkspaceKey) {
    if(typeof scope==="string"||scope.kind!=="group")return accountGate(scope);
    return or(accountGate(scope),sql`EXISTS(SELECT 1 FROM resource_access_grants g WHERE g.user_id=${assets.userId} AND g.target_group_id=${scope.id} AND g.resource_type='asset' AND g.resource_id=${assets.id} AND g.revoked_at IS NULL)`)!;
  }

  // 上传与服务端生成共用首版写入。父行出生即带真实文件 ID，两行只在同一事务内可见。
  async function insertFirstVersion(
    tx: WorkspaceWriteTx,
    userId: string,
    scope: string | WorkspaceKey,
    assetId: string,
    input: FirstVersionInput,
  ) {
    const fileId = deps.nextId("afile");
    const now = deps.now();
    const [asset] = await tx.insert(assets).values({
      id: assetId,
      userId,
      ...workspaceStamp(scope),
      currentFileId: fileId,
      assetType: input.assetType,
      name: input.name,
      description: input.description ?? "",
      status: input.status,
      createdAt: now,
      updatedAt: now,
    }).returning();
    await tx.insert(assetFiles).values({
      id: fileId,
      assetId,
      versionNumber: 1,
      storageKey: input.storageKey,
      mimeType: input.head.mimeType || input.mimeType,
      fileSize: input.head.fileSize || input.fileSize,
      checksum: input.head.checksum,
      width: input.head.width,
      height: input.head.height,
      durationMs: input.head.durationMs,
      mediaMetadata: input.head.mediaMetadata,
      createdAt: now,
    });
    return asset!;
  }

  // Internal ownership gate reused by the file methods (cross-user / unknown id
  // is indistinguishable → 404, never reveal existence). [T-332 S2] accountId 必填:
  // by-id 读叠「号一致性门」(SPEC §4.5)—— 跨号 asset 与不存在同貌(404),子表方法
  // (insertAssetFile/listAssetFiles)经此门透传属主 + 账号维度。
  async function requireOwnedAsset(
    userId: string,
    assetId: string,
    accountId: string|WorkspaceKey,
  ): Promise<AssetRow> {
    const rows = await db
      .select()
      .from(assets)
      .where(
        and(
          eq(assets.id, assetId),
          eq(assets.userId, userId),
          readableGate(accountId),
        ),
      );
    const row = rows[0];
    if (!row) throw new OwnershipError("Asset not found");
    return row;
  }

  return {
    async commitPendingAsset(userId, assetId, accountId) {
      await assertWritableWorkspace(db,{userId,...workspaceStamp(accountId),requestId:"asset-write",source:"user"});
      // 只翻 pending → active(WHERE status='pending' 保证幂等 + 不误动其他态)。
      // [T-332 S2] WHERE 叠账号门:pending 出生即带号(ISO-03),确认时二次校验与当前
      // ctx 一致(SPEC §4.6)—— 换号后确认别号的 pending → 不命中 → null(service 404)。
      await db
        .update(assets)
        .set({ status: "active", updatedAt: deps.now() })
        .where(
          and(
            eq(assets.id, assetId),
            eq(assets.userId, userId),
            accountGate(accountId),
            eq(assets.status, "pending"),
          ),
        );
      // 回读 user+account-scoped:WHERE 未命中(非 pending / 越权 / 跨号 / 不存在)→
      // 读也返 null → service 抛 404。
      const rows = await db
        .select()
        .from(assets)
        .where(
          and(
            eq(assets.id, assetId),
            eq(assets.userId, userId),
            accountGate(accountId),
          ),
        );
      const row = rows[0];
      // 命中且已 active 才算翻转成功;若该 id 是本 user 本号的但当时非 pending(已
      // active/deleted),回读会拿到它但状态不是我们刚翻的 —— 用 status==='active'
      // 兜底判定(commit 幂等语义)。
      return row && row.status === "active" ? row : null;
    },

    async seedAssets(rows) {
      if (rows.length === 0) return;
      await db.insert(assets).values(rows).onConflictDoNothing();
    },
    async seedAssetFiles(rows) {
      if (rows.length === 0) return;
      await db.insert(assetFiles).values(rows).onConflictDoNothing();
    },

    async searchAssets(userId,accountId,input){
      // SEMANTIC_BOUNDARY_ALLOW: 用户明确的字面名称检索，不做语义分类或素材选择。
      const pattern="%"+input.query.replace(/[\\%_]/g,"\\$&")+"%";
      return db.select().from(assets).where(and(
        eq(assets.userId,userId),readableGate(accountId),eq(assets.status,"active"),
        sql`${assets.name} ILIKE ${pattern}`,
        input.assetTypes ? inArray(assets.assetType,input.assetTypes) : undefined,
        input.after ? sql`(${assets.createdAt} < ${input.after.createdAt} OR (${assets.createdAt} = ${input.after.createdAt} AND ${assets.id} > ${input.after.id}))` : undefined,
      )).orderBy(desc(assets.createdAt),asc(assets.id)).limit(input.limit);
    },

    gallery(userId,query,scope) {
      return readAssetGallery(db,userId,scope,readableGate(scope),query);
    },

    async listAssetMetadata(userId,assetIds,scope) {
      if (!assetIds.length) return [];
      return db.select({assetId:assets.id,name:assets.name,fileSize:assetFiles.fileSize,mimeType:assetFiles.mimeType})
        .from(assets)
        .innerJoin(assetFiles,and(eq(assets.currentFileId,assetFiles.id),eq(assetFiles.assetId,assets.id)))
        .where(and(eq(assets.userId,userId),readableGate(scope),inArray(assets.status,[...MATERIAL_ASSET_STATUSES]),inArray(assets.id,assetIds)));
    },

    async listAssets(userId, query, accountId) {
      // Default gallery scope: active-only (trash/archived excluded). Ordered
      // newest-first; the cursor is the createdAt of the last seen row (simple
      // keyset pagination consistent with paginationQuery's intent).
      // [T-248 批B] query.status 可选覆盖:"deleted" = 回收站视图(读回已回收素材,
      // 供还原);缺省仍 active-only,既有调用行为不变。
      return db
        .select()
        .from(assets)
        .where(
          and(
            eq(assets.userId, userId),
            eq(assets.status, query.status ?? "active"),
            readableGate(accountId),
            query.cursor ? lt(assets.createdAt, query.cursor) : undefined,
          ),
        )
        .orderBy(desc(assets.createdAt), asc(assets.id))
        .limit(query.limit)
        .offset(Math.max(0, query.offset ?? 0));
    },

    async listReadableAssetIds(userId,assetIds,scope) {
      // SEMANTIC_BOUNDARY_ALLOW: 仅按真实ID去重并复核授权范围/类型，不做标签含义或创作选择。
      const ids=[...new Set(assetIds)];
      if(ids.length>200)throw new ConflictError("素材标签批量读取超过范围");
      if(!ids.length)return [];
      const rows=await db.select({id:assets.id}).from(assets).where(and(eq(assets.userId,userId),inArray(assets.id,ids),readableGate(scope))).orderBy(asc(assets.id));
      return rows.map(row=>row.id);
    },

    async getAsset(userId, assetId, accountId) {
      const rows = await db
        .select()
        .from(assets)
        .where(
          and(
            eq(assets.id, assetId),
            eq(assets.userId, userId),
            readableGate(accountId),
          ),
        );
      return rows[0] ?? null;
    },

    async findAssetBySourceUrl(userId, sourceUrl, accountId) {
      // [T-251] 两步查(jsonb 键匹配放 JS 侧,PGlite/PG 双栈无 SQL 方言分歧):
      //   ① 该 user 的 document 类 asset(pending/active),新→旧;
      //   ② 仅匹配各素材 currentFileId 对应文件的来源，历史版本不代表当前正文。
      const candidates = await db
        .select()
        .from(assets)
        .where(
          and(
            eq(assets.userId, userId),
            eq(assets.assetType, "document"),
            inArray(assets.status, ["pending", "active"]),
            readableGate(accountId),
          ),
        )
        .orderBy(desc(assets.createdAt), asc(assets.id));
      if (candidates.length === 0) return null;
      const files = await db
        .select()
        .from(assetFiles)
        .where(
          inArray(
            assetFiles.assetId,
            candidates.map((a) => a.id),
          ),
        );
      const fileById = new Map(files.map((file) => [file.id, file]));
      return candidates.find((asset) => {
        const current = asset.currentFileId ? fileById.get(asset.currentFileId) : undefined;
        return current?.assetId === asset.id &&
          ((current.mediaMetadata as Record<string, unknown> | null) ?? {})["sourceUrl"] === sourceUrl;
      }) ?? null;
    },

    async insertGeneratedAsset(userId, input, scope) {
      const ctx = { userId, ...workspaceStamp(scope), requestId: "asset-generate", source: "user" as const };
      return withWorkspaceWrite(db, ctx, tx => insertFirstVersion(tx, userId, scope, deps.nextId("asset"), input));
    },

    async insertAsset(userId, input, accountId) {
      await assertWritableWorkspace(db,{userId,...workspaceStamp(accountId),requestId:"asset-write",source:"user"});
      const now = deps.now();
      const id = deps.nextId("asset");
      await db.insert(assets).values({
        id,
        userId,
        // [T-332 S2] create stamp:归到当前号(必填 string,service 断言后传入;ISO-03
        //   出生即带号,不再有 null 兜底)。
        ...workspaceStamp(accountId),
        currentFileId: input.currentFileId,
        assetType: input.assetType,
        name: input.name,
        description: input.description ?? "",
        // [T-219] 出生态可选(缺省 active,兼容既有);截图端口传 'pending' 待确认门翻转。
        status: input.status ?? "active",
        deletedAt: null,
        createdAt: now,
        updatedAt: now,
      });
      const rows = await db.select().from(assets).where(eq(assets.id, id));
      return rows[0]!;
    },

    async updateAssetStatus(userId, assetId, patch, accountId) {
      if(patch.status==='deleted')return db.transaction(async tx=>{
        const scope=workspaceStamp(accountId);
        await assertWritableWorkspace(tx as unknown as Db,{userId,...scope,requestId:"asset-trash",source:"user"});
        if(scope.groupId)await tx.execute(sql`SELECT id FROM account_groups WHERE id=${scope.groupId} AND user_id=${userId} FOR UPDATE`);
        const [owned]=await tx.select().from(assets).where(and(eq(assets.id,assetId),eq(assets.userId,userId),accountGate(accountId))).for('update');
        if(!owned){if(scope.groupId)throw new OwnershipError("素材不属于当前原组");return null;}
        const grants=await tx.execute(sql`SELECT id FROM resource_access_grants WHERE user_id=${userId} AND resource_type='asset' AND resource_id=${assetId} AND revoked_at IS NULL`);
        if(grants.rows.length)throw new ConflictError("素材仍有共享授权，请先查看删除影响并处理授权");
        const [updated]=await tx.update(assets).set({...patch,updatedAt:deps.now()}).where(and(eq(assets.id,assetId),eq(assets.userId,userId),accountGate(accountId))).returning();return updated??null;
      });
      await assertWritableWorkspace(db,{userId,...workspaceStamp(accountId),requestId:"asset-write",source:"user"});
      const set: Record<string, unknown> = { updatedAt: deps.now() };
      if (patch.status !== undefined) set.status = patch.status;
      if (patch.deletedAt !== undefined) set.deletedAt = patch.deletedAt;
      if (patch.currentFileId !== undefined)
        set.currentFileId = patch.currentFileId;
      if (patch.isFavorite !== undefined) set.isFavorite = patch.isFavorite;
      await db
        .update(assets)
        .set(set)
        .where(
          and(
            eq(assets.id, assetId),
            eq(assets.userId, userId),
            accountGate(accountId),
          ),
        );
      // Re-read scoped: if the WHERE matched 0 rows (wrong user/account), the read
      // also returns null, so a cross-user/cross-account update is a no-op → null.
      const rows = await db
        .select()
        .from(assets)
        .where(
          and(
            eq(assets.id, assetId),
            eq(assets.userId, userId),
            accountGate(accountId),
          ),
        );
      return rows[0] ?? null;
    },

    async listAssetUsage(userId, assetId) {
      // 用料反查: user-scoped 用料链 edges that reference THIS asset (entity_type
      // 'asset'). Newest-first. The service has already asserted asset ownership;
      // the userId filter here additionally scopes the edges to the same owner.
      const rows = await db
        .select()
        .from(materialLinks)
        .where(
          and(
            eq(materialLinks.userId, userId),
            eq(materialLinks.entityType, "asset"),
            eq(materialLinks.entityId, assetId),
          ),
        )
        .orderBy(desc(materialLinks.createdAt));
      return rows;
    },

    async listFilesByIds(fileIds, userId, scope) {
      if (fileIds.length === 0) return [];
      const rows = await db
        .select({ file: assetFiles })
        .from(assetFiles)
        .innerJoin(assets, eq(assets.id, assetFiles.assetId))
        .where(and(eq(assets.userId, userId), readableGate(scope), inArray(assetFiles.id, fileIds)));
      return rows.map(({ file }) => file);
    },

    async listAssetFiles(userId, assetId, accountId) {
      await requireOwnedAsset(userId, assetId, accountId); // ownership + 账号门
      const rows = await db
        .select({ file: assetFiles })
        .from(assetFiles)
        .innerJoin(assets, eq(assets.id, assetFiles.assetId))
        .where(and(eq(assets.userId, userId), readableGate(accountId), eq(assetFiles.assetId, assetId)))
        .orderBy(asc(assetFiles.versionNumber));
      return rows.map(({ file }) => parseFile(file));
    },

    async mergeFileMetadata(userId, assetId, patch, accountId) {
      const owned = await db.select({id:assets.id}).from(assets).where(and(eq(assets.userId,userId),eq(assets.id,assetId),accountGate(accountId)));
      if(!owned.length)throw new OwnershipError("素材引用只允许读取，请另存为组内副本");
      await assertWritableWorkspace(db,{userId,...workspaceStamp(accountId),requestId:"asset-write",source:"user"});
      const files = await this.listAssetFiles(userId, assetId, accountId);
      const current = files[files.length - 1];
      if (!current) return;
      await db
        .update(assetFiles)
        .set({
          mediaMetadata: {
            ...((current.mediaMetadata as Record<string, unknown>) ?? {}),
            ...patch,
          },
        })
        .where(eq(assetFiles.id, current.id));
    },

    async updateFileExtraction(userId, assetId, patch, accountId) {
      const owned = await db.select({id:assets.id}).from(assets).where(and(eq(assets.userId,userId),eq(assets.id,assetId),accountGate(accountId)));
      if(!owned.length)throw new OwnershipError("素材引用只允许读取，请另存为组内副本");
      await assertWritableWorkspace(db,{userId,...workspaceStamp(accountId),requestId:"asset-write",source:"user"});
      // [T-146 切片 a] 写 current file 的抽取列。文件不存在 → 静默(与 mergeFileMetadata 一致)。
      const files = await this.listAssetFiles(userId, assetId, accountId);
      const current = files[files.length - 1];
      if (!current) return;
      const set: Record<string, unknown> = {};
      if (patch.extractedText !== undefined) set.extractedText = patch.extractedText;
      if (patch.extractStatus !== undefined) set.extractStatus = patch.extractStatus;
      if (Object.keys(set).length === 0) return;
      await db.update(assetFiles).set(set).where(eq(assetFiles.id, current.id));
    },

    async backfillLegacyMediaMetadata(
      userId,
      assetId,
      fileId,
      patch,
      accountId,
      beforeProbe,
    ) {
      // 探测在事务外完成。写入阶段按组、父素材顺序加锁，读共享不授予原件写权限。
      const ctx = { userId, ...workspaceStamp(accountId), requestId: "asset-backfill", source: "user" as const };
      const parent = { table:assets, id:assets.id, userId:assets.userId, groupId:assets.groupId, accountId:assets.accountId };
      try {
        return await withWorkspaceParentWrite(db, ctx, parent, [assetId], async tx => {
          const current = tx.select({id:assets.id}).from(assets).where(and(
            eq(assets.userId,userId), accountGate(accountId), eq(assets.id,assetId),
            eq(assets.currentFileId,fileId), eq(assets.assetType,"video"),
          ));
          const marker = JSON.stringify({
            legacyMediaProbeBackfilledAt: patch.backfilledAt,
            legacyMediaProbeSource: "local-fs-headObject",
          });
          // 条件与 JSONB 合并同一条语句完成，保留新写入的其他字段和真实 1s 视频的首次回执。
          const changed = await tx.update(assetFiles).set({
            durationMs: patch.durationMs,
            width: patch.width,
            height: patch.height,
            mediaMetadata: sql`${assetFiles.mediaMetadata} || ${marker}::jsonb`,
          }).where(and(
            exists(current), eq(assetFiles.id,fileId), eq(assetFiles.assetId,assetId),
            like(assetFiles.mimeType,"video/%"), eq(assetFiles.durationMs,1000), eq(assetFiles.width,1920),
            beforeProbe && and(
              eq(assetFiles.storageKey,beforeProbe.storageKey),
              eq(assetFiles.checksum,beforeProbe.checksum),
              sql`${assetFiles.height} IS NOT DISTINCT FROM ${beforeProbe.height}`,
            ),
            sql`jsonb_typeof(${assetFiles.mediaMetadata}) = 'object'`,
            sql`NOT (${assetFiles.mediaMetadata} ? 'legacyMediaProbeBackfilledAt')`,
          )).returning({ id:assetFiles.id });
          return changed.length === 1;
        });
      } catch (error) {
        // 探测过程中归组、撤权、归档都属于过期候选，读取仍可正常返回。
        if (error instanceof OwnershipError || error instanceof WorkspaceConflictError) return false;
        throw error;
      }
    },

    async insertAssetFile(userId, input, accountId) {
      const owned = await db.select({id:assets.id}).from(assets).where(and(eq(assets.userId,userId),eq(assets.id,input.assetId),accountGate(accountId)));
      if(!owned.length)throw new OwnershipError("素材引用只允许读取，请另存为组内副本");
      await assertWritableWorkspace(db,{userId,...workspaceStamp(accountId),requestId:"asset-write",source:"user"});
      // Caller must own the asset (cross-user/跨号 → OwnershipError, no leak)。
      await requireOwnedAsset(userId, input.assetId, accountId);
      const existing = await db
        .select()
        .from(assetFiles)
        .where(eq(assetFiles.assetId, input.assetId))
        .orderBy(desc(assetFiles.versionNumber));
      const nextNumber = (existing[0]?.versionNumber ?? 0) + 1;
      const id = deps.nextId("afile");
      await db.insert(assetFiles).values({
        id,
        assetId: input.assetId,
        versionNumber: nextNumber,
        storageKey: input.storageKey,
        mimeType: input.mimeType,
        fileSize: input.fileSize,
        checksum: input.checksum,
        width: input.width,
        height: input.height,
        durationMs: input.durationMs,
        mediaMetadata: input.mediaMetadata,
        createdAt: deps.now(),
      });
      const rows = await db
        .select()
        .from(assetFiles)
        .where(eq(assetFiles.id, id));
      return parseFile(rows[0]!);
    },

    async createUploadSession(userId, input) {
      await assertWritableWorkspace(db,{userId,...workspaceStamp(input.accountId),requestId:"asset-upload",source:"user"});
      const id = deps.nextId("upload");
      await db.insert(assetUploads).values({
        id,
        userId,
        ...workspaceStamp(input.accountId),
        assetId: input.assetId,
        assetType: input.assetType,
        mimeType: input.mimeType,
        fileSize: input.fileSize,
        storageKey: input.storageKey,
        status: "created",
        expiresAt: input.expiresAt,
        createdAt: deps.now(),
      });
      const rows = await db
        .select()
        .from(assetUploads)
        .where(eq(assetUploads.id, id));
      return rows[0]!;
    },

    async getUploadSession(userId, uploadId, accountId) {
      const rows = await db
        .select()
        .from(assetUploads)
        .where(
          and(
            eq(assetUploads.id, uploadId),
            eq(assetUploads.userId, userId),
            workspaceFilter(assetUploads, accountId),
          ),
        );
      return rows[0] ?? null;
    },

    async completeUploadSession(userId, uploadId, accountId, input) {
      await assertWritableWorkspace(db,{userId,...workspaceStamp(accountId),requestId:"asset-write",source:"user"});
      return db.transaction(async (tx) => {
        const sessionRows = await tx
          .select()
          .from(assetUploads)
          .where(
            and(
              eq(assetUploads.id, uploadId),
              eq(assetUploads.userId, userId),
              workspaceFilter(assetUploads, accountId),
            ),
          );
        const session = sessionRows[0];
        if (!session) return null;

        if (session.status === "completed") {
          const existing = await tx
            .select()
            .from(assets)
            .where(
              and(
                eq(assets.id, session.assetId),
                eq(assets.userId, userId),
                workspaceFilter(assets, accountId),
              ),
            );
          return existing[0] ?? null;
        }
        if (session.status !== "created") return null;

        // Content-addressed dedupe: use the authoritative checksum reported by
        // object storage, never the client filename.  Scope is deliberately
        // user + account + asset type so one account can never learn about or
        // reuse another account's private bytes.  Repointing the upload session
        // makes retries return the same stable asset as well.
        const duplicateRows = input.head.checksum
          ? await tx
              .select({ assetId: assets.id })
              .from(assets)
              .innerJoin(
                assetFiles,
                and(
                  eq(assetFiles.id, assets.currentFileId),
                  eq(assetFiles.assetId, assets.id),
                  eq(assetFiles.checksum, input.head.checksum),
                ),
              )
              .where(
                and(
                  eq(assets.userId, userId),
                  workspaceFilter(assets, accountId),
                  eq(assets.assetType, session.assetType),
                  eq(assets.status, "active"),
                ),
              )
              .orderBy(desc(assets.createdAt), asc(assets.id))
              .limit(1)
          : [];
        const duplicateAssetId = duplicateRows[0]?.assetId;
        if (duplicateAssetId) {
          const duplicateAssets = await tx
            .select()
            .from(assets)
            .where(
              and(
                eq(assets.id, duplicateAssetId),
                eq(assets.userId, userId),
                workspaceFilter(assets, accountId),
              ),
            );
          const duplicate = duplicateAssets[0];
          if (!duplicate) return null;
          await tx
            .update(assetUploads)
            .set({
              assetId: duplicate.id,
              status: "completed",
              completedAssetFileId: duplicate.currentFileId,
            })
            .where(
              and(
                eq(assetUploads.id, uploadId),
                eq(assetUploads.userId, userId),
                workspaceFilter(assetUploads, accountId),
                eq(assetUploads.status, "created"),
              ),
            );
          return duplicate;
        }

        const asset = await insertFirstVersion(tx, userId, accountId, session.assetId, {
          assetType: session.assetType,
          name: input.name,
          status: "active",
          storageKey: session.storageKey,
          mimeType: session.mimeType,
          fileSize: session.fileSize,
          head: input.head,
        });
        await tx
          .update(assetUploads)
          .set({ status: "completed", completedAssetFileId: asset.currentFileId })
          .where(
            and(
              eq(assetUploads.id, uploadId),
              eq(assetUploads.userId, userId),
              workspaceFilter(assetUploads, accountId),
              eq(assetUploads.status, "created"),
            ),
          );
        return asset;
      });
    },
  };
}
