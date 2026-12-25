import {expect,it,vi} from "vitest";
const fake=vi.hoisted(()=>({execute:vi.fn(),close:vi.fn(async()=>{})}));
vi.mock("./research-worker-tools",()=>({createResearchWorkerTools:()=>fake}));
import {createChatResearchResources,closeChatResearchResources} from "./chat-research-worker";
const output={status:"ok",summary:"找到页面",evidence:[],data:{results:[]},error:null,continuation:null,sideEffect:"none"};
it("同回合同查询复用成功观察，失败可再试，退出关闭所有资源",async()=>{
 fake.execute.mockReset();fake.close.mockClear();fake.execute.mockResolvedValueOnce(output).mockResolvedValueOnce({...output,status:"error"}).mockResolvedValueOnce(output);
 const signal=new AbortController().signal,resources=await createChatResearchResources(signal,async()=>{});
 const first=await resources.execute("web.search",{query:"原查询",count:10},{callId:"one",signal});
 first.summary="调用者修改";
 expect((await resources.execute("web.search",{query:"原查询",count:10},{callId:"two",signal})).summary).toBe("找到页面");
 expect(fake.execute).toHaveBeenCalledTimes(1);
 await resources.execute("web.search",{query:"新查询",count:10},{callId:"three",signal});
 await resources.execute("web.search",{query:"新查询",count:10},{callId:"four",signal});
 expect(fake.execute).toHaveBeenCalledTimes(3);
 await closeChatResearchResources();expect(fake.close).toHaveBeenCalledTimes(1);
 await resources.close();
});
it("已取消的任务不创建浏览器资源",async()=>{
 fake.close.mockClear();await expect(createChatResearchResources(AbortSignal.abort(),async()=>{})).rejects.toThrow();
 await closeChatResearchResources();expect(fake.close).not.toHaveBeenCalled();
});

const transient = {
  ...output, status: "error", summary: "网页操作失败，可调整查询或换来源后重试",
  error: { code: "transient", retryable: true, recovery: "换来源" }, data: undefined,
};
const positioningSearch = async () => {
  const signal = new AbortController().signal;
  const resources = await createChatResearchResources(signal, async () => {}, "positioning.generate");
  let id = 0;
  return {
    run: (query: string, current = signal) =>
      resources.execute("web.search", {query, count: 10}, {callId: "c" + ++id, signal: current}),
    close: () => resources.close(),
  };
};

it("T-1500 同轮相同查询不反复访问，两个不同查询连续失败后保留本轮的其他能力", async () => {
  fake.execute.mockReset().mockResolvedValue(transient);
  const task = await positioningSearch();
  try {
    const first = await task.run("历史入门");
    expect(first.status).toBe("error");
    const duplicate = await task.run("历史入门");
    expect(duplicate).toMatchObject({status:"blocked",error:{retryable:false},evidence:[]});
    expect(fake.execute).toHaveBeenCalledTimes(1);
    expect((await task.run("历史读物")).status).toBe("error");
    expect(await task.run("再次更换")).toMatchObject({status:"blocked",error:{code:"no_evidence",retryable:false},evidence:[]});
    expect(fake.execute).toHaveBeenCalledTimes(2);
  } finally { await task.close(); }
  const next = await positioningSearch();
  try { expect((await next.run("历史入门")).status).toBe("error"); }
  finally { await next.close(); }
  expect(fake.execute).toHaveBeenCalledTimes(3);
});

it("T-1500 成功后清零，取消不累计，搜索失败后仍能读取之前得到的结果", async () => {
  fake.execute.mockReset().mockResolvedValueOnce(transient).mockResolvedValueOnce(output).mockResolvedValue(transient);
  const task = await positioningSearch();
  try {
    await task.run("一");
    expect((await task.run("二")).status).toBe("ok");
    await expect(task.run("取消", AbortSignal.abort())).rejects.toThrow();
    expect((await task.run("三")).status).toBe("error");
    expect((await task.run("四")).status).toBe("error");
    expect((await task.run("五")).status).toBe("blocked");
    expect((await task.run("二")).status).toBe("ok");
    expect(fake.execute).toHaveBeenCalledTimes(4);
  } finally { await task.close(); }
});

it("T-1500 并发相同查询只算一次失败，受限网站保留原有处理提示，不视作网络失败", async () => {
  const blocked = {...transient, status:"blocked", error:{code:"needs_login",retryable:false,recovery:"前往网站登录"}};
  fake.execute.mockReset().mockResolvedValueOnce(transient).mockResolvedValueOnce(blocked).mockResolvedValueOnce(output);
  const task = await positioningSearch();
  try {
    await Promise.all([task.run("重复"),task.run("重复")]);
    expect(await task.run("登录页")).toMatchObject(blocked);
    expect((await task.run("其他来源")).status).toBe("ok");
    expect(fake.execute).toHaveBeenCalledTimes(3);
  } finally { await task.close(); }
});

it("T-1500 同时请求四个不同查询时，定位中连续两次失败就暂停剩余的实际访问", async () => {
  fake.execute.mockReset().mockResolvedValue(transient);
  const task = await positioningSearch();
  try {
    const results = await Promise.all(["甲","乙","丙","丁"].map(query=>task.run(query)));
    expect(fake.execute).toHaveBeenCalledTimes(2);
    expect(results.filter(x=>x.status==="blocked")).toHaveLength(2);
  } finally { await task.close(); }
});

it("T-1500 首次搜索已确认环境不可用，当前定位回复只读回该事实，不再反复拉起浏览器", async () => {
  const unavailable={...transient,status:"blocked",data:{recoveryState:"browser_runtime_unavailable"},error:{code:"permission",retryable:false,recovery:"修复本机浏览器"}};
  fake.execute.mockReset().mockResolvedValue(unavailable);
  const task=await positioningSearch();
  try {
    expect(await task.run("甲")).toMatchObject(unavailable);
    expect(await task.run("乙")).toMatchObject(unavailable);
    expect(fake.execute).toHaveBeenCalledTimes(1);
  } finally { await task.close(); }
});

it("T-1500 并发首访发现浏览器不可用，排队中的查询不再启动浏览器", async () => {
  const unavailable = {
    ...transient, status:"blocked", data:{recoveryState:"browser_runtime_unavailable"},
    error:{code:"permission",retryable:false,recovery:"修复本机浏览器"},
  };
  fake.execute.mockReset().mockResolvedValue(unavailable);
  const task = await positioningSearch();
  try {
    const outputs = await Promise.all(["甲", "乙", "丙"].map(query => task.run(query)));
    for (const result of outputs) expect(result).toMatchObject(unavailable);
    expect(fake.execute).toHaveBeenCalledTimes(1);
  } finally { await task.close(); }
});

it("T-1500 个别排队请求取消后立即退出，同一查询的其他等待者仍复用结果", async () => {
  let release!: (result: typeof output) => void;
  const pending = new Promise<typeof output>(resolve => { release = resolve; });
  fake.execute.mockReset().mockReturnValueOnce(pending).mockResolvedValue(output);
  const task = await positioningSearch();
  const first = task.run("甲");
  const ctrl = new AbortController();
  const outcomes = Promise.allSettled([task.run("乙", ctrl.signal), task.run("甲", ctrl.signal)]);
  try {
    const remaining = task.run("甲");
    ctrl.abort();
    // 不用真实超时，按事件循环推进一轮，首个搜索此时刻意未完成。
    expect(await Promise.race([outcomes, new Promise(resolve => setImmediate(resolve))]))
      .toEqual([expect.objectContaining({status:"rejected"}), expect.objectContaining({status:"rejected"})]);
    release(output);
    await expect(remaining).resolves.toMatchObject({status:"ok"});
    await expect(task.run("甲")).resolves.toMatchObject({status:"ok"});
    expect(fake.execute).toHaveBeenCalledTimes(1);
  } finally {
    release(output);
    await Promise.allSettled([first, outcomes]);
    await task.close();
  }
});
