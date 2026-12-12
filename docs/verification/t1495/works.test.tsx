import * as React from 'react';
import { it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
import { HttpTransportError } from '@/lib/http-transport';
import { ArticleWorkbench } from '@/features/article/article-workbench';
import { GraphicPostWorkbench } from '@/features/projects/graphic-post-workbench';

const api = vi.hoisted(() => ({
  getArticle: vi.fn(),
  createArticleVersion: vi.fn(),
  getGraphicPost: vi.fn(),
  createGraphicPostVersion: vi.fn(),
  openChat: vi.fn(),
}));
vi.mock('@/lib/contract-client', () => ({ client: api }));
vi.mock('@/lib/creation-workspace-scope', async (original) => ({
  ...(await original<typeof import('@/lib/creation-workspace-scope')>()),
  useCreationClient: () => api,
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('@/features/draft-workbench/draft-chat-request', async (original) => {
  const hooks = await original<typeof import('@/features/draft-workbench/draft-chat-request')>();
  return { ...hooks, useDraftChatRequest: () => ({ ...hooks.useDraftChatRequest(), openChat: api.openChat }) };
});
vi.mock('@/features/reference-editors/noterelay/noterelay-editor', () => ({
  NoteRelayEditor: ({ value }: { value: unknown }) => <div>{JSON.stringify(value)}</div>,
}));
vi.mock('@/features/article/doocs-article-editor', () => ({ DoocsArticleEditor: () => null }));
vi.mock('@/features/article/article-result-actions', () => ({ ArticleResultActions: () => null }));
vi.mock('@/features/projects/graphic-post-results', () => ({ GraphicPostResults: () => null }));
vi.mock('@/features/projects/publication-result-actions', () => ({ PublicationResultActions: () => null }));

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem('creatoros:current-account', 'a');
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
});
const props = { projectId: 'p', projectTitle: '测试作品', accountId: 'a' };
it.each(['文章', '图文'])(
  '%s明确返回版本冲突后，重新读取最新稿件再次操作，不应反复发送已遭拒绝的旧版本请求',
  async (kind) => {
    const isArticle = kind === '文章';
    const write = isArticle ? api.createArticleVersion : api.createGraphicPostVersion;
    const conflict = new HttpTransportError('内容已在其他页面更新，请刷新后基于当前版本重试', {
      status: 409,
      code: 'ConflictError',
    });
    write.mockRejectedValue(conflict);
    async function open(n: number) {
      const id = 'v' + n;
      const scriptContext = {
        state: 'ready' as const,
        scriptRef: { kind: 'project_script' as const, id: 'script', versionId: 'sv' + n },
        scriptText: '脚本第' + n + '版',
        metadata: { title: '测试', summary: '', tags: [] },
      };
      const common = {
        projectId: 'p',
        outputId: 'o',
        artifactId: 'artifact',
        currentVersionId: id,
        versions: [],
        scriptContext,
      };
      const article = {
        ...common,
        current: {
          schemaVersion: 1,
          title: '',
          summary: '',
          sections: [],
          factItems: [],
          visualBriefs: [],
          imageUses: [],
        },
      };
      const post = {
        ...common,
        targetPlatform: null,
        current: {
          schemaVersion: 1 as const,
          title: '',
          body: '',
          summary: '',
          tags: [],
          sourceRefs: [],
          imageUses: [],
          ruleSnapshotRef: null,
        },
      };
      api.getArticle.mockResolvedValue(article);
      api.getGraphicPost.mockResolvedValue(post);
      const mounted = render(
        isArticle ? (
          <ArticleWorkbench {...props} initialOutputs={[{ id: 'o', title: '文章' }]} />
        ) : (
          <GraphicPostWorkbench {...props} initial={post} />
        ),
      );
      await screen.findByText(new RegExp(scriptContext.scriptText));
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: '重新组织内容' }));
      });
      return mounted;
    }
    const first = await open(1);
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(write.mock.calls[0][0].body.expectedCurrentVersionId).toBe('v1');
    first.unmount();
    await open(2);
    expect(api.openChat).not.toHaveBeenCalled();
    const versions = write.mock.calls.map(([request]) => request.body.expectedCurrentVersionId);
    expect(versions.slice(1)).not.toContain('v1');
  },
);
