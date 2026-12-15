import type { Db } from "../../db";
import { ConflictError } from "./execution.errors";
import type { PersistentTaskService } from "./persistent-task.service";

export type TryBeginTask = () => (() => void) | undefined;

// 各执行器会基于同一 Db 自建服务。按实际连接查找更新入口，包含装配前已创建的服务，隔离其他库。
const owner = globalThis as typeof globalThis & { __creatorosUpdateTaskGates?: WeakMap<Db, TryBeginTask> };
const gates = (owner.__creatorosUpdateTaskGates ??= new WeakMap<Db, TryBeginTask>());

export function withUpdateTaskGate(
  db: Db,
  service: PersistentTaskService,
  tryBegin?: TryBeginTask,
): PersistentTaskService {
  if (tryBegin) gates.set(db, tryBegin);
  async function enter<T>(run: () => Promise<T>, declined: () => T): Promise<T> {
    const begin = gates.get(db);
    if (!begin) return run();
    const finish = begin();
    if (!finish) return declined();
    try {
      return await run();
    } finally {
      finish();
    }
  }
  const busy = (): never => {
    throw new ConflictError("正在准备更新，请稍后重试");
  };
  // 暂停新领取，不妨碍原租约的心跳、检查点和结算。
  return {
    ...service,
    claimNext: (input) =>
      enter(
        () => service.claimNext(input),
        () => null,
      ),
    claimTask: (input) =>
      enter(
        () => service.claimTask(input),
        () => null,
      ),
    enqueue: (...args) => enter(() => service.enqueue(...args), busy),
    command: (...args) => enter(() => service.command(...args), busy),
  };
}
