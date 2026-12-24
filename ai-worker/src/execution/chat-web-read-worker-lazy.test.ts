import {expect, it, vi} from "vitest";

const loadBrowser = vi.hoisted(() => vi.fn());
vi.mock("@playwright/test", () => {
  loadBrowser();
  return {chromium: {}};
});

it("初始化普通聊天的读取端口时暂不载入浏览器，研究工具仍按需加载", async () => {
  const {runChatWebReadInWorker} = await import("./chat-web-read-worker");
  expect(runChatWebReadInWorker).toBeTypeOf("function");
  expect(loadBrowser).not.toHaveBeenCalled();
  const {createResearchWorkerTools} = await import("./research-worker-tools");
  expect(createResearchWorkerTools).toBeTypeOf("function");
  expect(loadBrowser).toHaveBeenCalledTimes(1);
});
