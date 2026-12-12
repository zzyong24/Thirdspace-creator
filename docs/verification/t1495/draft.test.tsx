// 审计断言描述应有行为。仅模拟模型、网络及路由，不写真实用户库。
import * as React from 'react';
import { act, render, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { vi, it, expect, beforeEach, afterEach } from 'vitest';
import { ScriptRichEditor } from '@/features/script/script-rich-editor';
import { ChatScriptDraftCard } from '@/features/copilot/chat-script-draft-card';
import { AutoFirstDraft } from '@/features/draft-workbench/auto-first-draft';
import { resetAutoFirstDraftForTest, scriptEditorBusy } from '@/features/draft-workbench/auto-first-draft-signal';
import { resetForegroundActivitiesForTest } from '@/lib/foreground-activity';
import { HttpTransportError } from '@/lib/http-transport';
import type { Editor } from '@tiptap/react';
const { confirm, create, chat, write, history } = vi.hoisted(() => ({
  confirm: vi.fn(),
  create: vi.fn(),
  chat: vi.fn(),
  write: vi.fn(),
  history: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('@/features/draft-workbench/draft-chat-request', async (orig) => {
  const hooks = await orig<typeof import('@/features/draft-workbench/draft-chat-request')>();
  return { ...hooks, useDraftChatRequest: () => ({ ...hooks.useDraftChatRequest(), openChat: chat }) };
});
vi.mock('@/lib/contract-client', () => ({
  client: {
    confirmTask: confirm,
    createOutput: create,
    getPreferences: async () => ({ autosaveEnabled: false }),
    createArtifactVersion: write,
    getArtifact: async () => ({ id: 'art-A', currentVersionId: 'v1' }),
    listArtifactVersions: history,
    getTask: async () => ({ status: 'awaiting_confirmation' }),
    listTaskResults: async () => [
      {
        resultData: {
          body: '候选',
          validationStatus: 'valid',
          canAdopt: true,
          validationErrors: [],
          contentData: { sections: [{ heading: '开场', body: '甲项目候选' }] },
        },
      },
    ],
  },
}));
beforeEach(() => {
  resetForegroundActivitiesForTest();
  resetAutoFirstDraftForTest();
  vi.clearAllMocks();
  localStorage.clear();
  confirm.mockResolvedValue({ status: 'succeeded', id: 'task-A' });
  history.mockResolvedValue([
    { id: 'v1', artifactId: 'art-A', contentText: '原稿', contentData: { html: '<p>原稿</p>' } },
  ]);
  write.mockResolvedValue({ id: 'v2' });
});
afterEach(cleanup);
const card = (taskId = 'task-A') => (
  <ChatScriptDraftCard taskId={taskId} projectId="A" error={null} pollIntervalMs={0} />
);
async function beginAdoption() {
  const pending = Promise.withResolvers<unknown>();
  confirm.mockReturnValueOnce(pending.promise);
  const view = render(card());
  await waitFor(() => expect(document.querySelector('[data-slot="chat-script-write"]')).toBeTruthy());
  fireEvent.click(document.querySelector('[data-slot="chat-script-write"]')!);
  expect(confirm).toHaveBeenCalledOnce();
  return {
    unmount: view.unmount,
    finish: () =>
      act(async () => {
        pending.resolve({ status: 'succeeded', id: 'task-A' });
        await pending.promise;
      }),
  };
}
async function edit(projectId: string) {
  let editor: Editor | null = null;
  render(
    <ScriptRichEditor
      projectId={projectId}
      artifactId={'art-' + projectId}
      currentVersionId="v1"
      initialHtml="<p>原稿</p>"
      onEditorReady={(e) => {
        editor = e;
      }}
    />,
  );
  await waitFor(() => expect(editor).toBeTruthy());
  return editor! as Editor;
}
async function save() {
  await act(async () => {
    fireEvent.click(document.querySelector('[data-slot="editor-save-button"]')!);
  });
}
it('对照组，正常保存后退出未保存状态', async () => {
  const editor = await edit('A');
  act(() => {
    editor.commands.setContent('<p>新稿</p>');
  });
  await save();
  expect(write).toHaveBeenCalledOnce();
  expect(write.mock.calls[0][0].body.contentText).toBe('新稿');
  expect(scriptEditorBusy()).toBe(false);
});
it('服务端明确拒绝且没有创建版本，修正内容后能在原编辑器再次保存', async () => {
  const editor = await edit('A');
  write.mockRejectedValueOnce(
    new HttpTransportError('输入校验失败，未落库', { status: 400, code: 'ValidationError' }),
  );
  act(() => {
    editor.commands.setContent('<p>第一次提交</p>');
  });
  await save();
  expect(scriptEditorBusy()).toBe(true);
  act(() => {
    editor.commands.setContent('<p>修正后的稿件</p>');
  });
  await save();
  if (scriptEditorBusy()) await save();
  expect(editor.getText()).toBe('修正后的稿件');
  expect
    .soft(write.mock.calls.map(([request]) => request.body.contentText))
    .toEqual(['第一次提交', '修正后的稿件']);
  expect.soft(scriptEditorBusy()).toBe(false);
});
it('已有 v1 的稿面保存时要带上原版本号，不能悄悄替代另一窗口的新版本', async () => {
  const editor = await edit('A');
  act(() => {
    editor.commands.setContent('<p>从第一版开始编辑</p>');
  });
  await save();
  expect(write.mock.calls[0][0].body.expectedCurrentVersionId).toBe('v1');
});
it('同一项目等待整稿采纳时继续输入，回执不能覆盖未保存正文', async () => {
  const editor = await edit('A');
  const request = await beginAdoption();
  act(() => {
    editor.commands.setContent('<p>等待中的新输入</p>');
  });
  expect(scriptEditorBusy()).toBe(true);
  await request.finish();
  expect.soft(editor.getText()).toBe('等待中的新输入');
  expect(scriptEditorBusy()).toBe(true);
});
it('甲的采纳卡已卸载，旧回执不能把甲的脚本灌进乙项目', async () => {
  const request = await beginAdoption();
  request.unmount();
  const editor = await edit('B');
  await request.finish();
  expect(editor.getText()).toBe('原稿');
});
it('空稿起草还未拿到新任务 ID，同项目另一张旧卡不能自动提交确认', async () => {
  render(<AutoFirstDraft enabled projectId="A" projectTitle="甲" outputId="out-A" />);
  await waitFor(() => expect(chat).toHaveBeenCalledOnce());
  render(card('previous-task'));
  await waitFor(() =>
    expect(
      document.querySelector('[data-slot="chat-script-review"],[data-slot="chat-script-done"]'),
    ).toBeTruthy(),
  );
  expect(confirm).not.toHaveBeenCalled();
});
it('首次创建输出时离页，回到空项目仍能请求第一版草稿', async () => {
  const pending = Promise.withResolvers<unknown>();
  create.mockReturnValueOnce(pending.promise);
  const view = render(<AutoFirstDraft enabled projectId="A" projectTitle="甲" outputId={null} />);
  expect(create).toHaveBeenCalledOnce();
  view.unmount();
  await act(async () => {
    pending.resolve({ id: 'out-A' });
    await pending.promise;
  });
  expect(chat).not.toHaveBeenCalled();
  render(<AutoFirstDraft enabled projectId="A" projectTitle="甲" outputId="out-A" />);
  expect(chat).toHaveBeenCalledOnce();
});
