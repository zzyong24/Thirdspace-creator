import { expect, it, vi } from "vitest";
import type { Db } from "../../db";
import type { PersistentTaskService } from "./persistent-task.service";
import { withUpdateTaskGate } from "./update-task-gate";

it("单独打包的路由在同一进程复用数据库时仍受保护，其他库不受影响", async () => {
  const db = {} as Db;
  const claimNext = vi.fn(async () => null);
  const service = { claimNext } as unknown as PersistentTaskService;
  withUpdateTaskGate(db, service, () => undefined);
  vi.resetModules();
  const other = await import("./update-task-gate");
  await other.withUpdateTaskGate(db, service).claimNext({ workerId: "paused" });
  expect(claimNext).not.toHaveBeenCalled();
  await other.withUpdateTaskGate({} as Db, service).claimNext({ workerId: "other" });
  expect(claimNext).toHaveBeenCalledOnce();
});
