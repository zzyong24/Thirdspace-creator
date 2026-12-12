import * as React from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// [T-268] 对话内整稿卡:script.draft 工具 dispatch 异步整稿(不再 inline 同步跑)后返回 { taskId }。
// 卡据 taskId 轮询 getTask → awaiting_confirmation 后 listTaskResults 拿候选整稿分段 → 「采纳写入
// 稿面」confirmTask(→ output_script append)→ **发 SCRIPT_WRITE 局部刷新信号**(不 router.refresh)。
//   - dispatch 失败态(error 非 null / 无 taskId)→ 卡渲诚实错误,不轮询。
//   - 轮询到 awaiting_confirmation → 渲整稿分段 + 采纳按钮。
//   - 点采纳 → confirmTask + emitScriptWrite(稿面编辑器局部刷新,不整页 refresh)。

// [T-273] 采纳后 emit(在稿面时当场刷新)+ router.refresh 兜底(在稿面外时服务端重读)。
const routerRefresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: routerRefresh, push: vi.fn(), replace: vi.fn() }),
}));

const getTask = vi.fn();
const listTaskResults = vi.fn();
const confirmTask = vi.fn(), getArtifact = vi.fn(), listArtifactVersions = vi.fn();

vi.mock("@/lib/contract-client", () => ({
  client: {
    getTask: (...a: unknown[]) => getTask(...a),
    listTaskResults: (...a: unknown[]) => listTaskResults(...a),
    confirmTask: (...a: unknown[]) => confirmTask(...a),
    getArtifact: (...a: unknown[]) => getArtifact(...a),
    listArtifactVersions: (...a: unknown[]) => listArtifactVersions(...a),
  },
}));

import { ChatScriptDraftCard } from "./chat-script-draft-card";
import { registerScriptTarget, SCRIPT_WRITE_EVENT } from "@/features/script/script-write-signal";
it("T-1073 历史成功整稿只恢复读取一次，立即显示已完成",async()=>{
 vi.useFakeTimers();
 getTask.mockResolvedValue({status:'succeeded'});
 const {act}=await import('@testing-library/react');
 render(<ChatScriptDraftCard taskId="completed-original" projectId="project" error={null}/>);
 await act(async()=>{await vi.advanceTimersByTimeAsync(360000);});
 expect(getTask).toHaveBeenCalledTimes(1);
 expect(document.querySelector('[data-slot="chat-script-done"]')).not.toBeNull();
 expect(document.querySelector('[data-slot="task-observation-paused"]')).toBeNull();
});

const CANDIDATE_SECTIONS = [
  { heading: "1. 开场(0-3s)", body: "口播:90% 的文档没人看完" },
  { heading: "2. 痛点", body: "口播:因为你没在前 3 秒给理由" },
  { heading: "3. CTA", body: "口播:关注我,下一条讲怎么写钩子" },
];

let unregister: (() => void) | undefined;
afterEach(() => { unregister?.(); unregister = undefined; cleanup(); });
function mountTarget(taskId: string, sections: typeof CANDIDATE_SECTIONS) {
  const editor = {projectId:"proj-1",scopeKey:"account:missing",artifactId:"a",versionId:"v1",generation:0,busy:false};
  unregister = registerScriptTarget(() => ({...editor}));
  confirmTask.mockResolvedValue({ id: taskId, status: "succeeded", projectId:"proj-1" });
  getArtifact.mockResolvedValue({id:"a",projectId:"proj-1",currentVersionId:"v2"});
  listArtifactVersions.mockResolvedValue([{id:"v2",artifactId:"a",aiTaskId:taskId,contentData:{sections}}]);
  return editor;
}
beforeEach(() => {
  vi.clearAllMocks();
  getTask.mockResolvedValue({ status: "awaiting_confirmation" });
  // script-runner recordCandidate 的 resultData 形状:{ body, summary, sections, hook, cta,
  // contentData:{ sections:[{heading,body}], hook, cta } }。卡优先取 contentData.sections。
  listTaskResults.mockResolvedValue([
    {
      artifactId:"a",
      resultData: {
        body: "# 分镜脚本",
        summary: "整稿草稿",
        validationStatus: "valid",
        validationErrors: [],
        canAdopt: true,
        contentData: { sections: CANDIDATE_SECTIONS, hook: "H", cta: "C" },
      },
    },
  ]);
  confirmTask.mockResolvedValue({ id: "task-draft-1", status: "succeeded" });
});

describe("ChatScriptDraftCard(对话内整稿卡,T-268 异步)", () => {
  it("dispatch 失败(error 非 null)→ 诚实错误态,不轮询", () => {
    render(
      <ChatScriptDraftCard
        taskId={null}
        projectId={null}
        error="整稿要落进具体项目的稿面 —— 请在项目稿面右栏让我写脚本。"
        pollIntervalMs={0}
      />,
    );
    expect(
      document.querySelector('[data-slot="chat-script-error"]')?.textContent,
    ).toContain("稿面");
    expect(getTask).not.toHaveBeenCalled();
  });

  it("轮询 awaiting_confirmation → 渲整稿分段候选 + 采纳按钮", async () => {
    render(
      <ChatScriptDraftCard
        taskId="task-draft-1"
        projectId="proj-1"
        error={null}
        pollIntervalMs={0}
      />,
    );
    await waitFor(() => {
      expect(
        document.querySelector('[data-slot="chat-script-review"]'),
      ).toBeTruthy();
    });
    const review = document.querySelector('[data-slot="chat-script-review"]')!;
    expect(review.textContent).toContain("开场");
    expect(review.textContent).toContain("痛点");
    expect(
      document.querySelector('[data-slot="chat-script-write"]'),
    ).toBeTruthy();
    expect(confirmTask).not.toHaveBeenCalled();
  });

  it("服务端判定单段候选可采纳时仍开放采纳，前端不硬编码段数或 CTA", async () => {
    listTaskResults.mockResolvedValueOnce([
      {
        resultData: {
          validationStatus: "valid",
          validationErrors: [],
          canAdopt: true,
          contentData: {
            sections: [{ heading: "独白", body: "当前 Skill 允许的一段式独白" }],
          },
        },
      },
    ]);

    render(
      <ChatScriptDraftCard
        taskId="task-one-segment"
        projectId="proj-1"
        error={null}
        pollIntervalMs={0}
      />,
    );

    expect(await screen.findByText("当前 Skill 允许的一段式独白")).toBeTruthy();
    expect(screen.getByText("采纳写入稿面")).toBeTruthy();
  });

  it("[T-727] 原文保真候选显示字符校验与有界预览，但采纳事件携带完整长稿", async () => {
    const sourceText = `${"原文段落。".repeat(1_000)}尾部唯一标记`;
    mountTarget("task-verbatim", [{heading:"",body:sourceText}]);
    listTaskResults.mockResolvedValueOnce([
      {
        artifactId:"a",
        resultData: {
          draftMode: "verbatim",
          sourceLength: sourceText.length,
          sourceSha256: "a".repeat(64),
          validationStatus: "valid",
          validationErrors: [],
          canAdopt: true,
          contentData: { sections: [{ heading: "", body: sourceText }] },
        },
      },
    ]);
    const onWrite = vi.fn();
    window.addEventListener(SCRIPT_WRITE_EVENT, onWrite);

    render(
      <ChatScriptDraftCard
        taskId="task-verbatim"
        projectId="proj-1"
        error={null}
        pollIntervalMs={0}
      />,
    );

    expect((await screen.findAllByText(/原文保真候选/)).length).toBeGreaterThan(0);
    expect(screen.getByText(new RegExp(`${sourceText.length} 字符`))).toBeTruthy();
    expect(screen.getByText(/未调用写稿模型/)).toBeTruthy();
    expect(document.querySelector('[data-slot="chat-script-review"]')?.textContent).not.toContain(
      "尾部唯一标记",
    );

    fireEvent.click(screen.getByText("采纳写入稿面"));
    await waitFor(() => expect(onWrite).toHaveBeenCalled());
    const event = onWrite.mock.calls[0]![0] as CustomEvent<{ html: string }>;
    expect(event.detail.html).toContain("尾部唯一标记");
    window.removeEventListener(SCRIPT_WRITE_EVENT, onWrite);
  });

  it("质量提醒不阻断已有整稿采纳", async () => {
    listTaskResults.mockResolvedValueOnce([
      {
        resultData: {
          validationStatus: "valid",
          validationErrors: [],
          qualityWarnings: ["模型因输出长度提前结束，建议采纳后检查结尾。"],
          canAdopt: true,
          contentData: { sections: CANDIDATE_SECTIONS },
        },
      },
    ]);

    render(
      <ChatScriptDraftCard
        taskId="task-partial"
        projectId="proj-1"
        error={null}
        pollIntervalMs={0}
      />,
    );

    expect(await screen.findByText(/建议采纳后检查结尾/)).toBeTruthy();
    expect(screen.getByText("采纳写入稿面")).toBeTruthy();
  });

  it("invalid 候选显示服务端人话原因并隐藏采纳按钮", async () => {
    listTaskResults.mockResolvedValueOnce([
      {
        resultData: {
          validationStatus: "invalid",
          validationErrors: [
            "当前写稿技能要求至少 6 段，本次只有 1 段，请重新生成。",
          ],
          canAdopt: false,
          contentData: {
            sections: [{ heading: "开场", body: "只有一段" }],
          },
        },
      },
    ]);

    render(
      <ChatScriptDraftCard
        taskId="task-invalid"
        projectId="proj-1"
        error={null}
        pollIntervalMs={0}
      />,
    );

    expect(
      await screen.findByText(
        "当前写稿技能要求至少 6 段，本次只有 1 段，请重新生成。",
      ),
    ).toBeTruthy();
    expect(
      document.querySelector('[data-slot="chat-script-write"]'),
    ).toBeNull();
    expect(confirmTask).not.toHaveBeenCalled();
  });

  it("旧候选缺少完整性三字段时 fail-closed，提示重新生成且不可采纳", async () => {
    listTaskResults.mockResolvedValueOnce([
      {
        resultData: {
          contentData: { sections: CANDIDATE_SECTIONS },
        },
      },
    ]);

    render(
      <ChatScriptDraftCard
        taskId="task-legacy"
        projectId="proj-1"
        error={null}
        pollIntervalMs={0}
      />,
    );

    expect(await screen.findByText(/旧候选缺少完整性校验/)).toBeTruthy();
    expect(
      document.querySelector('[data-slot="chat-script-write"]'),
    ).toBeNull();
  });

  it("点「采纳写入稿面」→ 核对后发 SCRIPT_WRITE 局部刷新信号", async () => {
    mountTarget("task-draft-1", CANDIDATE_SECTIONS);
    const onWrite = vi.fn();
    window.addEventListener(SCRIPT_WRITE_EVENT, onWrite);
    render(
      <ChatScriptDraftCard
        taskId="task-draft-1"
        projectId="proj-1"
        error={null}
        pollIntervalMs={0}
      />,
    );
    const adopt = await screen.findByText("采纳写入稿面");
    fireEvent.click(adopt);
    await waitFor(() => {
      expect(confirmTask).toHaveBeenCalledWith({
        params: { taskId: "task-draft-1" },
        query: undefined,
        body: undefined,
      });
    });
    // 局部刷新信号发出,detail 带整稿 HTML(编辑器 setContent 用)。
    await waitFor(() => expect(onWrite).toHaveBeenCalled());
    const ev = onWrite.mock.calls[0]![0] as CustomEvent<{ html: string }>;
    expect(ev.detail.html).toContain("<h2>");
    expect(ev.detail.html).toContain("90%");
    await waitFor(() => {
      expect(
        document.querySelector('[data-slot="chat-script-done"]'),
      ).toBeTruthy();
    });
    window.removeEventListener(SCRIPT_WRITE_EVENT, onWrite);
  });

  it("任务失败时展示服务端真实原因；只有模型配置问题才显示设置入口", async () => {
    getTask.mockResolvedValue({
      status: "failed",
      errorMessage: "上游模型在 90 秒内没有返回，请重新生成。",
    });
    render(
      <ChatScriptDraftCard
        taskId="task-draft-1"
        projectId="proj-1"
        error={null}
        pollIntervalMs={0}
      />,
    );
    await waitFor(() => {
      expect(
        document.querySelector('[data-slot="chat-script-error"]'),
      ).toBeTruthy();
    });
    expect(screen.getByText("上游模型在 90 秒内没有返回，请重新生成。")).toBeTruthy();
    expect(document.querySelector('[data-slot="chat-script-settings-link"]')).toBeNull();
    expect(confirmTask).not.toHaveBeenCalled();
  });

  it("模型配置失败才给出设置入口", async () => {
    getTask.mockResolvedValue({
      status: "failed",
      errorMessage: "脚本生成模型尚未配置 API Key。",
    });
    render(
      <ChatScriptDraftCard
        taskId="task-model-missing"
        projectId="proj-1"
        error={null}
        pollIntervalMs={0}
      />,
    );
    expect(await screen.findByText("脚本生成模型尚未配置 API Key。")).toBeTruthy();
    expect(document.querySelector('[data-slot="chat-script-settings-link"]')).toBeTruthy();
  });
});

it.each(["edited", "remount", "wrong-task", "wrong-target", "other-project"] as const)("回执错位 %s 不替换已打开的稿面", async mode => {
  const editor = mountTarget("task-draft-1", CANDIDATE_SECTIONS);
  if (mode === "other-project") editor.projectId = "project-b";
  const pending = Promise.withResolvers<unknown>();
  confirmTask.mockReturnValueOnce(pending.promise);
  const onWrite = vi.fn();
  window.addEventListener(SCRIPT_WRITE_EVENT, onWrite);
  try {
    render(<ChatScriptDraftCard taskId="task-draft-1" projectId="proj-1" error={null} pollIntervalMs={0}/>);
    fireEvent.click(await screen.findByText("采纳写入稿面"));
    if (mode === "edited") editor.generation++;
    if (mode === "remount") {unregister?.(); mountTarget("task-draft-1", CANDIDATE_SECTIONS);}
    if (mode === "wrong-target") editor.artifactId = "other";
    if (mode === "wrong-task") listArtifactVersions.mockResolvedValue([{id:"v2",artifactId:"a",aiTaskId:"other",contentText:"其他任务"}]);
    pending.resolve({id:"task-draft-1",status:"succeeded",projectId:"proj-1"});
    await screen.findByText(/已保留你的内容/);
    expect(onWrite).not.toHaveBeenCalled();
    expect(routerRefresh).not.toHaveBeenCalled();
  } finally {
    window.removeEventListener(SCRIPT_WRITE_EVENT,onWrite);
  }
});
