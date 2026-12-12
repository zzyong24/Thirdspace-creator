import * as React from 'react';
import { it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import {
  buildDraftWorkbenchStream,
  type DraftWorkbenchClient,
} from '@/features/draft-workbench/draft-workbench-data';
import { DraftWorkbenchPage } from '@/features/draft-workbench/draft-workbench-page';
import { resetAutoFirstDraftForTest } from '@/features/draft-workbench/auto-first-draft-signal';

const openChat = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('@/lib/contract-client.server', () => ({ client: {} }));
vi.mock('@/features/draft-workbench/draft-chat-request', () => ({
  DraftChatRequestProvider: ({ children }: React.PropsWithChildren) => children,
  useDraftChatRequest: () => ({ openChat }),
}));
vi.mock('@/features/draft-workbench/draft-chat-rail', () => ({ DraftChatRail: () => null }));
vi.mock('@/features/draft-workbench/draft-resizable-layout', () => ({
  DraftResizableLayout: ({ left }: { left: React.ReactNode }) => left,
}));
const layout = vi.hoisted(() => ({ publish: false }));
vi.mock('@/features/draft-workbench/draft-studio-canvas', () => ({
  DraftStudioCanvas: ({
    scriptSlot,
    publishSlot,
  }: {
    scriptSlot: React.ReactNode;
    publishSlot: React.ReactNode;
  }) => (layout.publish ? publishSlot : scriptSlot),
}));
vi.mock('@/features/draft-workbench/script-review-gate', () => ({
  ScriptReviewGate: () => null,
  ReviewSoftGateHint: () => null,
}));
vi.mock('@/features/draft-workbench/blind-predict-row', () => ({ BlindPredictRow: () => null }));
vi.mock('@/features/draft-workbench/publish-package-cta', () => ({ PublishPackageCta: () => null }));
vi.mock('@/features/draft-workbench/project-preparation-context', () => ({
  ProjectPreparationProvider: ({ children }: React.PropsWithChildren) => children,
}));
vi.mock('@/features/script/script-structure-view', () => ({
  ScriptStructureToggle: ({ children }: React.PropsWithChildren) => children,
}));
vi.mock('@/features/script/script-rich-editor', () => ({
  ScriptRichEditor: ({ initialHtml }: { initialHtml: string }) => (
    <span data-testid="loaded-script">{initialHtml}</span>
  ),
}));

beforeEach(() => {
  layout.publish = false;
  localStorage.clear();
  openChat.mockReset();
  resetAutoFirstDraftForTest();
});
afterEach(cleanup);
async function workbench(mode: 'registered' | 'read-failed' | 'restored') {
  const project = {
    id: 'demo',
    title: '隔离稿件',
    brief: '',
    currentStage: 'script' as const,
    source: 'manual' as const,
  };
  const draft = mode === 'restored';
  const client = {
    listArtifacts: async () =>
      draft ? [{ id: 'script', artifactType: 'output_script', stage: 'script', currentVersionId: 'v1' }] : [],
    getArtifact: async () => ({ currentVersionId: 'v1' }),
    listArtifactVersions: async () =>
      [1, 2, 3].map((n) => ({
        id: 'v' + n,
        versionNumber: n,
        contentText: '正文' + n,
        contentData: { html: '<p>正文' + n + '</p>' },
        createdAt: '2026-12-08T00:00:00Z',
      })),
    listOutputs: async () => [{ id: 'output', contentType: 'video' }],
    listPublications: async () => [],
    listMaterialLinks: async () => [],
    getProjectPreparation: async () => {
      if (mode === 'read-failed') throw new Error('准备状态读取超时');
      return { registration: 'registered' };
    },
  } as unknown as DraftWorkbenchClient;
  const { vm, deferred } = await buildDraftWorkbenchStream(project.id, client, project);
  await Promise.all(Object.values(deferred));
  render(<DraftWorkbenchPage vm={vm} deferred={deferred} />);
  return vm;
}
it('已登记准备流程的空项目不重复请求编导', async () => {
  const vm = await workbench('registered');
  expect(vm.preparation?.registration).toBe('registered');
  expect(openChat).not.toHaveBeenCalled();
});
it('准备状态读取失败，不能将未知状态当成未登记，不能按空项目自动发起生成', async () => {
  const vm = await workbench('read-failed');
  expect(vm.preparationReadError).toContain('准备状态读取超时');
  expect(openChat).not.toHaveBeenCalledWith(expect.objectContaining({ autoSend: true }));
});
it('已有三版，恢复到 v1 后，标题应与当前选项和实际正文一致', async () => {
  const vm = await workbench('restored');
  expect(vm.script.versionCount).toBe(3);
  expect(screen.getByTestId('loaded-script').textContent).toContain('正文1');
  expect(screen.getByRole('option', { selected: true }).textContent).toContain('v1（当前）');
  expect(screen.getByText(/保存即新版本/).textContent).toContain('v1');
});
it.each([
  [1, 'blocked'],
  [3, 'warn'],
] as const)('恢复到 v1 后，v%s 的阻断报告应显示为 %s', async (artifactVersion, expected) => {
  const vm = await workbench('restored');
  cleanup();
  layout.publish = true;
  const scriptReview = {
    id: 'report',
    projectId: vm.project.id,
    artifactId: 'script',
    artifactVersion,
    verdict: 'block' as const,
    summary: '已完成',
    lintFindings: [],
    llmFindings: [],
    modelLabel: '测试模型',
    reviewedAt: '2026-12-08T00:00:00Z',
  };
  render(<DraftWorkbenchPage vm={{ ...vm, scriptReview }} />);
  expect(screen.getByTestId('register-published-form').getAttribute('data-gate')).toBe(expected);
});
