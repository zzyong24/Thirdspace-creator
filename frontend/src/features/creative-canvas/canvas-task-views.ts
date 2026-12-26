import {
  canvasMaterialSelectionResource,
  type canvasGenerationLinkResource,
  type CanvasMaterialSelection,
} from "@creatoros/contract";
import type { CreationClient } from "@/lib/creation-workspace-scope";
import type { GroupTaskView } from "./canvas-visual-groups";

export type LinkRow = (typeof canvasGenerationLinkResource)["_output"];
export type TaskView = GroupTaskView & {
  runtimeStatus?: string | null;
  errorCode?: string | null;
  selection: CanvasMaterialSelection | null;
};
type TaskClient = Pick<CreationClient, "getTask" | "getCanvasGenerationMaterial">;

const pending = new Set([
  "reserved",
  "queued",
  "running",
  "retry_wait",
  "pause_requested",
  "cancel_requested",
]);
export function isActiveView(view?: TaskView) {
  return Boolean(view && pending.has(view.runtimeStatus ?? view.status));
}

// SEMANTIC_BOUNDARY_ALLOW: 精确文件只能来自原画布、生成尝试、输入版本与任务，不按素材名匹配。
function verifySelection(row: LinkRow, selection: CanvasMaterialSelection) {
  const origin = selection.status === "available" ? selection.origin : selection;
  if (
    origin.canvasId !== row.canvasId ||
    origin.generationLinkId !== row.id ||
    origin.nodeId !== row.nodeId ||
    origin.taskId !== row.taskId ||
    origin.attemptId !== row.attemptId ||
    origin.inputRevision !== row.inputRevision ||
    (row.inputDigest && origin.inputDigest !== row.inputDigest) ||
    (selection.status === "available" &&
      (selection.assetType !== row.mediaKind ||
        (row.resultAssetId && selection.file.assetId !== row.resultAssetId)))
  ) {
    throw new Error("原生成记录身份不符");
  }
}

/** 只在本轮复用原任务。无摘要的旧响应继续查任务，明确核对时重新读取文件。 */
export function createTaskViewReader(
  client: TaskClient,
  canvasId: string,
  assertCurrent: () => void,
  errorText: (cause: unknown) => string,
) {
  const reads = new Map<string, ReturnType<TaskClient["getTask"]>>();
  function taskFor(taskId: string) {
    let read = reads.get(taskId);
    if (!read) {
      read = client.getTask({ params: { taskId }, query: undefined, body: undefined });
      reads.set(taskId, read);
    }
    return read;
  }

  return async (row: LinkRow, mode: "summary" | "preview" | "inspect"): Promise<TaskView> => {
    const taskId = row.taskId;
    if (!taskId || row.canvasId !== canvasId) throw new Error("原生成记录身份不符");
    assertCurrent();
    const task = mode !== "inspect" && row.taskSummary ? row.taskSummary : await taskFor(taskId);
    assertCurrent();
    if (task.id && task.id !== taskId) throw new Error("原生成任务身份不符");
    const input = task.inputData as Record<string, unknown>;
    const view: TaskView = {
      status: task.status,
      runtimeStatus: task.runtimeStatus,
      errorCode: task.errorCode,
      error: task.errorMessage ?? null,
      prompt: typeof input.prompt === "string" ? input.prompt : null,
      mode: typeof input.mode === "string" ? input.mode : null,
      aspectRatio: typeof input.aspectRatio === "string" ? input.aspectRatio : null,
      referenceAssetId: typeof input.referenceAssetId === "string" ? input.referenceAssetId : null,
      referenceFileId: typeof input.referenceFileId === "string" ? input.referenceFileId : null,
      selection: null,
      assetId: null,
      resultId: null,
    };
    // 新清单已查验结果归属，无结果就不再查询文件。旧服务仍按原路径查候选与运行中任务。
    if (
      mode === "summary" ||
      (mode === "preview" &&
        !row.resultAssetId &&
        (row.taskSummary || ["failed", "cancelled"].includes(task.status)))
    )
      return view;
    try {
      const selection = canvasMaterialSelectionResource.parse(
        await client.getCanvasGenerationMaterial({
          params: { canvasId, generationLinkId: row.id },
          query: undefined,
          body: undefined,
        }),
      );
      assertCurrent();
      verifySelection(row, selection);
      view.selection = selection;
      if (selection.status === "available") {
        view.assetId = selection.file.assetId;
        view.resultId = selection.origin.resultId;
      }
    } catch (cause) {
      // 文件证明不可用时保留任务状态供恢复，不能继续使用旧的精确文件。
      if (mode === "inspect") throw cause;
      view.error ??= errorText(cause);
    }
    return view;
  };
}
