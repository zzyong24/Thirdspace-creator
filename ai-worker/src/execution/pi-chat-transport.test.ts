import { once } from "node:events";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it, vi } from "vitest";
import { modelFor, type ApiModelSpec } from "../runtime/provider-factory";
import { createDurableStreamModel } from "./durable-stream-model";
import { generationFailure } from "./generation-error";
import { isPiConnectionFailure } from "../runtime/pi-stream-transport";

const formats = ["openai_chat", "openai_responses", "anthropic"] as const;
const prompt = [{ role: "user" as const, content: [{ type: "text" as const, text: "回环测试" }] }];

async function probe(
  apiFormat: ApiModelSpec["apiFormat"],
  managed: boolean,
  respond: (response: ServerResponse, cancel: () => void) => void,
  loseReceipt = false,
) {
  let requests = 0;
  const controller = new AbortController();
  const server = createServer(async (req, res) => {
    for await (const _ of req) { /* 确保请求完整抵达，避免只测到本地构造失败。 */ }
    requests++;
    respond(res, () => controller.abort());
  });
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const settle = vi.fn(async () => {
    if (loseReceipt) throw new Error("测试结算回执丢失");
  });
  const fallbackModel = vi.fn(async () => null);
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
    const model = createDurableStreamModel({
      model: modelFor({
        apiFormat, model: "transport-test", baseUrl, token: "synthetic-test-secret",
        ...(managed ? { displayModelKey: "channel-managed" as const } : {}),
      }),
      operationKey: "chat",
      ports: {
        reserve: async () => ({ callId: "call", status: "reserved" }),
        start: async () => {},
        settle,
      },
      fallbackModel,
      signal: controller.signal,
    });
    let failure: unknown;
    try {
      const { stream } = await model.doStream({ prompt, maxOutputTokens: 32, abortSignal: AbortSignal.timeout(10_000) });
      const reader = stream.getReader();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value.type === "error") failure = value.error;
      }
    } catch (error) {
      failure = error;
    }
    expect(requests).toBe(1);
    expect(settle).toHaveBeenCalledTimes(1);
    expect(fallbackModel).not.toHaveBeenCalled();
    expect(JSON.stringify([failure, settle.mock.calls, warn.mock.calls])).not.toContain("synthetic-test-secret");
    return { failure, settle };
  } finally {
    warn.mockRestore();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

for (const managed of [false, true]) {
  const scope = managed ? "受管" : "自配";
  it.each(formats)(scope + " %s 在响应头前掉线，只废弃本次聊天候选，不冒充拒绝", async format => {
    const { failure, settle } = await probe(format, managed, res => res.destroy());
    expect(failure).toMatchObject({ outcome: "retry_wait", errorCode: "CHAT_MODEL_CONNECTION_INTERRUPTED" });
    expect(settle).toHaveBeenCalledWith("call", { status: "superseded" });
  });

  it.each(["{", "{}", '{"error":{"message":"Connection error.","code":"ECONNRESET"}}'])(
    scope + " 200 损坏或不完整 JSON 未获重新请求的许可 %s", async body => {
      const { failure, settle } = await probe("openai_chat", managed, res => {
        res.writeHead(200, { "content-type": "application/json" }).end(body);
      });
      expect(failure).toMatchObject({ outcome: "unknown_result", errorCode: "MODEL_RESULT_UNKNOWN" });
      expect(settle).toHaveBeenCalledWith("call", { status: "unknown" });
    },
  );

  it(scope + " 200 收到响应后截断，即使底层也是 socket 错误也不能当作响应前掉线", async () => {
    const { failure, settle } = await probe("openai_chat", managed, res => {
      res.writeHead(200, { "content-type": "application/json", "content-length": "999", "connection": "close" });
      res.end('{"object":"chat.completion"');
    });
    expect(failure).toMatchObject({ outcome: "unknown_result", errorCode: "MODEL_RESULT_UNKNOWN" });
    expect(settle).toHaveBeenCalledWith("call", { status: "unknown" });
  });
}

it("主动停止优先于同一请求的掉线", async () => {
  const { failure, settle } = await probe("openai_chat", false, (res, cancel) => {
    cancel();
    res.destroy();
  });
  expect(failure).toMatchObject({ outcome: "unknown_result", errorCode: "MODEL_CANCELLED" });
  expect(settle).toHaveBeenCalledWith("call", { status: "unknown" });
});

it("掉线后未收到结算确认不能直接重发", async () => {
  const { failure } = await probe("openai_chat", true, res => res.destroy(), true);
  expect(failure).toMatchObject({ outcome: "unknown_result", errorCode: "MODEL_SETTLEMENT_RECEIPT_UNKNOWN" });
});

it("普通错误文本和伪造的错误码不能提升非聊天任务的调用权限", () => {
  const error = Object.assign(new Error("Connection error."), { code: "CHAT_MODEL_CONNECTION_INTERRUPTED" });
  expect(generationFailure(error, false).outcome).toBe("unknown_result");
  expect(isPiConnectionFailure(error)).toBe(false);
});

it("主路 429，备路响应前掉线，整轮仍遵守主路的冷却", async () => {
  const paths: string[] = [];
  const server = createServer(async (req, res) => {
    for await (const _ of req) { /* 读取同一轮的两次请求 */ }
    paths.push(req.url!);
    if (paths.length > 1) return res.destroy();
    res.writeHead(429, { "retry-after": "125", "content-type": "application/json" });
    res.end('{"error":{"message":"limited"}}');
  });
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const endpoint = (key: string) => modelFor({
      apiFormat: "openai_chat", model: "fixture", token: "fixture",
      baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/${key}`,
    });
    const settle = vi.fn(async (_id: string, _receipt: unknown) => {});
    const model = createDurableStreamModel({
      model: endpoint("main"), operationKey: "chat", fallbackModel: async () => endpoint("backup"),
      ports: {
        reserve: async ({ operationKey }) => ({ callId: operationKey, status: "reserved" }),
        start: async () => {},
        settle,
      },
    });
    let failure: unknown;
    try { await model.doStream({ prompt, abortSignal: AbortSignal.timeout(10_000) }); }
    catch (error) { failure = error; }
    expect(failure).toMatchObject({ outcome: "retry_wait", errorCode: "CHAT_MODEL_CONNECTION_INTERRUPTED" });
    expect(paths).toEqual(["/main/chat/completions", "/backup/chat/completions"]);
    expect(settle.mock.calls.map(([, r]) => r)).toMatchObject([
      { status: "rejected", rejectionCode: "CHAT_MODEL_RETRYABLE_REJECTION", retryAfterMs: 125_000 },
      { status: "superseded", retryAfterMs: (failure as { retryAfterMs: number }).retryAfterMs },
    ]);
    expect((failure as { retryAfterMs: number }).retryAfterMs).toBeGreaterThan(115_000);
  } finally {
    warn.mockRestore();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

it("同一受管模型并行的成功、坏 JSON、开流掉线和非聊天请求各保留自身结果", async () => {
  let count = 0;
  const server = createServer(async (req, res) => {
    for await (const _ of req) { /* 不保留请求内容 */ }
    count++;
    if (req.headers["x-test"] === "bad") return res.writeHead(200, { "content-type": "application/json" }).end("{}");
    if (req.headers["x-test"] !== "ok") return res.destroy();
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
      id: "answer", object: "chat.completion", created: 1, model: "fixture",
      choices: [{ index: 0, message: { role: "assistant", content: "完成" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    }));
  });
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const provider = modelFor({
      apiFormat: "openai_chat", baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
      token: "fixture", model: "fixture", displayModelKey: "channel-managed",
    });
    if (typeof provider === "string" || provider.specificationVersion !== "v4") throw new Error("需要真实 Pi 适配器");
    const params = (key: string) => ({ prompt, headers: { "x-test": key }, abortSignal: AbortSignal.timeout(10_000) });
    const [reset, bad, ok, other] = await Promise.allSettled([
      provider.doStream(params("reset")), provider.doStream(params("bad")),
      provider.doStream(params("ok")), provider.doGenerate(params("other")),
    ]);
    if (reset.status !== "rejected" || bad.status !== "rejected" || other.status !== "rejected" || ok.status !== "fulfilled")
      throw Error("并行请求未按约定返回");
    expect(isPiConnectionFailure(reset.reason)).toBe(true);
    expect(isPiConnectionFailure(bad.reason)).toBe(false);
    expect(isPiConnectionFailure(other.reason)).toBe(false);
    expect(generationFailure(other.reason, false).outcome).toBe("unknown_result");
    const reader = ok.value.stream.getReader();
    let output = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value.type === "text-delta") output += value.delta;
    }
    expect(output).toBe("完成");
    expect(count).toBe(4);
  } finally {
    warn.mockRestore();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
