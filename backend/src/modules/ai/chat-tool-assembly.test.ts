import { it, expect, beforeAll, afterAll, vi } from "vitest";
import { createDb, executionTasks, eq, type Db } from "@creatoros/backend";
import { createAiRepository } from "./ai.repository";
import { resolveSkillForSurface } from "../ai-runtime/chat-surface";
import { createChatTurnSubmissionService } from "./chat-turn-submission.service";
import { createPersistentTaskService } from "../execution/persistent-task.service";
import {
  createChatHostContextReader,
  withChatToolAssembly,
} from "./chat-host-context.service";

let db: Db,
  close: () => Promise<void>,
  n = 0;
const now = () => "2026-10-07T00:00:00.000Z",
  nextId = (p: string) => p + "-assembly-" + ++n;
beforeAll(async () => {
  const c = await createDb();
  db = c.db;
  close = () => c.client.close();
});
afterAll(async () => close?.());
async function fixture() {
  const ctx = {
    userId: nextId("user"),
    accountId: "account",
    source: "user" as const,
    requestId: "assembly",
  };
  const repo = createAiRepository(db, {
    userId: ctx.userId,
    accountId: ctx.accountId,
    now,
    nextId,
  });
  const conversation = await repo.createConversation({
    title: "验证装配",
    projectId: null,
    scope: "global",
  });
  const source = await repo.createMessage(conversation.id, {
    role: "user",
    content: "问题",
    attachments: [],
    modelMetadata: {},
  });
  const submitted = await createChatTurnSubmissionService(db, {
    now,
    nextId,
    assemble: async () => ({
      capability: "copilot.assist",
      system: "策略",
      messages: [{ role: "user", content: source.content }],
      maxSteps: 4,
      maxOutputTokens: 128,
      tools: [],
      hostContext: {
        schemaVersion: 1,
        chatContext: { surface: "topics", projectId: null },
        mediaRoute: null,
        positioningScratch: false,
        trustedScriptSources: [],
        skillSnapshot: {
          snapshotVersion: 1,
          userId: ctx.userId,
          accountId: ctx.accountId,
          groupId: null,
          resolvedAt: now(),
          platformPolicyVersion: "1",
          platformPolicy: "合成策略",
          skills: [
            {
              skillId: resolveSkillForSurface("topics"),
              baseVersion: "fixture",
              overlayRevision: null,
              overlayVersion: null,
              effective: {
                methodSystem: "验证工具",
                template: "",
                tools: [],
                requiredFacets: [],
                contextRequirements: [],
                outputSchema: null,
                completionPolicy: null,
                completionPolicyAdapter: null,
              },
            },
          ],
        },
      },
    }),
  }).submit(ctx, {
    conversationId: conversation.id,
    sourceMessageId: source.id,
    executionEngine: "codex",
  });
  const tasks = createPersistentTaskService(db, { now, nextId });
  const claim = (await tasks.claimTask({
    taskId: submitted.executionTaskId,
    workerId: "test-worker",
  }))!;
  const ref = {
    executionTaskId: submitted.executionTaskId,
    attempt: claim.lease.attempt,
    fenceToken: claim.lease.fenceToken,
  };
  const reader = createChatHostContextReader(db, { now }),
    spy = vi.spyOn(reader, "read");
  return {
    ref,
    reader,
    spy,
    controller: new AbortController(),
    pause: () =>
      tasks.command(ctx, {
        taskIds: [ref.executionTaskId],
        command: "pause",
        idempotencyKey: nextId("pause"),
      }),
  };
}
it("同租约顺序和并发读取只核实首尾，快照隔离，工具执行须重读当前权限", async () => {
  const f = await fixture();
  const execute = await withChatToolAssembly(
    f.reader,
    f.ref,
    f.controller.signal,
    async (reader) => {
      const [a, b] = await Promise.all([
        reader.read(f.ref),
        reader.read({ ...f.ref }),
      ]);
      a.hostContext.chatContext.surface = "changed";
      expect(b.hostContext.chatContext.surface).toBe("topics");
      expect((await reader.read(f.ref)).hostContext.chatContext.surface).toBe(
        "topics",
      );
      return () => reader.read(f.ref);
    },
  );
  expect(f.spy).toHaveBeenCalledTimes(2);
  await f.pause();
  await expect(execute()).rejects.toThrow("已停止");
  expect(f.spy).toHaveBeenCalledTimes(3);
});
it("不复用其他凭证、结算和无效请求，不跨并发装配共享", async () => {
  const f = await fixture(),
    other = await fixture();
  const values = await Promise.all(
    [f, other].map((scope) =>
      withChatToolAssembly(
        f.reader,
        scope.ref,
        scope.controller.signal,
        async (reader) => {
          await expect(
            reader.read({ ...scope.ref, fenceToken: "stale" }),
          ).rejects.toThrow("凭证");
          await expect(
            reader.read({ ...scope.ref, extra: 1 } as typeof f.ref),
          ).rejects.toThrow();
          const live = await reader.read(scope.ref, "settlement");
          expect(live.context.userId).toBe(
            (await reader.read(scope.ref)).context.userId,
          );
          return live.context.userId;
        },
      ),
    ),
  );
  expect(values[0]).not.toBe(values[1]);
  expect(
    f.spy.mock.calls.filter(([, mode]) => mode === "settlement"),
  ).toHaveLength(2);
});
it("装配中取消、暂停、快照被改变都不能返回可执行目录", async () => {
  for (const event of ["abort", "pause", "change"]) {
    const f = await fixture();
    await expect(
      withChatToolAssembly(
        f.reader,
        f.ref,
        f.controller.signal,
        async (reader) => {
          await reader.read(f.ref);
          if (event === "abort") f.controller.abort();
          else if (event === "pause") await f.pause();
          else
            await db
              .update(executionTasks)
              .set({ payload: {} })
              .where(eq(executionTasks.id, f.ref.executionTaskId));
          return "unsafe";
        },
      ),
    ).rejects.toThrow();
  }
});
it("异常退出也释放临时快照", async () => {
  const f = await fixture();
  let late!: () => Promise<unknown>;
  await expect(
    withChatToolAssembly(
      f.reader,
      f.ref,
      f.controller.signal,
      async (reader) => {
        await reader.read(f.ref);
        late = () => reader.read(f.ref);
        throw Error("工具解析中断");
      },
    ),
  ).rejects.toThrow("工具解析中断");
  await f.pause();
  await expect(late()).rejects.toThrow("已停止");
});
