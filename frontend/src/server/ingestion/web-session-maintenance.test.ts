import { expect, it, vi } from "vitest";
import { createWebSessionMaintenance } from "./web-session-maintenance";
import { DEFAULT_LAUNCH_TIMEOUT_MS } from "./chromium-guard";

function gate() {
  let open!: () => void;
  const wait = new Promise<void>(resolve => { open = resolve; });
  return { wait, open };
}

it.each(["取消", "原截止时间", "排队超时"])("%s移除未开始的维护操作，不释放仍在写入的档案", async cause => {
  vi.useFakeTimers();
  const use = createWebSessionMaintenance(), active = gate(), controller = new AbortController();
  const first = use("a", () => active.wait);
  const stale = vi.fn(async () => {});
  const cleanup = vi.fn(async () => {});
  try {
    const delay = cause==="原截止时间" ? 59 : DEFAULT_LAUNCH_TIMEOUT_MS;
    let outcome: unknown;
    const late = use("a", stale, {signal:controller.signal,
      ...(cause==="原截止时间"?{deadlineAt:Date.now()+delay}:{})}).catch(error=>{outcome=error});
    const ttl = use("a", cleanup, {cleanup:true});
    if (cause==="取消") controller.abort();
    await vi.advanceTimersByTimeAsync(cause==="取消"?0:delay);
    if (cause==="取消") expect(outcome).toBe(controller.signal.reason);
    else expect(outcome).toMatchObject({message:expect.stringContaining("等待已超时")});
    await late;
    expect(cleanup).not.toHaveBeenCalled();
    expect(await use("b",async()=>5)).toBe(5);
    const after = use("a",async()=>{expect(cleanup).toHaveBeenCalledOnce();return 9});
    active.open();
    await Promise.all([first,ttl]);
    expect(await after).toBe(9);
    expect(stale).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    active.open();
    vi.useRealTimers();
  }
});

it("已经过期的请求即使没有前驱也不会开始迁移", async () => {
  const run = vi.fn(async()=>{});
  await expect(createWebSessionMaintenance()("a",run,{deadlineAt:Date.now()})).rejects.toThrow("等待已超时");
  expect(run).not.toHaveBeenCalled();
});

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
