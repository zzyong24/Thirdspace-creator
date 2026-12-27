import { findPreparationParent } from "./execution-preparation-parent";
import { assertExecutionTaskWorkspaceAdmission } from "../scheduling";
import { findScheduledParent } from "./execution-scheduled-child.service";
import {
  and,
  eq,
  asc,
  inArray,
  sql,
  executionTasks,
  type Db,
} from "@creatoros/backend";
import type { RequestContext } from "@creatoros/contract";
import {
  executionRefSchema,
  type ExecutionRef,
} from "@creatoros/contract/execution-worker";
import { ConflictError } from "./execution.errors";

type Transaction = Parameters<Parameters<Db["transaction"]>[0]>[0];
type TaskRow = typeof executionTasks.$inferSelect;
type Mode = "admission" | "settlement";
type Scope<Row> = { tx: Transaction; task: Row; context: RequestContext };

const t = executionTasks;
// 普通聊天不属于 scheduled.flywheel。保留调度查找与反向绑定所需字段。
// 准备任务（包括证明损坏或显式 null）和其他类型仍用原始 payload 核实来源。
// 该投影只用于校验，不能传给业务动作或回写。
const admissionFields = {
  id: t.id,
  userId: t.userId,
  accountId: t.accountId,
  groupId: t.groupId,
  groupVersion: t.groupVersion,
  membershipVersion: t.membershipVersion,
  kind: t.kind,
  ownerType: t.ownerType,
  ownerId: t.ownerId,
  status: t.status,
  attempt: t.attempt,
  fenceToken: t.fenceToken,
  deadlineAt: t.deadlineAt,
  leaseOwner: t.leaseOwner,
  leaseExpiresAt: t.leaseExpiresAt,
  payload: sql<unknown>`case when ${t.kind} = 'ai_task'
    and not (${t.payload} ? 'preparationParentProof')
    and ${t.payload} #>> '{modelInput,kind}' = 'chat.run'
    then jsonb_build_object('aiTaskId', ${t.payload} -> 'aiTaskId',
      'parentExecutionTaskId', ${t.payload} -> 'parentExecutionTaskId',
      'modelInput', jsonb_build_object('kind', 'chat.run'))
    else ${t.payload} end`.mapWith(t.payload),
};
type CheckRow = Pick<TaskRow, keyof typeof admissionFields>;
type BudgetRow = Pick<TaskRow, "id" | "executionBudget" | "createdAt" | "deadlineAt">;
const checkFields = (mode: Mode) => mode === "admission"
  ? admissionFields
  : { ...admissionFields, payload: sql<unknown>`null` };
const lockCheck = (tx: Transaction, ids: string[], mode: Mode) =>
  tx
    .select(checkFields(mode))
    .from(t)
    .where(inArray(t.id, ids))
    .orderBy(asc(t.id))
    .for("update");
const lockBudget = (tx: Transaction, ids: string[], mode: Mode) =>
  tx
    .select({ ...checkFields(mode), executionBudget: t.executionBudget, createdAt: t.createdAt })
    .from(t)
    .where(inArray(t.id, ids))
    .orderBy(asc(t.id))
    .for("update");
const lockTask = (tx: Transaction, ids: string[]) =>
  tx
    .select()
    .from(t)
    .where(inArray(t.id, ids))
    .orderBy(asc(t.id))
    .for("update");

/** 只供后端命名服务端口使用，禁止将此事务回调作为通用 Worker 调用暴露。 */
export function createExecutionLeaseService(
  db: Db,
  deps: { now?: () => string } = {},
) {
  const now = deps.now ?? (() => new Date().toISOString());
  async function checked<Row extends CheckRow, T>(
    execution: ExecutionRef,
    mode: Mode,
    lock: (tx: Transaction, ids: string[], mode: Mode) => Promise<Row[]>,
    action: (scope: Scope<Row>) => Promise<T>,
  ): Promise<T> {
    const ref = executionRefSchema.parse(execution);
    return db.transaction(async (tx) => {
      let parentSnapshot: TaskRow | undefined;
      if (mode === "admission") {
        const [snapshot] = await tx
          .select(admissionFields)
          .from(t)
          .where(eq(t.id, ref.executionTaskId));
        if (!snapshot) throw new ConflictError("执行凭证已失效");
        await assertExecutionTaskWorkspaceAdmission(tx, snapshot);
        parentSnapshot =
          (await findScheduledParent(tx, snapshot)) ??
          (await findPreparationParent(tx, snapshot));
      }
      const ids = parentSnapshot
        ? [ref.executionTaskId, parentSnapshot.id]
        : [ref.executionTaskId];
      const locked = await lock(tx, ids, mode);
      const task = locked.find((row) => row.id === ref.executionTaskId);
      if (mode === "admission" && task) {
        const parent =
          (await findScheduledParent(tx, task)) ??
          (await findPreparationParent(tx, task));
        if (parent?.id !== parentSnapshot?.id)
          throw new ConflictError("调度父任务关系改变，请重新领取");
        if (
          parent &&
          (parent.kind === "project_preparation"
            ? !["queued", "running", "retry_wait"].includes(parent.status)
            : [
                "pause_requested",
                "paused",
                "cancel_requested",
                "cancelled",
              ].includes(parent.status))
        )
          throw new ConflictError("调度父任务已停止，不能启动子任务动作");
      }
      if (
        !task ||
        task.attempt !== ref.attempt ||
        task.fenceToken !== ref.fenceToken
      ) {
        throw new ConflictError("执行凭证已失效");
      }
      if (
        mode === "admission" &&
        (task.status !== "running" ||
          !task.leaseOwner ||
          !task.leaseExpiresAt ||
          (task.deadlineAt !== null &&
            !(Date.parse(task.deadlineAt) > Date.parse(now()))) ||
          !(Date.parse(task.leaseExpiresAt) > Date.parse(now())))
      )
        throw new ConflictError("当前执行已停止或租约到期，不能启动新动作");
      if (mode === "admission")
        await assertExecutionTaskWorkspaceAdmission(tx, task);
      // settlement 的调用方必须只结算账本中已存在的同键调用；不能启动动作或改终态。
      // 未换租约时，取消/暂停后的迟到用量仍可记账；换过租约则由新执行对账。
      const context: RequestContext = {
        userId: task.userId,
        accountId: task.accountId,
        groupId: task.groupId,
        groupVersion: task.groupVersion ?? undefined,
        membershipVersion: task.membershipVersion ?? undefined,
        requestId: `execution:${task.id}:${task.attempt}`,
        source: "ai",
      };
      // 校验和写入共享行锁与事务，禁止把 action 中的写操作放到事务返回之后。
      return action({ tx, task, context });
    });
  }
  return {
    validate(execution: ExecutionRef, mode: Mode) {
      return checked(execution, mode, lockCheck, async () => {});
    },
    /** 轮询只观察同一执行的控制状态和期限，不授予新动作的执行权。 */
    async readStatus(execution: ExecutionRef) {
      const ref = executionRefSchema.parse(execution);
      const [state] = await db.select({ status: t.status, deadlineAt: t.deadlineAt })
        .from(t).where(and(
          eq(t.id, ref.executionTaskId),
          eq(t.attempt, ref.attempt),
          eq(t.fenceToken, ref.fenceToken),
        ));
      if (!state) throw new ConflictError("执行凭证已失效");
      return state;
    },
    /** 事件流只消费受锁任务的 ID 和状态。工具进度仍须准入，模型批次只结算既有调用。 */
    withStreamLease<T>(
      execution: ExecutionRef,
      mode: Mode,
      action: (scope: { tx: Transaction; task: Pick<TaskRow, "id" | "status"> }) => Promise<T>,
    ) {
      return checked(execution, mode, lockCheck, ({ tx, task }) =>
        action({ tx, task: { id: task.id, status: task.status } }),
      );
    },
    /** 预算端口沿用完整租约校验，回调只能读取预算所需字段，不能误用校验投影。 */
    withBudgetLease<T>(
      execution: ExecutionRef,
      mode: Mode,
      action: (scope: { tx: Transaction; task: BudgetRow }) => Promise<T>,
    ) {
      return checked(execution, mode, lockBudget, ({ tx, task }) => {
        const { id, executionBudget, createdAt, deadlineAt } = task;
        return action({ tx, task: { id, executionBudget, createdAt, deadlineAt } });
      });
    },
    withLease<T>(
      execution: ExecutionRef,
      mode: Mode,
      action: (scope: Scope<TaskRow>) => Promise<T>,
    ) {
      return checked(execution, mode, lockTask, action);
    },
  };
}
