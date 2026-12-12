/** 批次2-3：空稿面自动起草 + 自动写入；与 B6 未保存守卫兼容。 */
import * as React from "react";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const routerRefresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: routerRefresh, push: vi.fn(), replace: vi.fn() }) }));
const getTask = vi.fn(), listTaskResults = vi.fn(), confirmTask = vi.fn(), createOutput = vi.fn();
vi.mock("@/lib/contract-client", () => ({ client: {
  getTask: (...a: unknown[]) => getTask(...a), listTaskResults: (...a: unknown[]) => listTaskResults(...a),
  confirmTask: (...a: unknown[]) => confirmTask(...a), createOutput: (...a: unknown[]) => createOutput(...a),
} }));
const openChat = vi.fn();
const preparation = vi.hoisted(() => ({ current: null as null | {
  projectId: string; preparation: { registration: string }; busy: boolean; error: string | null;
} }));
vi.mock("./project-preparation-context", async (original) => ({
  ...await original<typeof import("./project-preparation-context")>(),
  useProjectPreparation: () => preparation.current,
}));
vi.mock("./draft-chat-request", async (orig) => ({ ...(await orig<typeof import("./draft-chat-request")>()), useDraftChatRequest: () => ({ openChat }) }));
import { AutoFirstDraft } from "./auto-first-draft";
import { beginAutoFirstDraft, submitAutoFirstDraft, resetAutoFirstDraftForTest, type AutoFirstDraftTicket } from "./auto-first-draft-signal";
import { ChatScriptDraftCard } from "@/features/copilot/chat-script-draft-card";
import { beginForegroundActivity, resetForegroundActivitiesForTest } from "@/lib/foreground-activity";

function submit(ticket: AutoFirstDraftTicket, outputId = ticket.outputId) {
  return submitAutoFirstDraft(ticket, "user-1", {
    projectId:ticket.projectId, functionKey:"script.draft", selection:{kind:"content_output",ids:[outputId]},
  });
}
function bind(projectId: string, taskId: string) {
  const ticket = beginAutoFirstDraft(projectId, "output", () => true);
  expect(submit(ticket)).toBe(true);
  return {ticket, taskId, sourceId:"user-1"};
}

beforeEach(() => {
  preparation.current = null;
  localStorage.clear(); vi.clearAllMocks(); resetAutoFirstDraftForTest(); resetForegroundActivitiesForTest();
  getTask.mockResolvedValue({ status: "awaiting_confirmation" });
  listTaskResults.mockResolvedValue([{ resultData: { body: "x", validationStatus: "valid", validationErrors: [], canAdopt: true, contentData: { sections: [{ heading: "开场", body: "口播" }] } } }]);
  confirmTask.mockImplementation(async ({params}) => ({id:params.taskId, status:"succeeded"}));
});
afterEach(cleanup);

it("空稿面进入：自动发起一次整稿起草（带项目选区），同一项目再进不重复", async () => {
  const first = render(<AutoFirstDraft enabled projectId="p1" projectTitle="题目" outputId="o1" />);
  await waitFor(() => expect(openChat).toHaveBeenCalledTimes(1));
  expect(openChat.mock.calls[0]![0]).toMatchObject({ functionKey: "script.draft", autoSend: true, selection: { kind: "content_output", id: "o1" } });
  expect(submit(openChat.mock.calls[0]![0].firstDraft)).toBe(true);
  first.unmount();
  render(<AutoFirstDraft enabled projectId="p1" projectTitle="题目" outputId="o1" />);
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  expect(openChat).toHaveBeenCalledTimes(1);
});

it("稿面已有版本或有未保存修改时不自动起草", async () => {
  render(<AutoFirstDraft enabled={false} projectId="p2" projectTitle="t" outputId="o" />);
  const end = beginForegroundActivity("脚本有未保存的修改");
  render(<AutoFirstDraft enabled projectId="p3" projectTitle="t" outputId="o" />);
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  expect(openChat).not.toHaveBeenCalled(); end();
});

it("自动起草的整稿候选可采纳时自动写入稿面（confirmTask 一次）", async () => {
  const binding = bind("p4", "task-auto");
  render(<ChatScriptDraftCard firstDraft={binding} taskId="old-task" projectId="p4" error={null} pollIntervalMs={0} />);
  await waitFor(() => expect(document.querySelector('[data-slot="chat-script-write"]')).not.toBeNull());
  expect(confirmTask).not.toHaveBeenCalled();
  render(<ChatScriptDraftCard firstDraft={binding} taskId="task-auto" projectId="p4" error={null} pollIntervalMs={0} />);
  await waitFor(() => expect(confirmTask).toHaveBeenCalledTimes(1));
});

it("非自动起草的候选、或稿面有未保存修改时，不自动写入（保留手动采纳）", async () => {
  render(<ChatScriptDraftCard taskId="task-manual" projectId="p5" error={null} pollIntervalMs={0} />);
  await waitFor(() => expect(document.querySelector('[data-slot="chat-script-write"]')).not.toBeNull());
  const binding = bind("p6","task-dirty"); const end = beginForegroundActivity("脚本有未保存的修改");
  render(<ChatScriptDraftCard firstDraft={binding} taskId="task-dirty" projectId="p6" error={null} pollIntervalMs={0} />);
  await waitFor(() => expect(document.querySelectorAll('[data-slot="chat-script-write"]').length).toBe(2));
  expect(confirmTask).not.toHaveBeenCalled(); end();
});

it("准备输出中断后可重新进入，旧回调不抢占新请求，错选输出不提交", async () => {
  const creation = Promise.withResolvers<{id:string}>();
  createOutput.mockReturnValueOnce(creation.promise);
  const view = render(<AutoFirstDraft enabled projectId="p" projectTitle="标题" outputId={null}/>);
  view.unmount();
  render(<AutoFirstDraft enabled projectId="p" projectTitle="标题" outputId={null}/>);
  await act(async () => { creation.resolve({id:"o"}); });
  expect(createOutput).toHaveBeenCalledOnce();
  expect(openChat).toHaveBeenCalledOnce();
  const ticket = openChat.mock.calls[0]![0].firstDraft;
  expect(submit(ticket,"wrong")).toBe(false);
  expect(submit(ticket)).toBe(true);
  expect(submit(ticket)).toBe(false);
});

it("当前请求未走到发送，离页后可重新发起", async () => {
  const view = render(<AutoFirstDraft enabled projectId="unsent" projectTitle="标题" outputId="o"/>);
  const original = openChat.mock.calls[0]![0].firstDraft;
  view.unmount();
  render(<AutoFirstDraft enabled projectId="unsent" projectTitle="标题" outputId="o"/>);
  expect(openChat).toHaveBeenCalledTimes(2);
  expect(submit(original)).toBe(false);
  expect(submit(openChat.mock.calls[1]![0].firstDraft)).toBe(true);
});

it("首读未完成或失败不发消息，已交付的首稿在重新聚焦重读准备状态后仍能采纳", async () => {
  const state = { projectId: "focus", preparation: { registration: "not_registered" }, busy: true, error: null };
  const view = () => <AutoFirstDraft enabled projectId="focus" projectTitle="标题" outputId="o"/>;
  preparation.current = state;
  const page = render(view());
  preparation.current = { ...state, busy: false, error: "暂时不可读" };
  page.rerender(view());
  expect(openChat).not.toHaveBeenCalled();
  preparation.current = { ...state, busy: false };
  page.rerender(view());
  const request = openChat.mock.calls[0]![0];
  expect(submit(request.firstDraft)).toBe(true);
  await act(async () => request.onCreationSubmission("submitted-unknown"));
  preparation.current = state;
  page.rerender(view());
  preparation.current = { ...state, busy: false };
  page.rerender(view());
  expect(openChat).toHaveBeenCalledOnce();
  const binding = {ticket: request.firstDraft, taskId: "focus-task", sourceId: "user-1"};
  render(<ChatScriptDraftCard firstDraft={binding} taskId="focus-task" projectId="focus" error={null} pollIntervalMs={0} />);
  await waitFor(() => expect(confirmTask).toHaveBeenCalledTimes(1));
});
