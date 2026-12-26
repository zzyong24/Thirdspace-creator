"use client";
import {useCreationScope,useCreationWorkspace,type CreationClient} from "@/lib/creation-workspace-scope";
import * as React from "react";
import type { ENDPOINTS } from "@creatoros/contract";
import {uploadProductionAsset,type WireProduction} from "./production-resource-operations";
import type {ProductionStatus} from "./production-flow";

type DeliveryOwner = { projectId: string; outputId: string };
type DeliveryClient = Pick<CreationClient, "getOutput" | "patchOutput">;

export async function readPrimaryOutput(client: DeliveryClient, owner: DeliveryOwner) {
  const output = await client.getOutput({
    params: { outputId: owner.outputId }, query: undefined, body: undefined,
  });
  if (output.id !== owner.outputId || output.projectId !== owner.projectId) {
    throw new Error("所读取的主成片不属于当前作品，请刷新核对。");
  }
  return output;
}

/** 所有补写都只能填空，回执必须确认本次素材仍属原作品。 */
export async function fillMissingPrimary(client: DeliveryClient, owner: DeliveryOwner, assetId: string) {
  const body = { primaryAssetId: assetId, expectedPrimaryAssetId: null };
  const saved = await client.patchOutput({ params: { outputId: owner.outputId }, query: undefined, body });
  if (saved.id !== owner.outputId || saved.projectId !== owner.projectId || saved.primaryAssetId !== assetId) {
    throw new Error("主成片关联回执与当前作品不符，请刷新核对。");
  }
}

/** 同一导出记录重复完成会返回最早的成片。只有服务端标注主成片待核对时才读取产出。 */
export async function confirmCompletedExport(
  receipt: typeof ENDPOINTS.completeExport.response["_output"] & { primaryLinkNeedsCheck?: true },
  expected: DeliveryOwner & { exportId: string; productionId: string; resultAssetId: string },
  client: DeliveryClient,
  checkCurrent: () => void,
): Promise<{ preserved: string } | null> {
  checkCurrent();
  if (receipt.status !== "ready" || receipt.id !== expected.exportId ||
      receipt.productionId !== expected.productionId || receipt.resultAssetId !== expected.resultAssetId) {
    throw new Error("未收到与本次成片一致的导出回执，请刷新核对。");
  }
  if (receipt.primaryLinkNeedsCheck !== true) return null;
  try {
    const output = await readPrimaryOutput(client, expected);
    checkCurrent();
    if (output.primaryAssetId === expected.resultAssetId) return null;
    if (output.primaryAssetId !== null) return { preserved: output.primaryAssetId };
    await fillMissingPrimary(client, expected, expected.resultAssetId);
    checkCurrent();
    return null;
  } catch {
    checkCurrent();
    throw new Error("成片已保存在素材库，暂未确认主成片关联。请刷新核对，无需重复上传或生成。");
  }
}

interface DeliveryInput {
 projectId:string;outputId:string|null;status:string|null;finalVideoAssetId:string|null;renderOrientation:"portrait"|"landscape";
 readVideoDuration(file:File):Promise<number|null>;ensureOutputId():Promise<string>;advanceStatus(target:ProductionStatus):Promise<string|null>;
 renderDimensions?:{width:number;height:number};
 showMaterialEstimate?:boolean;
 setFinalVideoAssetId:React.Dispatch<React.SetStateAction<string|null>>;
}
/** 成品上传及素材包导出使用现有业务端口；发布覆盖门与逐步状态推进保持原语义。 */
export function useProductionDelivery({projectId,outputId,status,finalVideoAssetId,renderOrientation,readVideoDuration,ensureOutputId,advanceStatus,setFinalVideoAssetId,renderDimensions,showMaterialEstimate=false}:DeliveryInput){
 const workspace=useCreationWorkspace(useCreationScope()),client=workspace.client;
  const alive = React.useRef(false);

  const [method, setMethod] = React.useState<"creatoros" | "upload">(
    "creatoros",
  );
  const [finalBusy, setFinalBusy] = React.useState(false);
  const [finalError, setFinalError] = React.useState<string | null>(null);
  const [finalNotice, setFinalNotice] = React.useState<string | null>(null);
  // 已有成片时的替换确认门(§4.1:已 ready 覆盖需二次确认,不静默丢)。
  const [replaceOk, setReplaceOk] = React.useState(false);
  // §5.1③:成片已被 publication 登记 → 禁覆盖(null=未探测/无需探测)。
  const [pubLocked, setPubLocked] = React.useState<boolean | null>(null);

  // ── [T-366b] 素材包导出 ─────────────────────────────────────────────────────
  const scope = React.useMemo(() => ({ workspace, projectId }), [workspace, projectId]);
  const deliveryOwner = React.useRef({ scope, outputId });
  React.useLayoutEffect(() => {
    alive.current = true;
    deliveryOwner.current = { scope, outputId };
    return () => { alive.current = false; };
  }, [scope, outputId]);

  // 首次上传和导出可能同时等待本会话创建产出。允许空 ID 与本次回填交错，
  // 更换作品、产出或工作区后则停止旧操作，迟到回执不得写进新会话。
  const captureDelivery = React.useCallback(() => {
    const operation = workspace.capture();
    let targetId = outputId;
    function check() {
      operation.assertCurrent();
      const owner = deliveryOwner.current;
      const filling = outputId === null && (owner.outputId === null || targetId === null);
      if (!alive.current || owner.scope !== scope || (!filling && owner.outputId !== targetId)) {
        throw new DOMException("作品已变化", "AbortError");
      }
    }
    function current() {
      try { check(); return true; } catch { return false; }
    }
    async function resolveOutput() {
      check();
      targetId = await ensureOutputId();
      check();
      return targetId;
    }
    check();
    return { operation, check, current, resolveOutput };
  }, [workspace, scope, outputId, ensureOutputId]);

  // 初始回读成片不改变用料。只有在关联写入成功后才使本项目的旧估算失效。
  const [materialRevision, bumpRevision] = React.useReducer((revision: number) => revision + 1, 0);
  const refreshEstimate = React.useCallback(() => {
    if (showMaterialEstimate && alive.current && deliveryOwner.current.scope === scope) bumpRevision();
  }, [scope, showMaterialEstimate]);
  const estimateScope = React.useMemo(() => ({ scope, materialRevision }), [scope, materialRevision]);
  const [delivery, setDelivery] = React.useState<{
    scope: typeof scope;
    busy: boolean;
    error?: string;
    done?: typeof ENDPOINTS.exportProductionMaterials.response["_output"];
  } | null>(null);
  const [measured, setMeasured] = React.useState<{
    scope: typeof estimateScope;
    estimate: typeof ENDPOINTS.estimateProductionMaterials.response["_output"];
  } | null>(null);
  const currentDelivery = delivery?.scope === scope ? delivery : null;
  const exportDone = currentDelivery?.done ?? null;
  const exportError = currentDelivery?.error ?? null;
  const exportBusy = currentDelivery?.busy ?? false;
  const estimate = measured?.scope === estimateScope ? measured.estimate : null;

  const hasExistingFinal = Boolean(finalVideoAssetId || status === "ready");
  React.useEffect(() => {
    if (method !== "upload" || !outputId || !hasExistingFinal) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- 离开探测语境时复位(同 FinalVideoPreview 复位先例)
      setPubLocked(null);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const pubs = (await client.listPublications({
          params: { outputId },
          query: { page: 1, pageSize: 50 },
          body: undefined,
        })) as unknown as ReadonlyArray<{ id: string }>;
        if (!cancelled) setPubLocked(pubs.length > 0);
      } catch {
        if (!cancelled) setPubLocked(null); // 探测失败 → 上传时再兜一次
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [client, method, outputId, hasExistingFinal]);

  const onFinalFile = React.useCallback(
    async (file: File) => {
      const { operation, check, current, resolveOutput } = captureDelivery();
      const client = operation.client;
      setFinalError(null);
      setFinalNotice(null);
      // 基本校验(§5.1⑤):格式收窄 mp4/mov + 可读时长探针,坏文件诚实拒收不直登 ready。
      const isMp4Mov =
        /\.(mp4|mov)$/i.test(file.name) ||
        file.type === "video/mp4" ||
        file.type === "video/quicktime";
      if (!isMp4Mov) {
        setFinalError("成品只收 mp4 / mov 格式 —— 请从剪辑软件导出后再上传。");
        return;
      }
      setFinalBusy(true);
      let submitted = false;
      try {
        const durationSec=await readVideoDuration(file);check();
        if (durationSec == null || durationSec <= 0) {
          setFinalError(
            "读不出有效时长(文件可能损坏或不是视频)—— 已拒收,请检查文件后重试。",
          );
          return;
        }
        // §5.1③ 禁覆盖:已有成片且该产出已被 publication 登记 → 不覆盖已登记事实。
        if (hasExistingFinal && outputId) {
          let locked = pubLocked;
          if (locked === null) {
            try {
              const pubs = (await client.listPublications({
                params: { outputId },
                query: { page: 1, pageSize: 50 },
                body: undefined,
              })) as unknown as ReadonlyArray<{ id: string }>;
              locked = pubs.length > 0;
            } catch {
              locked = null; // 探测不到 → 保守放行(登记事实在服务端仍不可变)
            }
          }
          check();
          if (locked) {
            setPubLocked(true);
            setFinalError(
              "当前成片已登记过发布 —— 不能覆盖已登记的事实。请先在发布面解除登记,或新建产出再上传。",
            );
            return;
          }
        }
        // 复用两阶段上传链(role=final,与粗剪 clip / B-roll 隔离)。
        const assetId = await uploadProductionAsset(
          projectId,
          file,
          "video",
          "final",operation,
        );
        check();
        refreshEstimate();
        // 状态机跳转语义(SPEC §5 待决点 1,选「补记中间态」):后端 putProduction 只接受
        // 相邻 +1(跨步 → ConflictError),不为本路径开非相邻跳 —— 复用 statusStepsTo 依次
        // PUT recording→editing→rendering(advanceStatus 内部逐步),语义零改动。
        const finalOutputId = await resolveOutput();
        const productionId = await advanceStatus("rendering");
        check();
        if (!productionId) {
          throw new Error("production 状态机推进失败,请重试");
        }
        // 复用既有导出范式:export 建档(queued)→ completeExport(resultAssetId=成品)。
        // completeExport 的后端 fan-out 会把成品挂为 output primary asset —— 发布登记 /
        // 盲预测 / 发布物料链照常(§5.1⑤ 飞轮不脱钩)。
        const exp = (await client.createProductionExport({
          params: { productionId },
          query: undefined,
          body: {
            format: "mp4",
            resolution:
              renderDimensions ? `${renderDimensions.width}x${renderDimensions.height}` : renderOrientation === "portrait" ? "1080x1920" : "1920x1080",
            aspectRatio:
              renderDimensions ? `${renderDimensions.width}:${renderDimensions.height}` : renderOrientation === "portrait" ? "9:16" : "16:9",
          },
        })) as unknown as { id: string };
        check();
        submitted = true;
        const receipt = await client.completeExport({
          params: { exportId: exp.id },
          query: undefined,
          body: { resultAssetId: assetId },
        });
        const existing = await confirmCompletedExport(receipt, {
          projectId, outputId: finalOutputId, exportId: exp.id, productionId, resultAssetId: assetId,
        }, client, check);
        check();
        if (existing) {
          setFinalVideoAssetId(existing.preserved);
          setFinalError("已保留当前主成片。本次成片已存入素材库，无需重复上传。");
          return;
        }
        const readyId = await advanceStatus("ready").catch(() => null);
        check();
        setFinalVideoAssetId(assetId);
        if (readyId !== productionId) {
          setFinalError("已收到成品导出回执，尚未核实就绪状态，请刷新核对。");
          return;
        }
        setFinalNotice(
          `成品「${file.name}」已登记为本项目成片(export ready)。盲预测 / 发布物料 / 登记发布照常可用。`,
        );
      } catch (err) {
        if(!current())return;setFinalError(
          err instanceof Error ? err.message : "成品上传失败,请重试",
        );
      } finally {
        if (current()) {
          // 替换确认只对应这次提交。冲突或回执丢失后也不得把它沿用到下一次上传。
          if (submitted) setReplaceOk(false);
          setFinalBusy(false);
        }
      }
    },
    [
      projectId,
      readVideoDuration,
      advanceStatus,
      renderOrientation,
      renderDimensions,
      hasExistingFinal,
      outputId,
      pubLocked, captureDelivery, refreshEstimate, setFinalVideoAssetId,
    ],
  );

  // ── [T-366b] 素材包导出(辅助入口)────────────────────────────────────────────
  // 每次变更只读取一次。旧服务不支持或估算失败时，保留独立导出入口。
  React.useEffect(() => {
    if (!showMaterialEstimate) return;
    let cancelled = false;
    void (async () => {
      try {
        const result = await client.estimateProductionMaterials({
          params: { projectId }, query: undefined, body: undefined,
        });
        if (!cancelled && result.fileCount > 0) setMeasured({ scope: estimateScope, estimate: result });
      } catch {
        // 无法确认素材大小时不显示预估。
      }
    })();
    return () => { cancelled = true; };
  }, [client, projectId, estimateScope, showMaterialEstimate]);

  const onExportMaterials = React.useCallback(async () => {
    const { operation, check, current, resolveOutput } = captureDelivery();
    const client = operation.client;
    setDelivery({ scope, busy: true });
    try {
      const oid = await resolveOutput();
      const prod = (await client.getOutputProduction({
        params: { outputId: oid },
        query: undefined,
        body: undefined,
      })) as unknown as WireProduction;
      check();
      const res = await client.exportProductionMaterials({
        params: { productionId: prod.id }, query: undefined, body: undefined,
      });
      check();
      setDelivery({ scope, busy: false, done: res });
      // 经既有签名下载 URL 通道触发浏览器下载。
      const a = document.createElement("a");
      a.href = res.downloadUrl;
      a.download = res.fileName;
      document.body.appendChild(a);
      try {
        a.click();
      } finally {
        a.remove();
      }
    } catch (err) {
      if (!current()) return;
      setDelivery(previous => ({
        scope, busy: false, done: previous?.scope === scope ? previous.done : undefined,
        error: err instanceof Error ? err.message : "素材包导出失败，请重试。",
      }));
    }
  }, [captureDelivery, scope]);

  return {method,setMethod,finalBusy,finalError,finalNotice,setFinalNotice,replaceOk,setReplaceOk,pubLocked,exportBusy,exportError,exportDone,estimate,refreshEstimate,hasExistingFinal,onFinalFile,onExportMaterials};
}
