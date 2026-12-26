import {expect, it, vi} from 'vitest';

const loadEndpoints = vi.hoisted(() => vi.fn());
vi.mock(import('../src/endpoints'), async importOriginal => {
  loadEndpoints();
  return importOriginal();
});

it('Worker 直接复用工具权限和选题契约，只有加载公共目录才初始化全量端点', async () => {
  const worker = await import('../src/internal/execution-worker');
  expect(loadEndpoints).not.toHaveBeenCalled();

  const api = await import('../src/index');
  expect(loadEndpoints).toHaveBeenCalledOnce();
  expect(worker.isAssistantEngineToolAllowed).toBe(api.isAssistantEngineToolAllowed);
  expect(worker.topicRecommendationContext).toBe(api.topicRecommendationContext);

  const web = {name: 'web.read', execution: 'worker.web-read', effect: 'committed'};
  expect(worker.isAssistantEngineToolAllowed('codex', web)).toBe(true);
  expect(worker.isAssistantEngineToolAllowed('codex', {...web, execution: 'host'})).toBe(false);
  expect(worker.isAssistantEngineToolAllowed('codebuddy', web)).toBe(false);
  const topic = {version: 1, positioningVersionId: null, config: api.emptyTopicWorkspaceConfig(), rejected: []};
  expect(worker.topicRecommendationContext.parse(topic)).toEqual(topic);
  expect(worker.topicRecommendationContext.safeParse({...topic, version: -1}).success).toBe(false);
});
