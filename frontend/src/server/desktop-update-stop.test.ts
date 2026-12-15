import { expect, it, vi } from "vitest";
import { createDesktopUpdateStop } from "./desktop-update-stop";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((finish) => {
    resolve = finish;
  });
  return { promise, resolve };
}

it("写入中不关库，复核空闲期间同步拒绝新工作，忙后恢复", async () => {
  const stop = createDesktopUpdateStop();
  const idle = deferred<boolean>();
  const inspect = vi.fn(() => idle.promise),
    dispose = vi.fn(async () => {});
  const release = stop.tryBegin()!,
    other = stop.tryBegin()!;
  release();
  release();
  expect(await stop.close(inspect, dispose)).toBe(false);
  expect(inspect).not.toHaveBeenCalled();
  other();
  const first = stop.close(inspect, dispose);
  expect(stop.tryBegin()).toBeUndefined();
  idle.resolve(false);
  expect(await first).toBe(false);
  expect(dispose).not.toHaveBeenCalled();
  expect(stop.paused()).toBe(false);
  const next = stop.tryBegin();
  expect(next).toBeTypeOf("function");
  next?.();
});

it("关库前检查异常可恢复，关库开始后失败则保持封闭，不重新开库", async () => {
  const stop = createDesktopUpdateStop();
  const dispose = vi.fn(async () => {
    throw Error("落盘失败");
  });
  await expect(
    stop.close(async () => {
      throw Error("读取失败");
    }, dispose),
  ).rejects.toThrow("读取失败");
  expect(stop.paused()).toBe(false);
  expect(dispose).not.toHaveBeenCalled();
  for (let i = 0; i < 2; i++) {
    await expect(stop.close(async () => true, dispose)).rejects.toThrow("落盘失败");
    expect(stop.tryBegin()).toBeUndefined();
  }
  expect(dispose).toHaveBeenCalledOnce();
});

it("并发停机共用一次实际关闭，关闭完成后再回执，重复请求幂等", async () => {
  const stop = createDesktopUpdateStop(),
    flush = deferred<void>();
  const inspect = vi.fn(async () => true),
    dispose = vi.fn(() => flush.promise);
  const complete = vi.fn();
  const first = stop.close(inspect, dispose).then(complete);
  const second = stop.close(inspect, dispose);
  await vi.waitFor(() => expect(dispose).toHaveBeenCalledOnce());
  expect(stop.paused()).toBe(true);
  expect(complete).not.toHaveBeenCalled();
  flush.resolve();
  await first;
  expect(complete).toHaveBeenCalledWith(true);
  expect(await second).toBe(true);
  expect(await stop.close(inspect, dispose)).toBe(true);
  expect(inspect).toHaveBeenCalledOnce();
  expect(dispose).toHaveBeenCalledOnce();
  expect(stop.tryBegin()).toBeUndefined();
});

it("后台空队列轮询不会误报正在创作，但领取返回前禁止关库", async () => {
  const stop = createDesktopUpdateStop();
  const finish = stop.tryPoll()!;
  const dispose = vi.fn(async () => {});
  expect(stop.writing()).toBe(false);
  expect(stop.busy()).toBe(true);
  expect(await stop.close(async () => true, dispose)).toBe(false);
  expect(dispose).not.toHaveBeenCalled();
  finish();
  const result = stop.close(async () => true, dispose);
  expect(stop.tryPoll()).toBeUndefined();
  expect(await result).toBe(true);
});
