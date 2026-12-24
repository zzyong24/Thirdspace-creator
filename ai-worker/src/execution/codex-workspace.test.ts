import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile, chmod, readdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { externalAgentWorkingDirectory, runExternalChatInWorker } from './external-chat-worker-run';
import { chatWorkerInputSchema, codexAcpBinding, type WorkerPort } from '@creatoros/contract/execution-worker';

const fixture = vi.hoisted(() => ({ win: false, session: vi.fn(), turn: vi.fn(), acp: vi.fn() }));
vi.mock('./codex-app-server', async (original) => ({
  ...(await original<typeof import('./codex-app-server')>()),
  createControlledCodexSession: fixture.session,
}));
vi.mock('./codex-native-turn', () => ({ runCodexNativeTurn: fixture.turn }));
vi.mock('./codex-acp-host', () => ({ createCodexAcpHost: fixture.acp }));
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>();
  return {
    ...fs,
    lstat: async (path: string) => {
      const stat = await fs.lstat(path);
      // 模拟 Windows libuv 对正常可写目录给出的兼容权限位。
      if (fixture.win && stat.isDirectory()) stat.mode |= 0o777;
      return stat;
    },
  };
});
const originalPlatform = process.platform;
const identity = { userId: 'fixture', accountId: null, sourceMessageId: 'message' };
const chat = {
  ...identity,
  groupId: 'group',
  groupVersion: 1,
  kind: 'chat.run',
  executionEngine: 'codex',
  conversationId: 'conv',
  operationKey: 'chat:message',
  capability: 'copilot.assist',
  system: '测试',
  messages: [{ role: 'user', content: '你好' }],
  tools: [],
  maxSteps: 3,
  maxOutputTokens: 256,
};
let base: string, local: string;
beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'codex-test-')));
  local = join(base, '用户 甲', 'AppData', 'Local');
  await mkdir(join(local, 'Temp'), { recursive: true });
  vi.stubEnv('USERPROFILE', join(base, '用户 甲'));
  vi.stubEnv('LOCALAPPDATA', local);
  for (const name of ['TMP', 'TEMP', 'TMPDIR']) vi.stubEnv(name, join(local, 'Temp'));
});
afterEach(async () => {
  Object.defineProperty(process, 'platform', { value: originalPlatform });
  fixture.win = false;
  vi.resetAllMocks();
  vi.unstubAllEnvs();
  await rm(base, { recursive: true, force: true });
});
function windows() {
  fixture.win = true;
  Object.defineProperty(process, 'platform', { value: 'win32' });
}
it('Windows 合法用户目录不按 POSIX 模式位拒绝，每次使用空目录', async () => {
  windows();
  const first = await externalAgentWorkingDirectory(identity);
  expect(dirname(first)).toBe(local);
  await writeFile(join(first, 'old'), 'old');
  const second = await externalAgentWorkingDirectory(identity);
  expect(first).not.toBe(second);
  expect(await readdir(second)).toEqual([]);
});
it.each(['outside', 'link', 'missing', 'profile'])('Windows 拒绝缺失或不安全的本地目录 %s', async (kind) => {
  const outside = join(base, 'other');
  await mkdir(outside);
  if (kind === 'link') {
    const linked = join(base, '用户 甲', 'linked');
    await symlink(outside, linked, 'junction');
    vi.stubEnv('LOCALAPPDATA', linked);
  } else if (kind === 'missing') vi.stubEnv('LOCALAPPDATA', undefined);
  else if (kind === 'profile') vi.stubEnv('LOCALAPPDATA', process.env.USERPROFILE);
  else vi.stubEnv('LOCALAPPDATA', outside);
  windows();
  await expect(externalAgentWorkingDirectory(identity)).rejects.toMatchObject({
    errorCode: 'CODEX_WORKSPACE_UNSAFE',
  });
  expect(await readdir(outside)).toEqual([]);
  expect(await readdir(join(local, 'Temp'))).toEqual([]);
});
it.skipIf(originalPlatform === 'win32')('POSIX 仍拒绝组可读目录', async () => {
  const path = await externalAgentWorkingDirectory(identity);
  await chmod(path, 0o755);
  await expect(externalAgentWorkingDirectory(identity)).rejects.toMatchObject({
    errorCode: 'CODEX_WORKSPACE_UNSAFE',
  });
});
it('Windows 原生对话能走到原调用账本，已结算时清理空目录且不再次请求', async () => {
  const input = chatWorkerInputSchema.parse(chat);
  const port = vi.fn(async () => ({ callId: 'original', status: 'settled' }));
  windows();
  expect(await runExternalChatInWorker(input, new AbortController().signal, port)).toEqual({
    callId: 'original',
  });
  expect(port).toHaveBeenCalledTimes(1);
  expect(await readdir(local)).toEqual(['Temp']);
});

it('Windows 预检失败保留原错误，清理时不递归删除非空工作目录', async () => {
  const input = chatWorkerInputSchema.parse(chat);
  windows();
  let taskDirectory = '';
  const port = vi.fn(async () => {
    const created = (await readdir(local)).find((name) => name.startsWith('creatoros-codex-'));
    if (!created) throw Error('缺少工作目录');
    taskDirectory = join(local, created);
    await writeFile(join(taskDirectory, 'keep'), '保留');
    throw Error('模拟账本未收到回执');
  });
  await expect(runExternalChatInWorker(input, new AbortController().signal, port)).rejects.toMatchObject({
    errorCode: 'CODEX_RESERVATION_RESULT_UNKNOWN',
  });
  expect(await readdir(taskDirectory)).toEqual(['keep']);
});

it.each(['原生 v2', 'ACP'])('Windows %s 空账号组从创建目录到回传正文、结算和清理', async (protocol) => {
  const requestedModel = 'test-model';
  const input = chatWorkerInputSchema.parse({
    ...chat,
    ...(protocol === 'ACP'
      ? { externalAgentBinding: codexAcpBinding }
      : { modelRoutingVersion: 2, codexNativeImageGeneration: false, requestedModel }),
  });
  const callId = 'original',
    sessionId = 'thread',
    providerTurnId = 'turn',
    text = '收到你好';
  const port = vi.fn(async (name: WorkerPort, data: unknown) => {
    switch (name) {
      case 'reserveExternalChatTurn':
        return { callId, status: 'reserved' };
      case 'resolveModelCredential':
        return {
          engine: 'codex',
          protocolKind: 'codex-app-server',
          runtimeVersion: codexAcpBinding.runtimeVersion,
          requestedModel,
        };
      case 'listExternalTaskTools':
        return { tools: [] };
      case 'prepareExternalChatThread':
        return { callId, status: 'reserved', sessionId };
      case 'startExternalChatTurn':
        return { callId, status: 'started', sessionId };
      case 'recordExternalChatProviderTurn':
        return { callId, status: 'started', sessionId, providerTurnId };
      case 'bindCodexCall':
        return {};
      case 'settleExternalChatTurn':
        return { callId, status: (data as { status: string }).status };
      default:
        throw Error('未预期的端口 ' + name);
    }
  });
  const close = vi.fn(async () => {});
  fixture.session.mockResolvedValue({ authenticated: true, mcpNames: [], rpc: { close } });
  fixture.turn.mockImplementation(async (options) => {
    await options.onThread(sessionId);
    await options.onAdmission(sessionId);
    await options.onTurn(providerTurnId);
    await options.onText(text);
    return { sessionId, providerTurnId, text, usage: null, model: requestedModel };
  });
  fixture.acp.mockImplementation(async (_cwd, _signal, _servers, _tools, emit) => ({
    protocolVersion: 1,
    client: {
      createSession: async () => ({ sessionId }),
      prompt: async () => {
        emit({ sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } });
        return {
          stopReason: 'end_turn',
          _meta: { creatoros: { codex: { threadId: sessionId, turnId: providerTurnId } } },
        };
      },
      waitForSessionUpdatesIdle: async () => {},
      close,
    },
  }));
  const onText = vi.fn();
  windows();
  expect(await runExternalChatInWorker(input, new AbortController().signal, port, onText)).toEqual({ callId });
  const host = protocol === 'ACP' ? fixture.acp : fixture.session;
  expect(host).toHaveBeenCalledTimes(1);
  expect(dirname(host.mock.calls[0]![0])).toBe(local);
  expect(close).toHaveBeenCalledOnce();
  expect(onText).toHaveBeenCalledExactlyOnceWith(text);
  expect(port.mock.calls.filter(([name]) => name === 'settleExternalChatTurn')).toEqual([
    [
      'settleExternalChatTurn',
      expect.objectContaining({
        callId,
        status: 'settled',
        receipt: expect.objectContaining({ text, sessionId, providerTurnId }),
      }),
      expect.anything(),
    ],
  ]);
  expect(await readdir(local)).toEqual(['Temp']);
});
