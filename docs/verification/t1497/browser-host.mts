/** 浏览器和 Worker 之间使用真实 submit / SSE。固定会话准备和上游，不走安装版与外部网络。 */
import { createServer } from "node:http";
import { once } from "node:events";
import { resolve } from "node:path";
import assert from "node:assert/strict";
import {
  createDb,
  aiMessages,
  executionCalls,
  eq,
} from "../../../backend/src/index.ts";
import { createAiRepository } from "../../../backend/src/modules/ai/ai.repository.ts";
import { createChatProductionRuntime } from "../../../backend/src/modules/ai-runtime/chat-production-runtime.ts";
import { chatExecutionResponse } from "../../../frontend/src/server/chat-execution-stream.ts";
import { isolate, respond, codexAssembly, codexSpec } from "./loopback.mts";
export const reply = "48 除以 6 等于 8，每组分到 8 条素材。";

export async function createBrowserHost(codex: boolean) {
  const { db, client } = await createDb();
  let seq = 0,
    requests = 0,
    turns = 0;
  const ctx = {
    userId: "fixture",
    accountId: "timing-only",
    requestId: "local",
    source: "user",
  };
  const repo = createAiRepository(db, {
    ...ctx,
    now: () => new Date().toISOString(),
    nextId: (p) => p + "-" + ++seq,
  });
  const server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      if (req.url !== (codex ? "/v1/responses" : "/v1/chat/completions")) {
        res.writeHead(404);
        res.end();
        return;
      }
      requests++;
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      if (codex) return respond(res, reply, () => {});
      const frame = (delta, finish_reason, usage?) =>
        "data: " +
        JSON.stringify({
          id: "fixture",
          object: "chat.completion.chunk",
          created: 1,
          model: "fixture",
          choices: [{ index: 0, delta, finish_reason }],
          usage,
        }) +
        "\n\n";
      res.write(frame({ content: reply }, null));
      setTimeout(
        () =>
          res.end(
            frame({}, "stop", {
              prompt_tokens: 2,
              completion_tokens: 3,
              total_tokens: 5,
            }) + "data: [DONE]\n\n",
          ),
        550,
      );
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  const cleanup = codex ? await isolate(port) : null;
  const host = createChatProductionRuntime(db, {
    entryPath: resolve(
      import.meta.dirname,
      "../../../ai-worker/dist/execution-worker.cjs",
    ),
    budget: { maxCalls: 48, maxTokens: 1000000, deadlineMs: 600000 },
    modelConcurrency: 2,
    workerId: "ui-" + (codex ? "codex" : "pi"),
    tools: {},
    assertProject: async () => {},
    resolveModelCredential: async () =>
      codex
        ? codexSpec
        : {
            apiFormat: "openai_chat",
            baseUrl: "http://127.0.0.1:" + port + "/v1",
            model: "fixture",
            token: "fixture",
          },
  });
  let busy = false;
  return {
    async chat(body, res) {
      const message = body.messages.at(-1);
      assert(
        !busy &&
          message.role === "user" &&
          message.parts[0]?.text ===
            "把 48 条素材平均分给 6 组，每组分到几条？" &&
          body.trigger === "submit-message",
      );
      busy = true;
      turns++;
      try {
        const conversation = await repo.createConversation({
          title: "local",
          projectId: null,
          scope: "global",
        });
        const source = await repo.createMessage(conversation.id, {
          role: "user",
          content: message.parts[0].text,
          attachments: [],
          modelMetadata: {},
        });
        const submitted = await host.submit(
          ctx,
          { conversationId: conversation.id, sourceMessageId: source.id },
          async () => ({
            ...(codex ? codexAssembly : {}),
            capability: "copilot.assist",
            system: "本机隔离诊断",
            messages: [{ role: "user", content: source.content }],
            maxSteps: 6,
            maxOutputTokens: 128,
            tools: [],
          }),
        );
        const response = chatExecutionResponse(
          host,
          ctx,
          { ...submitted, conversationId: conversation.id },
          AbortSignal.timeout(15000),
        );
        res.writeHead(200, {
          ...Object.fromEntries(response.headers),
          "x-source-message-id": source.id,
        });
        res.flushHeaders();
        for await (const bytes of response.body) res.write(bytes);
        const state = await host.get(ctx, submitted.executionTaskId);
        assert.equal(state.status, "succeeded");
        const messages = await db
          .select()
          .from(aiMessages)
          .where(eq(aiMessages.conversationId, conversation.id));
        const ledger = await db
          .select()
          .from(executionCalls)
          .where(eq(executionCalls.executionTaskId, submitted.executionTaskId));
        assert.equal(requests, turns);
        assert.equal(messages.length, 2);
        assert.equal(ledger.length, 1);
        assert.equal(
          messages.find((m) => m.role === "assistant").content,
          reply,
        );
        console.log(
          JSON.stringify({
            turns,
            requests,
            ledger: ledger.length,
            messages: messages.length,
            status: state.status,
            engine: codex ? "codex" : "pi",
          }),
        );
        res.end();
      } finally {
        busy = false;
      }
    },
    async close() {
      await host.stop();
      server.closeAllConnections();
      server.close();
      await client.close();
      await cleanup?.();
    },
  };
}
