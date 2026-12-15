import { expect, it, vi } from "vitest";
import { createRecoveryWakeCoordinator } from "./recovery-wake";

it("恢复队列在更新检查前登记，拒绝新工作，取消后可继续，失败也释放", async () => {
  let paused = false,
    active = 0;
  const lane = vi.fn(async () => {});
  const jobs = createRecoveryWakeCoordinator({
    lanes: { work: lane },
    tryBegin: () => {
      if (paused) return;
      active++;
      return () => {
        active--;
      };
    },
  });
  const first = jobs.run("work");
  expect(active).toBe(1);
  void jobs.run("work");
  await first;
  expect(active).toBe(0);
  paused = true;
  await jobs.run("work");
  expect(lane).toHaveBeenCalledOnce();
  paused = false;
  lane.mockRejectedValueOnce(Error("离线"));
  await jobs.run("work");
  expect(lane).toHaveBeenCalledTimes(2);
  expect(active).toBe(0);
  await jobs.stop();
});
