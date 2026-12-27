import { beforeAll, afterAll, it, expect, vi } from "vitest";
import { createDb, aiTasks, executionCalls, executionTasks, eq, type Db } from "@creatoros/backend";
import { chatWorkerInputSchema, modelGenerationInputSchema } from "@creatoros/contract/execution-worker";
import { createPersistentTaskService } from "./persistent-task.service";
import { createExecutionCallLedgerService } from "./execution-call-ledger.service";
import { createExecutionStreamService, subscribeExecutionStream } from "./execution-stream.service";
import type { WorkbenchResult } from "@creatoros/contract/agent-workbench";
const ctx = {
    userId: "stream-u",
    accountId: "stream-a",
    requestId: "test",
    source: "user" as const,
  },
  now = () => "2026-09-05T00:00:00.000Z";
let db: Db, client: Awaited<ReturnType<typeof createDb>>["client"];
beforeAll(async () => {
  ({ db, client } = await createDb());
});
afterAll(async () => client?.close());
async function fixture(id: string, payload: Record<string, unknown> = {}) {
  const tasks = createPersistentTaskService(db, { now }),
    task = await tasks.enqueue(ctx, {
      kind: "ai_task",
      ownerType: "ai_task",
      ownerId: id,
      idempotencyKey: id,
      payload,
    }),
    claim = (await tasks.claimTask({ taskId: task.id, workerId: "w" }))!,
    ref = {
      executionTaskId: task.id,
      attempt: claim.lease.attempt,
      fenceToken: claim.lease.fenceToken,
    };
  const ledger = createExecutionCallLedgerService(db, {
      now,
      budget: { maxCalls: 5, maxTokens: 1000, deadlineMs: 60000 },
    }),
    call = await ledger.reserve(ref, {
      operationKey: "stream",
      kind: "model",
      inputDigest: "sha256:" + "a".repeat(64),
      reservedTokens: 100,
    });
  await ledger.start(ref, call.id);
  return {
    tasks,
    task,
    ref,
    ledger,
    call,
    stream: createExecutionStreamService(db, { now }),
  };
}
const chunk = (delta: string) => ({ type: "text-delta", id: "text", delta });
it("等待时每次只读一次一致快照，空流和读到末尾仍返回原任务，不占写入的行锁",async()=>{
  const f=await fixture("idle-snapshot");
  const select=vi.spyOn(db,"select"), transaction=vi.spyOn(db,"transaction");
  try{
    const read=async(afterSequence:number)=>{
      select.mockClear();
      transaction.mockClear();
      const result=await f.stream.read(ctx,f.task.id,{afterSequence,limit:1});
      expect(transaction).not.toHaveBeenCalled();
      expect(select).toHaveBeenCalledOnce();
      return result;
    };
    const empty={events:[],hasMore:false,status:"running",attempt:f.ref.attempt};
    expect(await read(0)).toEqual({...empty,nextSequence:0});
    await f.stream.append(f.ref,{callId:f.call.id,startIndex:0,chunks:[chunk("一"),chunk("二")]});
    expect(await read(0)).toEqual({...empty,hasMore:true,nextSequence:1,events:[{
      sequence:1,callId:f.call.id,callIndex:0,chunk:chunk("一"),
    }]});
    expect(await read(2)).toEqual({...empty,nextSequence:2});
    await expect(f.stream.read({...ctx,userId:"another"},f.task.id,{afterSequence:2})).rejects.toMatchObject({name:"OwnershipError"});
  }finally{select.mockRestore();transaction.mockRestore();}
});
it("订阅在首次读取和等待之间也能收到首段，断开释放订阅且不影响其他任务",async()=>{
  const f=await fixture("notify"), other=await fixture("notify-other");
  const controller=new AbortController();
  const a=subscribeExecutionStream(f.stream,ctx,f.task.id,{signal:controller.signal,pollMs:5000});
  const b=subscribeExecutionStream(f.stream,ctx,f.task.id,{signal:controller.signal,pollMs:5000});
  const c=subscribeExecutionStream(f.stream,ctx,other.task.id,{signal:controller.signal,pollMs:5000});
  const read=vi.spyOn(f.stream,"read");
  try {
    for(const iter of [a,b,c]) expect((await iter.next()).value?.events).toEqual([]);
    const pending=b.next(), unrelated=c.next();
    const batch={callId:f.call.id,startIndex:0,chunks:[chunk("首段")]};
    await f.stream.append(f.ref,batch);
    const seen:number[]=[];
    const pages=Promise.all([a.next(),pending]).then(list=>list.forEach(page=>{
      expect(page.value?.events.map(event=>event.chunk)).toEqual(batch.chunks);
      seen.push(page.value!.nextSequence);
    }));
    await vi.waitFor(()=>expect(seen).toEqual([1,1]),{timeout:1000});
    await pages;
    await f.stream.append(f.ref,batch);
    expect(read.mock.calls.filter(([,id])=>id===other.task.id)).toHaveLength(1);
    controller.abort();
    expect((await unrelated).done).toBe(true);
    expect((await a.next()).done).toBe(true);
    expect((await b.next()).done).toBe(true);
  }finally{controller.abort();read.mockRestore();}
});
it("流事件同批并发重投幂等，重建服务按游标续读，展示finish不完成任务", async () => {
  const f = await fixture("once"),
    input = {
      callId: f.call.id,
      startIndex: 0,
      chunks: [chunk("甲"), chunk("乙")],
    };
  const [a, b] = await Promise.all([
    f.stream.append(f.ref, input),
    f.stream.append(f.ref, input),
  ]);
  expect(a).toEqual(b);
  expect(a).toEqual({ nextIndex: 2, lastSequence: 2 });
  await f.stream.append(f.ref, {
    callId: f.call.id,
    startIndex: 2,
    chunks: [{ type: "finish" }],
  });
  const page = await createExecutionStreamService(db, { now }).read(
    ctx,
    f.task.id,
    { afterSequence: 1, limit: 1 },
  );
  expect(page.events.map((e) => e.chunk)).toEqual([chunk("乙")]);
  expect(page.nextSequence).toBe(2);
  expect(page.hasMore).toBe(true);
  expect(page.status).toBe("running");
  expect((await f.tasks.get(ctx, f.task.id)).status).toBe("running");
});
it("拒绝缺口、改写、跨账号回读、旧fence和外部call", async () => {
  const f = await fixture("guards"),
    other = await fixture("other");
  await expect(
    f.stream.append(f.ref, {
      callId: f.call.id,
      startIndex: 1,
      chunks: [chunk("跳过")],
    }),
  ).rejects.toThrow();
  await f.stream.append(f.ref, {
    callId: f.call.id,
    startIndex: 0,
    chunks: [chunk("原文")],
  });
  await expect(
    f.stream.append(f.ref, {
      callId: f.call.id,
      startIndex: 0,
      chunks: [chunk("改写")],
    }),
  ).rejects.toThrow();
  const replay = { callId: f.call.id, startIndex: 0, chunks: [chunk("原文")] };
  await expect(
    f.stream.append(f.ref, { ...replay, chunks: [...replay.chunks, chunk("尾部")] }),
  ).rejects.toThrow("部分覆盖");
  await expect(
    f.stream.append({ ...f.ref, attempt: f.ref.attempt + 1 }, replay),
  ).rejects.toThrow("凭证已失效");
  await expect(
    f.stream.append(
      { ...f.ref, fenceToken: "stale" },
      { callId: f.call.id, startIndex: 1, chunks: [chunk("旧执行")] },
    ),
  ).rejects.toThrow();
  await expect(
    f.stream.append(f.ref, {
      callId: other.call.id,
      startIndex: 1,
      chunks: [chunk("跨任务")],
    }),
  ).rejects.toThrow();
  await expect(
    f.stream.read({ ...ctx, accountId: "foreign" }, f.task.id, {}),
  ).rejects.toThrow();
});
it("取消后只记录既有在途调用内容，不能启动调用或覆盖取消状态", async () => {
  const f = await fixture("cancel");
  await f.tasks.command(ctx, {
    taskIds: [f.task.id],
    command: "cancel",
    idempotencyKey: "cancel-stream",
  });
  await f.stream.append(f.ref, {
    callId: f.call.id,
    startIndex: 0,
    chunks: [chunk("已经返回的片段")],
  });
  expect((await f.tasks.get(ctx, f.task.id)).status).toBe("cancel_requested");
  await db
    .update(executionTasks)
    .set({ status: "cancelled" })
    .where(eq(executionTasks.id, f.task.id));
  await expect(
    f.stream.append(f.ref, {
      callId: f.call.id,
      startIndex: 1,
      chunks: [chunk("终态后追加")],
    }),
  ).rejects.toThrow();
  expect((await f.stream.read(ctx, f.task.id, {})).events).toHaveLength(1);
});
it("调用结束后禁止新增流内容，保留已写批次幂等回执", async () => {
  const f = await fixture("settled"),
    input = { callId: f.call.id, startIndex: 0, chunks: [chunk("已写")] };
  await f.stream.append(f.ref, input);
  await f.ledger.settle(f.ref, f.call.id, {
    status: "settled",
    usage: { totalTokens: 1 },
    resultText: "已写",
  });
  expect(await f.stream.append(f.ref, input)).toEqual({
    nextIndex: 1,
    lastSequence: 1,
  });
  await expect(
    f.stream.append(f.ref, {
      callId: f.call.id,
      startIndex: 1,
      chunks: [chunk("伪造后续")],
    }),
  ).rejects.toThrow();
});

it("订阅断开只停止读取，任务继续运行；新订阅从原游标补齐后续", async () => {
  const { subscribeExecutionStream } =
    await import("./execution-stream.service");
  const f = await fixture("subscription");
  await f.stream.append(f.ref, {
    callId: f.call.id,
    startIndex: 0,
    chunks: [chunk("首段")],
  });
  const controller = new AbortController(),
    subscription = subscribeExecutionStream(f.stream, ctx, f.task.id, {
      signal: controller.signal,
    });
  const first = await subscription.next();
  expect(first.value?.nextSequence).toBe(1);
  const waiting = subscription.next();
  controller.abort();
  expect((await waiting).done).toBe(true);
  expect((await f.tasks.get(ctx, f.task.id)).status).toBe("running");
  await f.stream.append(f.ref, {
    callId: f.call.id,
    startIndex: 1,
    chunks: [chunk("离线期间完成的片段")],
  });
  await db
    .update(executionTasks)
    .set({ status: "succeeded" })
    .where(eq(executionTasks.id, f.task.id));
  const pages = [];
  for await (const page of subscribeExecutionStream(f.stream, ctx, f.task.id, {
    afterSequence: 1,
    signal: new AbortController().signal,
  }))
    pages.push(page);
  expect(pages).toHaveLength(1);
  expect(pages[0]?.events.map((e) => e.chunk)).toEqual([
    chunk("离线期间完成的片段"),
  ]);
  expect(pages[0]?.status).toBe("succeeded");
});

it("磁盘数据库关闭重开后保持原游标和内容，迁移重复启动不清空旧任务", async () => {
  const { mkdtemp, rm } = await import("node:fs/promises"),
    { tmpdir } = await import("node:os"),
    { join } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(), "creatoros-stream-test-"));
  let store = await createDb({ dataDir: dir });
  try {
    const tasks = createPersistentTaskService(store.db, { now }),
      task = await tasks.enqueue(ctx, {
        kind: "ai_task",
        ownerType: "ai_task",
        ownerId: "disk",
        idempotencyKey: "disk",
        payload: {},
      }),
      claim = (await tasks.claimTask({ taskId: task.id, workerId: "w" }))!,
      ref = {
        executionTaskId: task.id,
        attempt: claim.lease.attempt,
        fenceToken: claim.lease.fenceToken,
      };
    const ledger = createExecutionCallLedgerService(store.db, {
        now,
        budget: { maxCalls: 2, maxTokens: 100, deadlineMs: 60000 },
      }),
      call = await ledger.reserve(ref, {
        operationKey: "stream",
        kind: "model",
        inputDigest: "sha256:" + "a".repeat(64),
        reservedTokens: 10,
      });
    await ledger.start(ref, call.id);
    await createExecutionStreamService(store.db, { now }).append(ref, {
      callId: call.id,
      startIndex: 0,
      chunks: [chunk("磁盘正文")],
    });
    await store.client.close();
    store = await createDb({ dataDir: dir });
    const page = await createExecutionStreamService(store.db, { now }).read(
      ctx,
      task.id,
      {},
    );
    expect(page.events.map((e) => e.chunk)).toEqual([chunk("磁盘正文")]);
    expect(page.nextSequence).toBe(1);
    expect(page.status).toBe("running");
  } finally {
    await store.client.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it("内部模型不能写入对外展示流",async()=>{
 const f=await fixture("private-child");
 const parent=await f.ledger.reserve(f.ref,{operationKey:"parent",kind:"tool",inputDigest:"sha256:"+"a".repeat(64),reservedTokens:0});await f.ledger.start(f.ref,parent.id);
 const child=await f.ledger.reserve(f.ref,{operationKey:"child",kind:"model",parentCallId:parent.id,inputDigest:"sha256:"+"b".repeat(64),reservedTokens:20});await f.ledger.start(f.ref,child.id);
 await expect(f.stream.append(f.ref,{callId:child.id,startIndex:0,chunks:[chunk("内部秘密")]})).rejects.toThrow();
});

const running = (operationId: string, text: string): Extract<WorkbenchResult, {status:"running"}> => ({
  status:"running", operationId, content:[{type:"text",text}], artifactRefs:[], progressCursor:"step-1",
});

function frozenChat(engine: "pi" | "codex" = "pi") {
  return chatWorkerInputSchema.parse({
    kind: "chat.run", executionEngine: engine, operationKey: "stream", capability: "agent.chat",
    userId: ctx.userId, accountId: ctx.accountId, conversationId: "c", sourceMessageId: "m",
    system: "", messages: [{ role: "user", content: "你好" }], tools: [],
    maxSteps: 4, maxOutputTokens: 100,
  });
}

async function hostTool(f: Awaited<ReturnType<typeof fixture>>) {
  const tool = await f.ledger.reserve(f.ref, {
    kind: "tool", operationKey: "lookup", inputDigest: "sha256:" + "c".repeat(64), reservedTokens: 0,
  });
  await f.ledger.start(f.ref, tool.id);
  await db.update(executionCalls).set({ toolExecutionClaimId: "host-owner" }).where(eq(executionCalls.id, tool.id));
  return tool;
}

it("按序写入不搬运聊天附件、工具目录或上一条大事件，交错回放仍取原调用游标", async () => {
  const large = "x".repeat(300_000);
  const modelInput = chatWorkerInputSchema.parse({
    ...frozenChat(),
    messages: [{ role: "user", content: [{ type: "image", image: "data:image/png;base64," + large }] }],
    tools: [{ name: "example", version: "1", effect: "none", description: large, parameters: {} }],
  });
  const f = await fixture("stream-projection", { modelInput });
  const tool = await hostTool(f);
  await f.stream.append(f.ref, { callId: f.call.id, startIndex: 0, chunks: [{ type: "file", url: large }] });

  const transaction = client.transaction.bind(client);
  const queries: { bytes: number; orderedLock: boolean }[] = [];
  const calls = vi.spyOn(client, "transaction").mockImplementation(callback =>
    transaction(async tx => {
      const query = tx.query.bind(tx);
      tx.query = async <T>(...args: Parameters<typeof query>) => {
        const result = await query<T>(...args);
        queries.push({
          bytes: Buffer.byteLength(JSON.stringify(result.rows)),
          orderedLock: /from "execution_tasks"[\s\S]*order by [\s\S]*"id" asc for update/i.test(args[0]),
        });
        return result;
      };
      return callback(tx);
    }),
  );
  try {
    const input = { callId: f.call.id, startIndex: 1, chunks: [chunk("正文")] };
    const receipt = await f.stream.append(f.ref, input);
    expect(receipt).toEqual({ nextIndex: 2, lastSequence: 2 });
    const appendStatements = queries.length;
    const progress = running(tool.id, "进度");
    expect(await f.stream.appendWorkbenchProgress(f.ref, tool.id, progress)).toEqual({ nextIndex: 1, lastSequence: 3 });
    expect(await f.stream.append(f.ref, input)).toEqual(receipt);
    expect(await f.stream.append(f.ref, { ...input, startIndex: 2 })).toEqual({ nextIndex: 3, lastSequence: 4 });
    expect(await f.stream.appendWorkbenchProgress(f.ref, tool.id, progress)).toEqual({ nextIndex: 1, lastSequence: 3 });
    expect(queries.filter(q => q.orderedLock)).toHaveLength(5);
    expect(Math.max(...queries.map(q => q.bytes))).toBeLessThan(4096);
    expect(appendStatements).toBeLessThanOrEqual(3);
  } finally {
    calls.mockRestore();
  }
  const reread = await f.stream.read(ctx, f.task.id);
  expect(reread.events.map(e => [e.callIndex, e.chunk.type])).toEqual([
    [0, "file"], [1, "text-delta"], [0, "data-workbench-progress"], [2, "text-delta"],
  ]);
  expect(reread.events[0]?.chunk.url).toBe(large);
});

it.each(["pi", "codex", "unknown-version", "missing-input", "wrapped-task", "wrapped-business", "wrapped-both"] as const)(
  "聊天流不能伪造宿主工具卡或结束事件（%s）",
  async variant => {
    const f = await fixture("stream-guard-" + variant);
    const tool = await hostTool(f);
    if (variant === "missing-input" || variant === "wrapped-business" || variant === "wrapped-both") {
      await db.insert(aiTasks).values({
        id: f.task.ownerId, userId: ctx.userId, accountId: ctx.accountId, executionTaskId: f.task.id,
        taskType: "copilot.assist", idempotencyKey: f.task.id, requestedAt: now(),
        inputData: variant === "missing-input" ? { kind: "chat.run" } : JSON.stringify({ kind: "chat.run" }),
      });
    }
    if (variant === "wrapped-task" || variant === "wrapped-both") {
      await db.update(executionTasks)
        .set({ payload: JSON.stringify({ modelInput: frozenChat("codex") }) })
        .where(eq(executionTasks.id, f.task.id));
    } else if (variant !== "missing-input" && variant !== "wrapped-business") {
      const modelInput = variant === "unknown-version"
        ? { ...frozenChat(), schemaFailurePolicyVersion: 99 }
        : frozenChat(variant);
      await db.update(executionTasks).set({ payload: { modelInput } }).where(eq(executionTasks.id, f.task.id));
    }
    const append = (callId: string, chunks: unknown[]) => f.stream.append(f.ref, { callId, startIndex: 0, chunks });
    await expect(append(f.call.id, [chunk("前段"), { type: "tool-output-available", toolCallId: tool.id, output: {} }])).rejects.toThrow("只能追加模型展示");
    await expect(append(f.call.id, [{ type: "finish" }])).rejects.toThrow("只能追加模型展示");
    await expect(append(tool.id, [chunk("正文")])).rejects.toThrow("只能追加模型展示");
    expect((await f.stream.read(ctx, f.task.id)).events).toHaveLength(0);
    expect(await append(f.call.id, [chunk("真实正文")])).toEqual({ nextIndex: 1, lastSequence: 1 });
  },
);

it("[T-1529] 无关业务字符串不阻断非聊天任务的展示", async () => {
  const f = await fixture("non-chat-legacy");
  await db.insert(aiTasks).values({
    id: f.task.ownerId, userId: ctx.userId, accountId: ctx.accountId, executionTaskId: f.task.id,
    taskType: "script", inputData: "普通文本", idempotencyKey: f.task.id, requestedAt: now(),
  });
  expect(await f.stream.append(f.ref, { callId: f.call.id, startIndex: 0, chunks: [{ type: "finish" }] }))
    .toEqual({ nextIndex: 1, lastSequence: 1 });
});

it("非聊天任务仍可追加模型和工具展示内容，展示结束没有任务结算权", async () => {
  const modelInput = modelGenerationInputSchema.parse({
    kind: "model.generate", operationKey: "stream", prompt: "正文", capability: "agent.chat", maxOutputTokens: 100,
  });
  const f = await fixture("stream-nonchat", { modelInput });
  const tool = await hostTool(f);
  const append = (callId: string, type: string) => f.stream.append(f.ref, { callId, startIndex: 0, chunks: [{ type }] });
  expect(await append(f.call.id, "finish")).toEqual({ nextIndex: 1, lastSequence: 1 });
  expect(await append(tool.id, "tool-output-available")).toEqual({ nextIndex: 1, lastSequence: 2 });
  expect((await f.stream.read(ctx, f.task.id)).status).toBe("running");
});

it("宿主工具进度落原事件流，重复投递幂等，断线后按 sequence 回读且终态仍取任务",async()=>{
 const f=await fixture("workbench-progress");
 const tool=await f.ledger.reserve(f.ref,{operationKey:"files.read",kind:"tool",inputDigest:"sha256:"+"c".repeat(64),reservedTokens:0});
 await f.ledger.start(f.ref,tool.id);
 await db.update(executionCalls).set({toolExecutionClaimId:"host-owner"}).where(eq(executionCalls.id,tool.id));
 const update=running(tool.id,"已读取 20 行");
 const first=await f.stream.appendWorkbenchProgress(f.ref,tool.id,update);
 expect(await f.stream.appendWorkbenchProgress(f.ref,tool.id,update)).toEqual(first);
 const controller=new AbortController();
 const subscription=(await import("./execution-stream.service")).subscribeExecutionStream(f.stream,ctx,f.task.id,{signal:controller.signal});
 const page=(await subscription.next()).value!;
 expect(page.events).toEqual([{sequence:first.lastSequence,callId:tool.id,callIndex:0,chunk:{type:"data-workbench-progress",id:tool.id,data:{operationId:tool.id,progressCursor:"step-1",content:[{type:"text",text:"已读取 20 行"}]}}}]);
 controller.abort();await subscription.next();
 const second=await f.stream.appendWorkbenchProgress(f.ref,tool.id,running(tool.id,"已读取 40 行"));
 const replay=await createExecutionStreamService(db,{now}).read(ctx,f.task.id,{afterSequence:first.lastSequence});
 expect(replay.events).toHaveLength(1);expect(replay.nextSequence).toBe(second.lastSequence);
 expect(replay.status).toBe("running");
});
it("宿主进度拒绝跨账号调用、旧 fence、停止、坏载荷与已结算工具",async()=>{
 const f=await fixture("workbench-progress-guards"),other=await fixture("workbench-progress-other");
 const tool=await f.ledger.reserve(f.ref,{operationKey:"files.read",kind:"tool",inputDigest:"sha256:"+"d".repeat(64),reservedTokens:0});
 await f.ledger.start(f.ref,tool.id);
 const update=running(tool.id,"安全进度");
 await expect(f.stream.appendWorkbenchProgress(f.ref,tool.id,update)).rejects.toThrow();
 await db.update(executionCalls).set({toolExecutionClaimId:"host-owner"}).where(eq(executionCalls.id,tool.id));
 await expect(f.stream.appendWorkbenchProgress(other.ref,tool.id,update)).rejects.toThrow();
 await expect(f.stream.read({...ctx,accountId:"foreign"},f.task.id)).rejects.toThrow();
 await expect(f.stream.appendWorkbenchProgress({...f.ref,fenceToken:"stale"},tool.id,update)).rejects.toThrow();
 await expect(f.stream.appendWorkbenchProgress(f.ref,tool.id,{...update,operationId:"forged"})).rejects.toThrow();
 await expect(f.stream.appendWorkbenchProgress(f.ref,tool.id,{...update,content:[{type:"text",text:"x".repeat(5000)}]})).rejects.toThrow();
 await f.tasks.command(ctx,{taskIds:[f.task.id],command:"cancel",idempotencyKey:"stop-progress"});
 await expect(f.stream.appendWorkbenchProgress(f.ref,tool.id,update)).rejects.toThrow();
 const settled=await fixture("workbench-progress-settled");
 const finishedTool=await settled.ledger.reserve(settled.ref,{operationKey:"files.read",kind:"tool",inputDigest:"sha256:"+"e".repeat(64),reservedTokens:0});
 await settled.ledger.start(settled.ref,finishedTool.id);
 await db.update(executionCalls).set({toolExecutionClaimId:"host-owner"}).where(eq(executionCalls.id,finishedTool.id));
 await settled.ledger.settle(settled.ref,finishedTool.id,{status:"settled",usage:{totalTokens:0},resultText:"ok"});
 await expect(settled.stream.appendWorkbenchProgress(settled.ref,finishedTool.id,running(finishedTool.id,"迟到"))).rejects.toThrow();
 expect((await f.stream.read(ctx,f.task.id)).events).toHaveLength(0);
});
