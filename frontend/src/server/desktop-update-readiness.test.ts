import {describe, expect, it} from "vitest";
import {canRestartForUpdate, trackWorkbenchRender} from "./desktop-update-readiness";

describe("重启前覆盖所有账号和渲染任务", () => {
  const free = {persistent:async()=>false, ai:async()=>[], scheduled:async()=>[]};
  it("任一来源有任务则不重启", async () => {
    expect(await canRestartForUpdate(free)).toBe(true);
    expect(await canRestartForUpdate({...free, persistent:async()=>true})).toBe(false);
    expect(await canRestartForUpdate({...free, ai:async()=>[{}]})).toBe(false);
    expect(await canRestartForUpdate({...free, scheduled:async()=>[{}]})).toBe(false);
  });
  it("核对期间开始的导出也受保护，重复释放同一个任务不会影响别的任务", async () => {
    let done = () => {};
    expect(await canRestartForUpdate({...free,ai:async()=>{done=trackWorkbenchRender();return [];}})).toBe(false);
    const done2 = trackWorkbenchRender();
    done(); done();
    expect(await canRestartForUpdate(free)).toBe(false);
    done2();
    expect(await canRestartForUpdate(free)).toBe(true);
  });
  it("读取异常不能被看作空闲", async () => {
    await expect(canRestartForUpdate({...free, scheduled:async()=>{throw Error("offline");}})).rejects.toThrow();
  });
});

it("更新检查和导出互斥，检查为忙则继续接受新导出", async () => {
  const { desktopUpdateStop } = await import("./desktop-update-stop");
  const dispose = async () => {
    throw Error("不应关库");
  };
  const finish = trackWorkbenchRender();
  expect(await desktopUpdateStop.close(async () => true, dispose)).toBe(false);
  finish();
  const pending = desktopUpdateStop.close(async () => false, dispose);
  expect(() => trackWorkbenchRender()).toThrow("更新");
  expect(await pending).toBe(false);
  trackWorkbenchRender()();
});
