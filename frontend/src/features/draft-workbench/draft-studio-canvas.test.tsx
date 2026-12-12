import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ProjectPreparationResource } from "@creatoros/contract";

const openChatMock = vi.fn();
const startMock = vi.fn(async () => undefined);
const controlMock = vi.fn(async () => undefined);
const provideMock = vi.fn(async () => undefined);
const reloadMock = vi.fn(async () => undefined);
let preparationState: {
  projectId: string;
  scopeKey: string;
  preparation: ProjectPreparationResource | null;
  error: string | null;
  busy: boolean;
  reload: typeof reloadMock;
  start: typeof startMock;
  control: typeof controlMock;
  provide: typeof provideMock;
  accept: ReturnType<typeof vi.fn>;
} | null = null;

vi.mock("./draft-chat-request", () => ({
  useDraftChatRequest: () => ({
    openChat: openChatMock,
    flushSave: vi.fn(async () => undefined),
  }),
}));

vi.mock("./project-preparation-context", () => ({
  useProjectPreparation: () => preparationState,
}));

import { DraftStudioCanvas } from "./draft-studio-canvas";

afterEach(() => {
  cleanup();
  openChatMock.mockReset();
  startMock.mockReset();
  controlMock.mockReset();
  provideMock.mockReset();
  reloadMock.mockReset();
  preparationState = null;
});

function renderCanvas(overrides: Partial<React.ComponentProps<typeof DraftStudioCanvas>> = {}) {
  return render(
    <DraftStudioCanvas
      projectId="p-1"
      projectTitle="测试创作项目"
      origin="manual"
      briefSummary="给独立开发者 · 讲清如何用工作流省下 2 小时"
      isPublished={false}
      isEmptyScript={true}
      ammoCount={3}
      missingMaterialCount={0}
      hasThesis={false}
      reviewVerdict={null}
      reviewStale={false}
      pipelineSlot={<div data-testid="slot-pipeline">pipeline</div>}
      topicSlot={<div data-testid="slot-topic">topic</div>}
      materialsSlot={<div data-testid="slot-materials">materials</div>}
      scriptSlot={<div data-testid="slot-script">主脚本编辑区</div>}
      reviewToolsSlot={<div data-testid="slot-review">review</div>}
      workCreationSlot={<div data-testid="slot-work-creation">一键生成文章和图文</div>}
      publishSlot={<div data-testid="slot-publish">publish</div>}
      {...overrides}
    />,
  );
}

describe("DraftStudioCanvas — 极简白纸创作台", () => {
  it("首屏直达主脚本，四个工具面板默认收起且普通手动项目无来源准备横幅", () => {
    preparationState = {
      projectId: "p-1",
      scopeKey: "default",
      preparation: {
        projectId: "p-1",
        origin: "manual",
        registration: "not_registered",
        revision: 1,
        preparationTaskId: null,
        sourceReferences: [],
        steps: [],
        candidates: [],
        availableActions: [],
        lastError: null,
      } as unknown as ProjectPreparationResource,
      error: null,
      busy: false,
      reload: reloadMock,
      start: startMock,
      control: controlMock,
      provide: provideMock,
      accept: vi.fn(),
    };

    const { container } = renderCanvas();
    expect(screen.getByTestId("slot-script")).toBeVisible();
    expect(container.querySelector('[data-slot="studio-preparation-strip"]')).toBeNull();
    expect(container.querySelector('[data-slot="studio-panel-topic"]')).toHaveAttribute("hidden");
    expect(container.querySelector('[data-slot="studio-panel-materials"]')).toHaveAttribute("hidden");
    expect(container.querySelector('[data-slot="studio-panel-review"]')).toHaveAttribute("hidden");
    expect(container.querySelector('[data-slot="studio-panel-publish"]')).toHaveAttribute("hidden");
  });

  it("点击顶部面板触发器互斥展开，按 Escape 收起当前面板", () => {
    const { container } = renderCanvas();
    const topicTrigger = screen.getByTestId("studio-panel-trigger-topic");
    const materialsTrigger = screen.getByTestId("studio-panel-trigger-materials");

    fireEvent.click(topicTrigger);
    expect(container.querySelector('[data-slot="studio-panel-topic"]')).not.toHaveAttribute("hidden");
    expect(container.querySelector('[data-slot="studio-panel-materials"]')).toHaveAttribute("hidden");

    fireEvent.click(materialsTrigger);
    expect(container.querySelector('[data-slot="studio-panel-topic"]')).toHaveAttribute("hidden");
    expect(container.querySelector('[data-slot="studio-panel-materials"]')).not.toHaveAttribute("hidden");

    fireEvent.keyDown(window, { key: "Escape" });
    expect(container.querySelector('[data-slot="studio-panel-materials"]')).toHaveAttribute("hidden");
  });

  it("内容雷达转写空稿显示 3 步过渡卡，并支持手工补逐字稿与跳过直接手写", async () => {
    preparationState = {
      projectId: "p-1",
      scopeKey: "default",
      preparation: {
        projectId: "p-1",
        origin: "radar",
        registration: "registered",
        revision: 3,
        preparationTaskId: "task-prep-1",
        sourceReferences: [
          {
            id: "ref-1",
            sourceKey: "douyin:123",
            url: "https://v.douyin.com/abc",
            sourceDigest: "sha256:abc",
          },
        ],
        steps: [
          {
            name: "transcript",
            status: "waiting_user",
            revision: 2,
            availableActions: ["provide_transcript", "retry"],
            lastError: { message: "DouyinNotLoggedInError: 未登录" },
          },
          { name: "source_draft", status: "pending", revision: 1, availableActions: [], lastError: null },
          { name: "brief", status: "pending", revision: 1, availableActions: [], lastError: null },
        ],
        candidates: [],
        availableActions: ["pause"],
        lastError: null,
      } as unknown as ProjectPreparationResource,
      error: null,
      busy: false,
      reload: reloadMock,
      start: startMock,
      control: controlMock,
      provide: provideMock,
      accept: vi.fn(),
    };

    const { container } = renderCanvas({ origin: "radar", isEmptyScript: true });
    expect(container.querySelector('[data-slot="studio-radar-empty-guide"]')).not.toBeNull();
    expect(screen.getByText(/需要抖音登录态/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "手工补逐字稿" }));
    fireEvent.change(screen.getByLabelText("手工逐字稿内容"), {
      target: { value: "这是我粘贴的视频逐字稿正文" },
    });
    fireEvent.click(screen.getByRole("button", { name: "提交并继续拆解" }));

    await waitFor(() => {
      expect(provideMock).toHaveBeenCalledWith({
        inputMode: "paste",
        parentTaskId: "task-prep-1",
        referenceId: "ref-1",
        expectedSourceDigest: "sha256:abc",
        expectedStepRevision: 2,
        text: "这是我粘贴的视频逐字稿正文",
      });
    });

    fireEvent.click(screen.getByRole("button", { name: "直接手写主脚本 →" }));
    expect(container.querySelector('[data-slot="studio-radar-empty-guide"]')).toBeNull();
  });

  it("候选就绪时提供「去编导采纳」，底部快捷指令条直接发送给右侧编导", () => {
    preparationState = {
      projectId: "p-1",
      scopeKey: "default",
      preparation: {
        projectId: "p-1",
        origin: "radar",
        registration: "registered",
        revision: 4,
        preparationTaskId: "task-prep-1",
        sourceReferences: [{ id: "ref-1", sourceKey: "douyin:123", sourceDigest: "sha256:abc" }],
        steps: [
          { name: "transcript", status: "done", revision: 2, availableActions: [], lastError: null },
          { name: "source_draft", status: "candidate_ready", revision: 2, availableActions: [], lastError: null },
          { name: "brief", status: "done", revision: 2, availableActions: [], lastError: null },
        ],
        candidates: [{ id: "cand-1", status: "pending" }],
        availableActions: [],
        lastError: null,
      } as unknown as ProjectPreparationResource,
      error: null,
      busy: false,
      reload: reloadMock,
      start: startMock,
      control: controlMock,
      provide: provideMock,
      accept: vi.fn(),
    };

    renderCanvas({ origin: "radar", isEmptyScript: false });
    fireEvent.click(screen.getByRole("button", { name: "去编导采纳" }));
    expect(openChatMock).toHaveBeenCalledWith({ prefill: "", autoSend: false });

    const input = screen.getByLabelText("向编导发送创作指令");
    fireEvent.change(input, { target: { value: "帮我把开头改得更抓人" } });
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    expect(openChatMock).toHaveBeenCalledWith({
      prefill: "帮我把开头改得更抓人",
      autoSend: true,
    });
  });
});

it("资料、审阅和发布状态跟随各自的流式读取，正文先显示", async () => {
  const published = Promise.withResolvers<boolean>();
  const count = Promise.withResolvers<number>();
  const review = Promise.withResolvers<Awaited<NonNullable<React.ComponentProps<typeof DraftStudioCanvas>["reviewRead"]>>>();
  await act(async () => { renderCanvas({
    currentVersion: 1, scriptArtifactId: "a", publishedRead: published.promise,
    materialCountRead: count.promise, reviewRead: review.promise,
  }); });
  expect(screen.getByTestId("slot-script")).toBeVisible();
  expect(screen.getByTestId("studio-panel-trigger-publish")).toHaveTextContent("发布…");
  await act(async () => {
  published.resolve(true);
  count.resolve(14);
  review.resolve({scriptReview: {
    id:"review",projectId:"p-1",artifactId:"a",artifactVersion:3,verdict:"block",summary:"已完成",
    lintFindings:[],llmFindings:[],modelLabel:"测试模型",reviewedAt:"2026-12-08T00:00:00Z",
  }});
  });
  await waitFor(() => {
    expect(screen.getByTestId("studio-panel-trigger-publish")).toHaveTextContent("已发布");
    expect(screen.getByTestId("studio-panel-trigger-review")).toHaveTextContent("审阅已过期");
    expect(screen.getByTestId("studio-panel-trigger-materials")).toHaveTextContent("14");
  });
});
