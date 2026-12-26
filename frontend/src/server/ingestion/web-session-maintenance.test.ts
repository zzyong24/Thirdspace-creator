import { expect, it, vi } from "vitest";
import { createWebSessionMaintenance } from "./web-session-maintenance";

function gate() {
  let open!: () => void;
  const wait = new Promise<void>(resolve => { open = resolve; });
  return { wait, open };
}

it("迟到的短链迁移不得复活已经移除的会话，其他域仍可以维护", async () => {
  const use = createWebSessionMaintenance(), ready = gate(), pending = gate();
  const stored = new Set(["alias"]);
  const copy = use("douyin.com", async () => {
    const exists = stored.has("alias");
    ready.open();
    await pending.wait;
    if (exists) stored.add("canonical");
  });
  await ready.wait;
  const remove = use("douyin.com", async () => { stored.clear(); return "removed"; });
  expect(await use("example.com", async () => 7)).toBe(7);
  pending.open();
  expect(await remove).toBe("removed");
  await copy;
  expect(stored.size).toBe(0);
});

it("维护失败只回给发起方，后续移除与再次迁移按顺序各执行一次", async () => {
  const use = createWebSessionMaintenance(), pending = gate();
  const trace: string[] = [];
  const first = use("example.com", async () => {
    await pending.wait;
    trace.push("migration");
    throw new Error("read failure");
  });
  const remove = vi.fn(async () => { trace.push("remove"); });
  const second = use("example.com", remove);
  const last = use("example.com", async () => { trace.push("new"); });
  await Promise.resolve();
  expect(remove).not.toHaveBeenCalled();
  pending.open();
  await expect(first).rejects.toThrow("read failure");
  await Promise.all([second,last]);
  expect(trace).toEqual(["migration", "remove", "new"]);
  expect(remove).toHaveBeenCalledOnce();
});
