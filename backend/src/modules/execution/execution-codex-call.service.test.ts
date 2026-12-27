import {beforeAll,afterAll,it,expect,vi} from 'vitest';
import {createDb,executionTasks,eq,sql,type Db} from '@creatoros/backend';
import {createExecutionRoute} from '@creatoros/contract/execution-worker';
import {createPersistentTaskService} from './persistent-task.service';
import {createExecutionCallLedgerService} from './execution-call-ledger.service';
import {createExecutionCodexCallService} from './execution-codex-call.service';
let db: Db, client: Awaited<ReturnType<typeof createDb>>["client"], seq = 0;
beforeAll(async () => { ({ db, client } = await createDb()); });
afterAll(async () => client?.close());
async function fixture(engine:'pi'|'codex'='codex', payload: Record<string, unknown> = {}){
 const id=`codex-bind-${++seq}`,ctx={userId:id,accountId:id,requestId:id,source:'user' as const},now=()=> '2026-10-11T00:00:00.000Z';
 const tasks=createPersistentTaskService(db,{now}),task=await tasks.enqueue(ctx,{kind:'ai_task',ownerType:'ai_task',ownerId:id,idempotencyKey:id,payload:{...payload,executionRoute:createExecutionRoute(engine)}});
 const claim=(await tasks.claimTask({taskId:task.id,workerId:'worker'}))!;
 const ref={executionTaskId:task.id,attempt:claim.lease.attempt,fenceToken:claim.lease.fenceToken};
 const ledger=createExecutionCallLedgerService(db,{now,budget:{maxCalls:3,maxTokens:100000,deadlineMs:180000}}),row=await ledger.reserve(ref,{kind:'model',operationKey:'original',inputDigest:'sha256:'+'a'.repeat(64),reservedTokens:100});await ledger.start(ref,row.id);
 const service=createExecutionCodexCallService(db,{now});return{ref,ledger,ctx,tasks,callId:row.id,bind:(data:object)=>service.invoke(ref,'bindCodexCall',{callId:row.id,...data}),read:()=>service.invoke(ref,'readCodexCall',{callId:row.id}),service};
}
it('只绑定同原call、不可替换thread或turn，拒绝Pi和错误fence',async()=>{
 const f=await fixture();await f.bind({threadId:'thread-original'});await f.bind({turnId:'turn-original'});
 await expect(f.bind({threadId:'other'})).rejects.toThrow();await expect(f.bind({turnId:'other'})).rejects.toThrow();
 await expect(f.service.invoke({...f.ref,fenceToken:'stale'},'bindCodexCall',{callId:f.callId,threadId:'thread-original'})).rejects.toThrow();
 const p=await fixture('pi');await expect(p.bind({threadId:'thread'})).rejects.toThrow();
});
it('实际用量部分通知合并，未知结果仍保留原耗用，不倒退或伪造0',async()=>{
 const f=await fixture();await f.bind({threadId:'t',turnId:'u'});await f.bind({observedUsage:{inputTokens:10,totalTokens:12}});await f.bind({observedUsage:{outputTokens:2}});
 expect(await f.read()).toMatchObject({observedUsage:{inputTokens:10,outputTokens:2,totalTokens:12}});
 await expect(f.bind({observedUsage:{totalTokens:1}})).rejects.toThrow();await f.ledger.settle(f.ref,f.callId,{status:'unknown'});
 expect((await f.ledger.inspect(f.ref)).calls[0]).toMatchObject({status:'unknown',usage:{inputTokens:10,outputTokens:2,totalTokens:12},totalTokens:12});
 await f.ledger.settle(f.ref,f.callId,{status:'settled',usage:{inputTokens:11,outputTokens:3,totalTokens:14},resultText:'原结果'});
 expect((await f.ledger.inspect(f.ref)).calls[0]).toMatchObject({status:'settled',totalTokens:14});
 await expect(f.bind({observedUsage:{totalTokens:15}})).rejects.toThrow();
});

it('真实用量超原任务预算先持久费用再回报打断，不伪造0或续期',async()=>{
 const f=await fixture();await f.bind({threadId:'budget-thread',turnId:'budget-turn'});
 const response=await f.bind({observedUsage:{inputTokens:100001,outputTokens:1,totalTokens:100002}});
 expect(response).toMatchObject({budgetExceeded:true});
 expect((await f.ledger.inspect(f.ref)).calls[0]).toMatchObject({status:'started',totalTokens:100002});
 await f.ledger.settle(f.ref,f.callId,{status:'unknown'});
 expect((await f.ledger.inspect(f.ref)).calls[0]).toMatchObject({status:'unknown',totalTokens:100002});
});

async function storedTask(id: string) {
  const [task] = await db.select().from(executionTasks).where(eq(executionTasks.id, id));
  return task!;
}

it.each(["first", "legacy-null", "sibling", "wrapped-first", "wrapped-sibling"])(
  "绑定回合、工具和用量时只传当前调用，不回传原大字段，完整保留锁内任务（%s）",
  async mode => {
    const large = "a".repeat(180_000);
    const sibling = { threadId: "old", retained: { original: large, unknown: [null, false] } };
    const hasSibling = mode === "sibling" || mode === "wrapped-sibling";
    const other = hasSibling ? { prior: sibling } : {};
    const f = await fixture("codex", {
      frozen: { image: "data:image/png;base64," + large, context: { source: "原始内容" } },
      ...(mode === "legacy-null" ? { codexCalls: null } : hasSibling ? { codexCalls: other } : {}),
    });
    const original = await storedTask(f.ref.executionTaskId);
    if (mode.startsWith("wrapped-")) {
      await db.update(executionTasks)
        .set({ payload: sql`to_jsonb(${executionTasks.payload}::text)` })
        .where(eq(executionTasks.id, f.ref.executionTaskId));
    }
    const root = { threadId: "thread", turnId: "turn" };
    const tool = { callId: f.callId, toolCallId: 'tool.一,{a}"', toolName: "read", input: '{"key":"值"}' };
    const observedUsage = { inputTokens: 10, outputTokens: 2, totalTokens: 12 };
    const modelFacts = { model: "fixture", modelProvider: null };
    const transaction = client.transaction.bind(client);
    const writes: number[] = [];
    let locks = 0;
    const spy = vi.spyOn(client, "transaction").mockImplementation(callback =>
      transaction(async tx => {
        const query = tx.query.bind(tx);
        tx.query = async <T>(...args: Parameters<typeof query>) => {
          if (/from "execution_tasks"[\s\S]*order by [\s\S]*"id" asc for update/i.test(args[0])) locks++;
          if (/^update "execution_tasks"/i.test(args[0].trim())) {
            writes.push(Buffer.byteLength(JSON.stringify(args[1])));
          }
          return query<T>(...args);
        };
        return callback(tx);
      }),
    );
    try {
      await f.bind(root);
      await f.service.invoke(f.ref, "recordCodexToolCall", tool);
      await f.bind({ observedUsage });
      expect(await f.bind({ modelFacts })).toMatchObject({ budgetExceeded: false });
    } finally {
      spy.mockRestore();
    }
    const binding = { ...root, observedUsage, modelFacts, tools: { [tool.toolCallId]: tool } };
    expect(await storedTask(f.ref.executionTaskId)).toEqual({
      ...original,
      payload: { ...original.payload as object, codexCalls: { ...other, [f.callId]: binding } },
    });
    expect(await f.read()).toEqual(binding);
    expect(locks).toBe(4);
    expect(writes).toHaveLength(4);
    expect(Math.max(...writes)).toBeLessThan(4096);
  },
);

it("同一回合的工具与用量并发保留，冲突回滚账本，取消只允许已发生用量结算", async () => {
  const f = await fixture();
  const root = { threadId: "original-thread", turnId: "original-turn" };
  const record = (toolCallId: string, input = "{}") => ({
    callId: f.callId, toolName: "lookup", toolCallId, input,
  });
  const tool = (id: string, input?: string) => f.service.invoke(f.ref, "recordCodexToolCall", record(id, input));
  await f.bind(root);
  const observedUsage = { totalTokens: 20 };
  await Promise.all([tool("a"), f.bind({ observedUsage }), tool("b")]);
  const binding = { ...root, observedUsage, tools: { a: record("a"), b: record("b") } };
  expect(await tool("a")).toEqual(binding);
  const before = await f.ledger.inspect(f.ref);
  await expect(tool("a", '{"different":true}')).rejects.toThrow("工具身份不能改变");
  await expect(f.bind({ threadId: "other", observedUsage: { totalTokens: 21 } })).rejects.toThrow("身份不能改变");
  expect(await f.ledger.inspect(f.ref)).toEqual(before);
  expect(await f.read()).toEqual(binding);
  await f.tasks.command(f.ctx, { taskIds: [f.ref.executionTaskId], command: "cancel", idempotencyKey: "cancel-bind" });
  await expect(tool("c")).rejects.toThrow("当前执行已停止");
  await f.bind({ observedUsage: { totalTokens: 22 } });
  expect(await f.read()).toEqual({ ...binding, observedUsage: { totalTokens: 22 } });
  expect((await storedTask(f.ref.executionTaskId)).status).toBe("cancel_requested");
});
