import * as React from "react";
import { PrimaryNavigationProvider } from "@/components/shell/primary-navigation-boundary";
import { usePrimaryNavigation } from "@/components/shell/use-primary-navigation";
import topicStyles from "./topics-workflow.module.css";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// 选题中心 (选题中心大改 · Slice 2 三栏重构) island wiring test. Proves the needs-backend
// controls each issue their mapped contract op then the right navigation (promote → push
// to the new /projects/:id; drop/create → router.refresh()), the three-column body wires
// 选中态 (click a candidate → drives the right 详情 column), the AI 选题会 band renders the
// 4 出题按钮 + 当前依据 panel, and the funnel is GONE ([T-242] 候选池 C 位,漏斗移除 ——
// overview.funnel 仍随复合读返回但不再渲染) — all from a fixed VM (deterministic: no
// Date.now / Math.random / fetch). The mock client resolves immediately.

const mockRouter = { refresh: vi.fn(), push: vi.fn(), replace: vi.fn() };
vi.mock("next/navigation", () => ({
  useRouter: () => mockRouter,
  usePathname: () => window.location.pathname,
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

const mockClient = {
  createCandidate: vi.fn((i: unknown): Promise<unknown> => Promise.resolve(i)),
  ensureProject: vi.fn((i: unknown): Promise<unknown> => {
    void i;
    return Promise.resolve({ project: {id: "proj-99"} });
  }),
  patchCandidate: vi.fn((i: unknown): Promise<unknown> => Promise.resolve(i)),
  createAITask: vi.fn(
    (_i: unknown): Promise<unknown> => Promise.resolve({ id: "task-1" }),
  ),
  // CollabField(COLLAB-01/02): 采纳前 patch「删 + 改」后的 kept,再 confirm 物化。
  patchTaskResultItems: vi.fn(
    (_i: unknown): Promise<unknown> => Promise.resolve({ id: "res-1" }),
  ),
  confirmTask: vi.fn((_i: unknown): Promise<unknown> => Promise.resolve({})),
  // [T-222] 立即采集:找 benchmark 定时作业 → runNow。
  listScheduledJobs: vi.fn(
    (_i: unknown): Promise<unknown> =>
      Promise.resolve([{ id: "job-bench", enabled: true, sourceKind: "benchmark" }]),
  ),
  runScheduledJobNow: vi.fn((_i: unknown): Promise<unknown> => Promise.resolve({})),
};
const mockListTaskResults = vi.fn(
  (): Promise<Array<{ resultData: Record<string, unknown> }>> =>
    Promise.resolve([]),
);
vi.mock("@/lib/contract-client", () => ({
  client: {
    createCandidate: (i: unknown) => mockClient.createCandidate(i),
    ensureProject: (i: unknown) => mockClient.ensureProject(i),
    patchCandidate: (i: unknown) => mockClient.patchCandidate(i),
    createAITask: (i: unknown) => mockClient.createAITask(i),
    getTask: () => Promise.resolve({ status: "queued" }),
    listTaskResults: () => mockListTaskResults(),
    listTaskSteps: () => Promise.resolve([]),
    patchTaskResultItems: (i: unknown) => mockClient.patchTaskResultItems(i),
    confirmTask: (i: unknown) => mockClient.confirmTask(i),
    cancelTask: () => Promise.resolve({}),
    listScheduledJobs: (i: unknown) => mockClient.listScheduledJobs(i),
    runScheduledJobNow: (i: unknown) => mockClient.runScheduledJobNow(i),
  },
}));

import {
  CreateCandidateForm,
  IdeaDraftForm,
  CandidateCard,
  CandidateSortControl,
  TopicsWorkspace,
} from "./topics-interactive-region";
import { TopicGenerateBand } from "./topic-generate-island";
import { TopicsView, TopicsPage, type TopicsReadClient } from "./topics-page";
import type {
  CandidateResource,
  TopicsOverviewResource,
} from "@creatoros/backend/modules/candidate";

const ISO = "2026-06-21T00:00:00.000Z";

function candidate(over: Partial<CandidateResource> = {}): CandidateResource {
  return {
    id: "cand-1",
    userId: "user-a",
    title: "选题标题",
    angle: "切入角度",
    source: "idea",
    contentRole: null,
    productAnchorId: null,
    positioningFit: 80,
    predictedScore: 70,
    demandCount: 2,
    status: "pool",
    aiTaskId: null,
    card: {
      contentStructure: [],
      audiencePainScore: null,
      materialScore: null,
      productionDifficulty: null,
    },
    createdAt: ISO,
    updatedAt: ISO,
    ...over,
  };
}

function overview(
  over: Partial<TopicsOverviewResource> = {},
): TopicsOverviewResource {
  return {
    basis: {
      positioningLabel: "AI 工程 / 应用落地",
      commentSignals: 0,
      knowledgeCards: 11,
      highPerformers: 0,
    },
    sources: [
      { key: "comment", label: "评论问题", count: 0 },
      { key: "consultation", label: "客户咨询", count: 0 },
      { key: "knowledge", label: "知识库资料", count: 11 },
      { key: "highPerformer", label: "历史爆款", count: 0 },
      { key: "trend", label: "行业热点", count: 0 },
      { key: "review", label: "项目复盘", count: 3 },
      { key: "idea", label: "手动灵感", count: 1 },
    ],
    funnel: [
      { key: "collecting", label: "待收集", count: 0 },
      { key: "evaluating", label: "待评估", count: 1 },
      { key: "enriching", label: "待补充", count: 2 },
      { key: "promoted", label: "已立项", count: 0 },
      { key: "dropped", label: "已丢弃", count: 0 },
      { key: "recycled", label: "已发布回流", count: 3 },
    ],
    ...over,
  };
}

function filledCard(): CandidateResource["card"] {
  return {
    oneLiner: "一句话选题",
    targetAudience: "目标观众",
    audiencePain: "观众痛点",
    coreConflict: "核心冲突",
    hook: "推荐 Hook",
    contentStructure: ["第一步", "第二步"],
    format: "10 分钟",
    materialBasis: "素材依据",
    riskNote: "风险点",
    proposal: "立项建议",
    audiencePainScore: 86,
    materialScore: 78,
    productionDifficulty: "mid",
  };
}

let localPush: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  localPush=vi.spyOn(window.history,"pushState").mockImplementation(()=>{});
  mockRouter.refresh.mockClear();
  mockRouter.push.mockClear();
  for (const fn of Object.values(mockClient)) fn.mockClear();
});
afterEach(() => {localPush.mockRestore();cleanup();});

function AssetNavigation() {
  const { navigate, error } = usePrimaryNavigation();
  return <>
    <button onClick={() => navigate("/assets")}>素材中心</button>
    {error && <span>已停留在原页</span>}
  </>;
}

it("T-1502 选题升项目的晚到回执不能抢走侧栏导航，仍可主动查看项目", async () => {
  const write = Promise.withResolvers<unknown>();
  mockClient.ensureProject.mockReturnValueOnce(write.promise);
  render(<PrimaryNavigationProvider><AssetNavigation />
    <TopicsWorkspace candidates={[candidate({card:filledCard()})]} sources={overview().sources} sort="predictedScore" />
  </PrimaryNavigationProvider>);
  const actions = within(screen.getByRole("region", {name: "升级为项目"}));
  fireEvent.click(actions.getByRole("button", {name: "升级为项目"}));
  expect(mockClient.ensureProject).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", {name: "素材中心"}));
  await screen.findByText("已停留在原页");
  await act(async () => write.resolve({ project: {id: "proj-99"} }));
  expect(actions.getByText("项目已创建")).toBeVisible();
  expect(mockRouter.push.mock.calls).toEqual([["/assets"]]);
  expect(mockRouter.refresh).not.toHaveBeenCalled();
  fireEvent.click(actions.getByRole("button", {name: "查看项目"}));
  await waitFor(() => expect(mockRouter.push.mock.calls).toEqual([["/assets"], ["/projects/proj-99"]]));
  expect(mockClient.ensureProject).toHaveBeenCalledOnce();
});

it("T-1502 先起草再点侧栏的回执不打开助手，手动补全沿用已保存的候选", async () => {
  const write = Promise.withResolvers<unknown>();
  mockClient.createCandidate.mockReturnValueOnce(write.promise);
  render(<PrimaryNavigationProvider><AssetNavigation /><IdeaDraftForm /></PrimaryNavigationProvider>);
  fireEvent.change(screen.getByLabelText("一句话起选题"), {target: {value: "创作主题"}});
  fireEvent.click(screen.getByText("编导起草"));
  fireEvent.click(screen.getByRole("button", {name: "素材中心"}));
  await screen.findByText("已停留在原页");
  await act(async () => write.resolve({id: "cand-saved"}));
  expect(localPush).not.toHaveBeenCalled();
  expect(mockRouter.push.mock.calls).toEqual([["/assets"]]);
  expect(mockRouter.refresh).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", {name: "继续补全"}));
  expect(localPush).toHaveBeenCalledOnce();
  expect(localPush.mock.calls[0]![2]).toContain("selId=cand-saved");
  expect(mockClient.createCandidate).toHaveBeenCalledOnce();
  expect(mockClient.createAITask).not.toHaveBeenCalled();
});

it.each(["回执后切组", "切组中回执", "切回后回执"])("T-1502 切组不可在新范围补全上一组选题，切回后保留入口，%s", async timing => {
  const prior = localStorage.getItem("creatoros:current-group");
  function switchGroup(group: string | null) {
    act(() => {
      if (group) localStorage.setItem("creatoros:current-group", group);
      else localStorage.removeItem("creatoros:current-group");
      window.dispatchEvent(new Event("creatoros:accounts-changed"));
    });
  }
  try {
    const write = Promise.withResolvers<unknown>();
    mockClient.createCandidate.mockReturnValueOnce(write.promise);
    render(<PrimaryNavigationProvider><AssetNavigation /><IdeaDraftForm /></PrimaryNavigationProvider>);
    fireEvent.change(screen.getByLabelText("一句话起选题"), {target: {value: "原组选题"}});
    fireEvent.click(screen.getByText("编导起草"));
    const complete = () => act(async () => write.resolve({id: "cand-prior"}));
    if (timing === "回执后切组") {
      fireEvent.click(screen.getByRole("button", {name: "素材中心"}));
      await complete();
      expect(screen.getByText("继续补全")).toBeVisible();
    }
    switchGroup("group-b");
    if (timing === "切组中回执") await complete();
    expect(screen.queryByText("继续补全")).toBeNull();
    expect(screen.getByLabelText("一句话起选题")).toHaveValue("");
    expect(within(screen.getByTestId("idea-draft-form")).getByRole("button")).toBeDisabled();
    switchGroup(prior);
    if (timing === "切回后回执") await complete();
    expect(localPush).not.toHaveBeenCalled();
    expect(screen.queryByText("继续补全")).toBeEnabled();
    expect(mockClient.createCandidate).toHaveBeenCalledOnce();
  } finally {
    switchGroup(prior);
  }
});

describe("topics view (pure render, deterministic)", () => {
  it("renders the workflow, shared selection and AI band, with NO funnel", () => {
    render(
      <TopicsView
        viewModel={{
          candidates: [candidate({ card: filledCard() })],
          overview: overview(),
          sort: "predictedScore",
          pendingReview: null,
        }}
      />,
    );
    // T-1074：退役九宫格工作区，保留普通四依据与候选池。
    expect(screen.queryByTestId("audience-task-workspace")).not.toBeInTheDocument();
    expect(screen.queryByText(/九宫格/)).not.toBeInTheDocument();
    // three-column body
    expect(screen.getByTestId("topics-three-column")).toBeInTheDocument();
    expect(screen.getByTestId("topics-sources")).toBeInTheDocument();
    expect(screen.getByTestId("topics-detail")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("topics-prepare-toggle"));
    // AI band: 4 出题深链(T-060① 弹窗退役 → Copilot 预填)+ 当前依据 panel
    expect(
      within(screen.getByTestId("topics-generate-actions")).getAllByRole(
        "link",
      ),
    ).toHaveLength(4);
    const basis = screen.getByTestId("topics-basis-panel");
    expect(within(basis).getByText("AI 工程 / 应用落地")).toBeInTheDocument();
    // 7 source rows
    expect(screen.getAllByTestId("topics-source-row")).toHaveLength(7);
    // [T-242] 漏斗已移除:即便 VM 带 funnel 数据也不渲染(候选池 C 位,反向断言)。
    expect(screen.queryByTestId("topics-funnel")).not.toBeInTheDocument();
    expect(screen.queryAllByTestId("funnel-stage")).toHaveLength(0);
    // T-482：旧「信号源」弹窗从选题中心退役，统一进入内容雷达。
    expect(screen.queryByTestId("signal-sources-trigger")).not.toBeInTheDocument();
    expect(screen.getByTestId("content-radar-link")).toHaveAttribute(
      "href",
      "/intelligence",
    );
  });

  it("hides dropped candidates from the pool board", () => {
    render(
      <TopicsView
        viewModel={{
          candidates: [
            candidate({ id: "cand-1", status: "pool" }),
            candidate({ id: "cand-2", status: "dropped", title: "已丢" }),
          ],
          overview: overview(),
          sort: "predictedScore",
          pendingReview: null,
        }}
      />,
    );
    expect(screen.getAllByTestId("candidate-card")).toHaveLength(1);
  });

  it("surfaces the 4 score chips, rendering 「—」 for null metrics (never fabricated)", () => {
    render(
      <TopicsView
        viewModel={{
          candidates: [candidate()],
          overview: overview(),
          sort: "predictedScore",
          pendingReview: null,
        }}
      />,
    );
    const card = screen.getByTestId("candidate-card");
    expect(within(card).getByText("定位契合")).toBeInTheDocument();
    expect(within(card).getByText("受众痛感")).toBeInTheDocument();
    expect(within(card).getByText("素材充足")).toBeInTheDocument();
    expect(within(card).getByText("制作难度")).toBeInTheDocument();
    // null 指标 → 「—」 (3 of them: 受众痛感/素材充足/制作难度)
    expect(within(card).getAllByText("—")).toHaveLength(3);
  });

  it("[T-482] 内容雷达候选卡和详情都提供可点击的原视频链接", () => {
    render(
      <TopicsView
        viewModel={{
          candidates: [
            candidate({
              source: "benchmark",
              card: {
                ...filledCard(),
                sourceReferences: [
                  {
                    kind: "original_video",
                    platform: "douyin",
                    label: "原视频",
                    url: "https://www.douyin.com/video/7350000000000000000",
                    intelligenceItemId: "item-1",
                  },
                ],
              },
            }),
          ],
          overview: overview(),
          sort: "predictedScore",
          pendingReview: null,
        }}
      />,
    );

    const cardLink = within(screen.getByTestId("candidate-card")).getByRole(
      "link",
      { name: /原视频/ },
    );
    expect(cardLink).toHaveAttribute(
      "href",
      "https://www.douyin.com/video/7350000000000000000",
    );
    expect(cardLink).toHaveAttribute("target", "_blank");

    const detailLink = within(screen.getByTestId("topics-detail")).getByRole(
      "link",
      { name: /原视频/ },
    );
    expect(detailLink).toHaveAttribute(
      "href",
      "https://www.douyin.com/video/7350000000000000000",
    );
  });

  it("shows the empty-card CTA in the detail panel when the selected candidate has no card", () => {
    render(
      <TopicsView
        viewModel={{
          candidates: [candidate()], // empty card
          overview: overview(),
          sort: "predictedScore",
          pendingReview: null,
        }}
      />,
    );
    expect(screen.getByTestId("detail-empty-card")).toBeInTheDocument();
  });
});

describe("topics three-column selection", () => {
  it("候选与核对升级区域使用可收缩的两列，不以内容最小宽度挤出主区", () => {
    render(<main data-page="topics" className={topicStyles.page}>
      <TopicsWorkspace candidates={[candidate({ title: "超长选题".repeat(40), card: filledCard() })]} sources={overview().sources} sort="predictedScore" />
    </main>);
    const workspace = screen.getByTestId("topics-three-column");
    expect(workspace.children).toHaveLength(2);
    expect(getComputedStyle(workspace).gridTemplateColumns).toBe("minmax(0,.9fr) minmax(0,1.1fr)");
    expect(screen.getByTestId("topics-detail")).toHaveTextContent("核对选题");
    expect(screen.getByTestId("topics-detail")).toHaveTextContent("升级为项目");
  });

  it("clicking a candidate selects it and drives the right detail column", () => {
    render(
      <TopicsWorkspace
        candidates={[
          candidate({ id: "cand-1", title: "第一条", card: filledCard() }),
          candidate({
            id: "cand-2",
            title: "第二条",
            card: { ...filledCard(), oneLiner: "第二条的一句话" },
          }),
        ]}
        sources={overview().sources}
        sort="predictedScore"
      />,
    );
    // default selection is the first card-bearing candidate → detail shows its oneLiner
    const detail = screen.getByTestId("topics-detail");
    expect(within(detail).getByText("一句话选题")).toBeInTheDocument();
    // click the 2nd candidate → detail switches
    fireEvent.click(
      screen.getByText("第二条").closest("[data-testid='candidate-card']")!,
    );
    expect(within(detail).getByText("第二条的一句话")).toBeInTheDocument();
  });
});

describe("topics islands (needs-backend wiring)", () => {
  it("新建选题卡 → client.createCandidate(source:'idea') then router.refresh", async () => {
    render(<CreateCandidateForm />);
    // open the 手动详填 form first (A1 把主 CTA 让给「编导起草」,12 字段表单降级成手动详填)
    fireEvent.click(screen.getByText("手动详填"));
    fireEvent.change(screen.getByLabelText("选题标题"), {
      target: { value: "新选题" },
    });
    fireEvent.submit(screen.getByTestId("create-candidate-form"));
    await waitFor(() =>
      expect(mockClient.createCandidate).toHaveBeenCalledTimes(1),
    );
    const arg = mockClient.createCandidate.mock.calls[0]![0] as {
      body: { source: string; title: string };
    };
    expect(arg.body).toMatchObject({ source: "idea", title: "新选题" });
    expect(mockRouter.refresh).toHaveBeenCalled();
  });

  it("新建选题卡·评分/可行性 → patchCandidate 带上数字评分 + 难度枚举(越界不收)", async () => {
    mockClient.createCandidate.mockResolvedValueOnce({ id: "cand-scored" });
    render(<CreateCandidateForm />);
    fireEvent.click(screen.getByText("手动详填"));
    fireEvent.change(screen.getByLabelText("选题标题"), {
      target: { value: "带评分的选题" },
    });
    fireEvent.change(screen.getByLabelText("受众痛感评分"), {
      target: { value: "88" },
    });
    // 越界值应被丢弃(不 patch)。
    fireEvent.change(screen.getByLabelText("素材充足评分"), {
      target: { value: "120" },
    });
    fireEvent.change(screen.getByLabelText("制作难度"), {
      target: { value: "mid" },
    });
    fireEvent.submit(screen.getByTestId("create-candidate-form"));
    await waitFor(() =>
      expect(mockClient.patchCandidate).toHaveBeenCalledTimes(1),
    );
    const patchArg = mockClient.patchCandidate.mock.calls[0]![0] as {
      body: { card: Record<string, unknown> };
    };
    expect(patchArg.body.card).toMatchObject({
      audiencePainScore: 88,
      productionDifficulty: "mid",
    });
    // 越界的 materialScore 不应出现在 card 里。
    expect(patchArg.body.card).not.toHaveProperty("materialScore");
  });

  it("[T-103c] 编导起草(IdeaDraftForm)→ createCandidate(idea) 再打开 Copilot 深链(topic.enrich, 不再后台轮询)", async () => {
    mockClient.createCandidate.mockResolvedValueOnce({ id: "cand-new" });
    render(<IdeaDraftForm />);
    fireEvent.change(screen.getByLabelText("一句话起选题"), {
      target: { value: "副业避坑指南" },
    });
    fireEvent.click(screen.getByText("编导起草"));
    // 第一步:建裸卡(title=这句话, source=idea)
    await waitFor(() =>
      expect(mockClient.createCandidate).toHaveBeenCalledTimes(1),
    );
    const cArg = mockClient.createCandidate.mock.calls[0]![0] as {
      body: { title: string; source: string };
    };
    expect(cArg.body).toMatchObject({ title: "副业避坑指南", source: "idea" });
    // 第二步:打开 Copilot 深链(surface=topics, fn=topic.enrich, selection=刚建的候选)—— 补全进对话,
    // 不再后台 createAITask 轮询。
    await waitFor(() => expect(localPush).toHaveBeenCalledTimes(1));
    expect(mockRouter.push).not.toHaveBeenCalled();
    const href = localPush.mock.calls[0]![2] as string;
    expect(href).toContain("copilot=open");
    expect(href).toContain("surface=topics");
    expect(href).toContain("fn=topic.enrich");
    expect(href).toContain("selKind=candidate");
    expect(href).toContain("selId=cand-new");
    expect(href).toContain("prefill=");
    // 编导起草不再直接起后台任务 —— 补全全部走对话确认门。
    expect(mockClient.createAITask).not.toHaveBeenCalled();
  });

  it("升级为项目 → client.ensureProject then push to /projects/:id（准备在项目中继续）", async () => {
    render(<TopicsWorkspace candidates={[candidate({card:filledCard()})]} sources={overview().sources} sort="predictedScore" />);
    fireEvent.click(within(screen.getByRole("region", {name:"升级为项目"})).getByRole("button", {name:"升级为项目"}));
    await waitFor(() =>
      expect(mockClient.ensureProject).toHaveBeenCalledTimes(1),
    );
    expect(mockRouter.push).toHaveBeenCalledWith("/projects/proj-99");
  });

  it("[T-216] 丢弃 → 弹窗填原因 → client.patchCandidate{status:'dropped',dropReason} then router.refresh", async () => {
    render(<CandidateCard candidate={candidate()} />);
    // 点「丢弃」先开弹窗(不立即 patch)。
    fireEvent.click(screen.getByText("丢弃"));
    expect(mockClient.patchCandidate).not.toHaveBeenCalled();
    // 填一句原因,确认丢弃。
    fireEvent.change(screen.getByTestId("drop-reason-input"), {
      target: { value: "太理论了没人看" },
    });
    fireEvent.click(screen.getByText("确认丢弃"));
    await waitFor(() =>
      expect(mockClient.patchCandidate).toHaveBeenCalledTimes(1),
    );
    const arg = mockClient.patchCandidate.mock.calls[0]![0] as {
      body: { status: string; dropReason?: string };
    };
    expect(arg.body.status).toBe("dropped");
    expect(arg.body.dropReason).toBe("太理论了没人看");
    expect(mockRouter.refresh).toHaveBeenCalled();
  });

  it("[T-216] 留空原因直接确认丢弃 → 只带 status,不带 dropReason", async () => {
    render(<CandidateCard candidate={candidate()} />);
    fireEvent.click(screen.getByText("丢弃"));
    fireEvent.click(screen.getByText("确认丢弃"));
    await waitFor(() =>
      expect(mockClient.patchCandidate).toHaveBeenCalledTimes(1),
    );
    const arg = mockClient.patchCandidate.mock.calls[0]![0] as {
      body: { status: string; dropReason?: string };
    };
    expect(arg.body.status).toBe("dropped");
    expect(arg.body).not.toHaveProperty("dropReason");
  });

  it("选题只选方案：详情不再提供补全选题卡，只保留唯一的升级为项目", () => {
    render(
      <TopicsWorkspace
        candidates={[candidate({card:filledCard()})]}
        sources={overview().sources}
        sort="guardrail"
        sourceFilter="idea"
      />,
    );
    expect(screen.queryByTestId("enrich-button")).toBeNull();
    const actions=screen.getByRole("region",{name:"升级为项目"});
    expect(within(actions).getAllByRole("button")).toHaveLength(1);
    expect(within(actions).getByText(/准备进度、补充来源和候选采纳在项目页处理/)).toBeVisible();
    expect(mockClient.createAITask).not.toHaveBeenCalled();
  });

  it("排序控制 → navigates /topics?sort=<key> (re-issues the sorted list)", () => {
    render(<CandidateSortControl sort="predictedScore" />);
    fireEvent.change(screen.getByTestId("candidate-sort-control"), {
      target: { value: "demandCount" },
    });
    expect(mockRouter.push).toHaveBeenCalledWith("/topics?sort=demandCount");
  });

  it("[T-060①] 基于定位出题 → Copilot 深链预填(不再 createAITask 弹窗)", () => {
    render(<TopicGenerateBand basis={overview().basis} />);
    const link = screen.getByTestId("topics-generate-positioning");
    const href = link.getAttribute("href") ?? "";
    expect(href).toContain("copilot=open");
    expect(href).toContain("surface=topics");
    expect(href).toContain("fn=topic.generate");
    expect(href).toContain("prefill=");
    // 任何出题动作都不直接起任务 —— 全部进对话由确认门物化。
    expect(mockClient.createAITask).not.toHaveBeenCalled();
  });

  it("[T-060①] 弹窗任务流退役:无待审阅 pill、无审阅弹窗", () => {
    render(
      <TopicGenerateBand
        basis={overview().basis}
        pendingReview={{ taskId: "task-x", basis: "trend", count: 2 }}
      />,
    );
    expect(screen.queryByTestId("topics-pending-review")).toBeNull();
    expect(screen.queryByTestId("topics-review-list")).toBeNull();
    expect(mockClient.createAITask).not.toHaveBeenCalled();
  });

  it("候选卡操作区仅保留丢弃，标题仍可查看选题", () => {
    render(<CandidateCard candidate={candidate()} />);
    const card = screen.getByTestId("candidate-card");
    const actions = card.querySelector('[data-slot="candidate-actions"]')!;
    expect(within(actions as HTMLElement).getAllByRole("button")).toHaveLength(1);
    expect(within(actions as HTMLElement).getByRole("button", { name: "丢弃" })).toBeEnabled();
    expect(within(card).getByRole("button", { name: /^查看选题：/ })).toBeEnabled();
    expect(within(card).queryByText("查看选题卡")).toBeNull();
    expect(within(card).queryByTestId("enrich-button")).toBeNull();
    expect(within(card).queryByText("立项为 Project")).toBeNull();
  });
});

describe("[T-244] 来源行 → 候选池过滤器", () => {
  // 可映射到 candidates.source 枚举的两行(行业热点→trend / 手动灵感→idea)是真过滤器;
  // 其余 5 行(评论/咨询/知识库/历史爆款/复盘)映射不了,保持纯展示(绝不做假过滤)。
  function pool() {
    return [
      candidate({ id: "cand-idea", source: "idea", title: "灵感候选" }),
      candidate({ id: "cand-trend", source: "trend", title: "热点候选" }),
    ];
  }

  it("7 行仍全渲染:2 行是真筛选按钮,其余 5 行明确标为仅统计", () => {
    render(
      <TopicsWorkspace
        candidates={pool()}
        sources={overview().sources}
        sort="predictedScore"
      />,
    );
    const rows = screen.getAllByTestId("topics-source-row");
    expect(rows).toHaveLength(7);
    const buttons = rows.filter((r) => r.tagName === "BUTTON");
    expect(buttons.map((b) => b.getAttribute("data-source-filter"))).toEqual([
      "trend",
      "idea",
    ]);
    // 不可映射的 5 行不是按钮(无 onClick 语义,T-051 去假可点样式继续适用)。
    expect(rows.filter((r) => r.tagName === "LI")).toHaveLength(5);
    for (const row of rows.filter((r) => r.tagName === "LI")) {
      expect(row).toHaveAttribute("data-filter-availability", "summary-only");
      expect(row.textContent).toContain("仅统计");
      expect(row).toHaveAttribute("title");
    }
  });

  it("点「手动灵感」→ URL 导航 ?source=idea(保留 sort)", () => {
    render(
      <TopicsWorkspace
        candidates={pool()}
        sources={overview().sources}
        sort="demandCount"
      />,
    );
    fireEvent.click(screen.getByTestId("topics-source-toggle"));
    fireEvent.click(screen.getByRole("button", { name: "按手动灵感过滤候选池" }));
    expect(mockRouter.push).toHaveBeenCalledWith(
      "/topics?sort=demandCount&source=idea",
    );
  });

  it("再点当前激活来源 → 清除过滤(URL 去掉 ?source=),行带 aria-pressed 高亮 + 候选池提示", () => {
    render(
      <TopicsWorkspace
        candidates={pool().filter((c) => c.source === "idea")}
        allCandidates={pool()}
        sources={overview().sources}
        sort="predictedScore"
        sourceFilter="idea"
      />,
    );
    // 过滤态提示在候选池标题旁。
    expect(screen.getByTestId("pool-source-filter-hint").textContent).toContain(
      "手动灵感",
    );
    fireEvent.click(screen.getByRole("button", { name: "清除来源筛选" }));
    expect(mockRouter.push).toHaveBeenCalledWith("/topics?sort=predictedScore");
    mockRouter.push.mockClear();
    fireEvent.click(screen.getByTestId("topics-source-toggle"));
    const active = screen.getByRole("button", { name: "取消按手动灵感过滤" });
    expect(active).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(active);
    expect(mockRouter.push).toHaveBeenCalledWith("/topics?sort=predictedScore");
  });

  it("可筛选来源显示候选池真实数量,不拿信号统计冒充筛选结果数", () => {
    render(
      <TopicsWorkspace
        candidates={pool()}
        sources={overview({
          sources: overview().sources.map((s) =>
            s.key === "idea" ? { ...s, count: 99 } : s,
          ),
        }).sources}
        sort="predictedScore"
      />,
    );
    fireEvent.click(screen.getByTestId("topics-source-toggle"));
    expect(
      screen.getByRole("button", { name: "按手动灵感过滤候选池" }).textContent,
    ).toContain("1");
    expect(
      screen.getByRole("button", { name: "按手动灵感过滤候选池" }).textContent,
    ).not.toContain("99");
  });

  it("池里没有该来源的候选 → 来源行禁用(点了不导航)", () => {
    // 只有 idea 候选 → trend 行禁用。
    render(
      <TopicsWorkspace
        candidates={[candidate({ source: "idea" })]}
        sources={overview().sources}
        sort="predictedScore"
      />,
    );
    fireEvent.click(screen.getByTestId("topics-source-toggle"));
    const trendRow = screen.getByRole("button", { name: "按行业热点过滤候选池" });
    expect(trendRow).toBeDisabled();
    fireEvent.click(trendRow);
    expect(mockRouter.push).not.toHaveBeenCalled();
  });

  it("排序切换保留当前来源过滤(?sort= 与 ?source= 互不冲掉)", () => {
    render(<CandidateSortControl sort="predictedScore" sourceFilter="idea" />);
    fireEvent.change(screen.getByTestId("candidate-sort-control"), {
      target: { value: "demandCount" },
    });
    expect(mockRouter.push).toHaveBeenCalledWith(
      "/topics?sort=demandCount&source=idea",
    );
  });

  function readClient(candidates: CandidateResource[]) {
    const listCandidates = vi.fn(
      (i: {
        query?: {
          source?: string;
          sort?: string;
          createdAfter?: string;
        };
      }): Promise<unknown> => {
        const src = i.query?.source;
        let rows = src
          ? candidates.filter((c) => c.source === src)
          : candidates;
        if (i.query?.createdAfter) {
          rows = rows.filter((c) => c.createdAt >= i.query!.createdAfter!);
        }
        return Promise.resolve(rows);
      },
    );
    const client = {
      listCandidates,
      overviewTopics: () => Promise.resolve(overview()),
      listBenchmarkSources: () => Promise.resolve([]),
      listTrendSources: () => Promise.resolve([]),
      listScheduledJobs: () => Promise.resolve([]),
      getPositioningCenter: () => Promise.resolve({ keywords: [] }),
    } as unknown as TopicsReadClient;
    return { client, listCandidates };
  }

  it("合法 ?source= → 服务端读侧多发一次带 source 的 candidates.list,池子只渲染该来源", async () => {
    const { client, listCandidates } = readClient(pool());
    render(await TopicsPage({ sort: "predictedScore", source: "idea", client }));
    expect(listCandidates).toHaveBeenCalledTimes(3);
    const todayRead = listCandidates.mock.calls[1]![0] as {
      query: { sort?: string; createdAfter?: string; status?: string };
    };
    expect(todayRead.query.sort).toBe("createdAt");
    expect(todayRead.query.createdAfter).toMatch(/T\d{2}:00:00\.000Z$/);
    expect(todayRead.query.status).toBe("pool");
    const sourceRead = listCandidates.mock.calls[2]![0] as {
      query: { source?: string; sort?: string; status?: string };
    };
    expect(sourceRead.query.source).toBe("idea");
    expect(sourceRead.query.sort).toBe("predictedScore");
    expect(sourceRead.query.status).toBe("pool");
    // 候选池只剩 idea 来源那条;trend 候选被服务端过滤掉。
    expect(screen.getAllByTestId("candidate-card")).toHaveLength(1);
    expect(screen.getByTestId("pool-source-filter-hint")).toBeInTheDocument();
  });

  it("白名单挡非法 ?source=:静默回全部(不透传、不发第二次过滤读)", async () => {
    const { client, listCandidates } = readClient(pool());
    render(
      await TopicsPage({
        sort: "predictedScore",
        source: "__evil__",
        client,
      }),
    );
    expect(listCandidates).toHaveBeenCalledTimes(2);
    const only = listCandidates.mock.calls[0]![0] as {
      query: { source?: string; status?: string };
    };
    expect(only.query.source).toBeUndefined();
    expect(only.query.status).toBe("pool");
    expect(screen.queryByTestId("pool-source-filter-hint")).toBeNull();
    expect(screen.getAllByTestId("candidate-card")).toHaveLength(2);
  });
});


describe("选题操作步骤布局",()=>{
  it("零搜索结果清除详情和立项动作，清空搜索后恢复合法选择",()=>{
    render(<TopicsWorkspace candidates={[candidate({id:"first",title:"第一条",card:filledCard()}),candidate({id:"second",title:"第二条",card:{...filledCard(),oneLiner:"第二条正文"}})]} sources={overview().sources} sort="predictedScore"/>);
    fireEvent.click(screen.getByRole("button",{name:"查看选题：第二条"}));
    fireEvent.change(screen.getByRole("textbox",{name:"搜索候选"}),{target:{value:"不存在的检索词"}});
    expect(screen.getByTestId("candidate-empty-state")).toHaveTextContent("没有匹配");
    expect(screen.getByTestId("detail-no-selection")).toBeVisible();
    expect(within(screen.getByRole("region",{name:"升级为项目"})).queryByRole("button")).toBeNull();
    expect(mockClient.ensureProject).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole("textbox",{name:"搜索候选"}),{target:{value:""}});
    expect(within(screen.getByTestId("topics-detail")).getByText("第二条正文")).toBeVisible();
  });
  it("搜索仅匹配其他候选时，详情和立项使用可见ID，来源刷新不能保留隐藏项",async()=>{
    const first=candidate({id:"first",title:"第一条",card:filledCard()}),second=candidate({id:"second",title:"第二条",card:{...filledCard(),oneLiner:"第二条正文"}});
    const view=render(<TopicsWorkspace candidates={[first,second]} sources={overview().sources} sort="predictedScore"/>);
    fireEvent.click(screen.getByRole("button",{name:"查看选题：第二条"}));
    fireEvent.change(screen.getByRole("textbox",{name:"搜索候选"}),{target:{value:"第一条"}});
    expect(screen.getByRole("button",{name:"查看选题：第一条"})).toHaveAttribute("aria-pressed","true");
    fireEvent.click(within(screen.getByRole("region",{name:"升级为项目"})).getByRole("button"));
    await waitFor(()=>expect(mockClient.ensureProject).toHaveBeenCalledWith(expect.objectContaining({body:expect.objectContaining({candidateId:"first"})})));
    view.rerender(<TopicsWorkspace candidates={[second]} sources={overview().sources} sort="predictedScore" sourceFilter="idea"/>);
    expect(screen.getByTestId("detail-no-selection")).toBeVisible();
  });
  it("新增入口集中在第一步，挑选、核对和立项保留独立目标",()=>{
    render(<TopicsView viewModel={{candidates:[candidate({card:filledCard()})],overview:overview(),sort:"predictedScore",pendingReview:null}}/>);
    const nav=screen.getByRole("navigation",{name:"选题操作步骤"});
    expect(within(nav).getAllByRole("link").map(link=>link.getAttribute("href"))).toEqual(["#topics-prepare","#topics-pick","#topics-review","#topics-create"]);
    const prepare=screen.getByTestId("topics-prepare-toggle").parentElement!;
    expect(prepare).not.toHaveAttribute("open");
    fireEvent.click(screen.getByTestId("topics-prepare-toggle"));
    expect(within(prepare).getByRole("textbox",{name:"一句话起选题"})).toBeVisible();
    expect(within(prepare).getByRole("button",{name:"手动详填"})).toBeVisible();
    expect(within(prepare).getAllByRole("link")).toHaveLength(4);
    expect(screen.getByRole("heading",{name:"02 挑选候选"})).toBeVisible();
    expect(screen.getByRole("heading",{name:"03 核对选题"})).toBeVisible();
    expect(within(screen.getByRole("region",{name:"升级为项目"})).getByRole("button",{name:"升级为项目"})).toBeEnabled();
    expect(mockClient.createCandidate).not.toHaveBeenCalled();
    expect(mockClient.ensureProject).not.toHaveBeenCalled();
  });
  it("标题按钮可选择候选，详情和立项动作使用相同候选ID",async()=>{
    render(<TopicsWorkspace candidates={[candidate({id:"first",title:"第一条",card:filledCard()}),candidate({id:"second",title:"第二条",card:{...filledCard(),oneLiner:"第二条正文"}})]} sources={overview().sources} sort="predictedScore"/>);
    const second=screen.getByRole("button",{name:"查看选题：第二条"});
    fireEvent.click(second);
    expect(second).toHaveAttribute("aria-pressed","true");
    expect(within(screen.getByTestId("topics-detail")).getByText("第二条正文")).toBeVisible();
    fireEvent.click(within(screen.getByRole("region",{name:"升级为项目"})).getByRole("button",{name:"升级为项目"}));
    await waitFor(()=>expect(mockClient.ensureProject).toHaveBeenCalledWith(expect.objectContaining({body:expect.objectContaining({source:"topic",candidateId:"second"})})));
  });
});

describe("补充选题展开面板",()=>{
  it("四种AI依据有独立说明，保留原深链与预填，打开不会创建任务",()=>{
    render(<TopicGenerateBand basis={overview().basis}/>);
    expect(screen.getByRole("heading",{name:"让 AI 帮我找选题"})).toBeVisible();
    for(const [basis,label] of [["positioning","基于定位出题"],["comments","基于评论问题"],["knowledge","基于知识库出题"],["trend","基于热点出题"]]){
      const link=screen.getByRole("link",{name:label});
      expect(link).toHaveAttribute("data-basis",basis);
      expect(link).toHaveAccessibleDescription();
      const url=new URL(link.getAttribute("href")!,"http://localhost/topics");
      expect(url.searchParams.get("fn")).toBe("topic.generate");
      expect(url.searchParams.get("prefill")).toBeTruthy();
    }
    expect(screen.getByRole("group",{name:"当前依据"})).toHaveTextContent("AI 工程 / 应用落地");
    expect(mockClient.createAITask).not.toHaveBeenCalled();
    expect(mockClient.createCandidate).not.toHaveBeenCalled();
  });
  it("自己补充区域有可见标签与保存提示，空输入禁用，收起不丢未提交内容",()=>{
    render(<TopicsView viewModel={{candidates:[candidate({card:filledCard()})],overview:overview(),sort:"predictedScore",pendingReview:null}}/>);
    fireEvent.click(screen.getByTestId("topics-prepare-toggle"));
    const entry=screen.getByRole("region",{name:"我已有想法"});
    const input=within(entry).getByLabelText("一句话起选题");
    expect(within(entry).getByText("一句话起选题",{selector:"label"})).toBeVisible();
    expect(input).toHaveAccessibleDescription("点击后先存为候选，再进入对话补全。");
    expect(within(entry).getByRole("button",{name:"编导起草"})).toBeDisabled();
    fireEvent.change(input,{target:{value:"一个未提交的想法"}});
    fireEvent.click(screen.getByTestId("topics-prepare-toggle"));
    fireEvent.click(screen.getByTestId("topics-prepare-toggle"));
    expect(input).toHaveValue("一个未提交的想法");
    expect(within(entry).getByRole("button",{name:"编导起草"})).toBeEnabled();
    expect(within(entry).getByRole("button",{name:"手动详填"})).toBeVisible();
    expect(mockClient.createCandidate).not.toHaveBeenCalled();
  });
});

describe("选题来源中文标签", () => {
  it.each([
    ["trend", "推荐"], ["benchmark", "对标"], ["demand", "需求"],
    ["idea", "灵感"], ["favorites", "收藏"], ["future_source", "未知来源"],
    ["constructor", "未知来源"], ["", "未知来源"],
  ])("%s 显示 %s", (source, label) => {
    render(<CandidateCard candidate={candidate({ source: source as CandidateResource["source"] })} />);
    const card = screen.getByTestId("candidate-card");
    expect(within(card).getByText(label)).toBeInTheDocument();
    if (source) expect(within(card).queryByText(source, { exact: true })).not.toBeInTheDocument();
  });
  it("保留已有的明确来源名称", () => {
    render(<CandidateCard candidate={candidate({source: "favorites"})} sourceLabel="收藏夹：创作参考" />);
    expect(screen.getByText("收藏夹：创作参考")).toBeInTheDocument();
  });
});
