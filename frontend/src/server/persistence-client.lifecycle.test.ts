// @vitest-environment node
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect, it, vi} from 'vitest';
import type {Endpoint} from '@creatoros/contract';
import {canonicalDataset} from '@/fixtures/canonical';
const fixture = vi.hoisted(() => ({closed: false, sweeps: 0, completedSweeps: 0, close: async () => {}, cronStop: vi.fn(), cronDestroy: vi.fn(), cronCallback: undefined as (() => void) | undefined}));
vi.mock('node-cron', () => ({validate: () => true, schedule: (_expression: string, callback: () => void) => {fixture.cronCallback = callback; return {stop: fixture.cronStop, destroy: fixture.cronDestroy};}}));
vi.mock('./execution-worker-path', () => {
 const missing = () => {throw Error('隔离夹具无外部 Worker');};
 return Object.fromEntries(['resolveExecutionWorkerPath','resolveAgenticWorkerPath','resolveIntelligenceGenerationWorkerPath','resolveIntelligenceTranscriptWorkerPath','resolveEmbeddingWorkerPath','resolveFlywheelWorkerPath','resolveModelProbeWorkerPath','resolveCodexStatusWorkerPath','resolveVideoVisualReviewWorkerPath'].map(name => [name, missing]));
});
vi.mock('@creatoros/backend', async originalImport => {
 const original = await originalImport<typeof import('@creatoros/backend')>();
 return {...original, resolveMasterKey: () => ({key: Buffer.alloc(32, 7), degraded: false}), createConfiguredDb: async () => {
  const opened = await original.createDb(); let closed = false; fixture.close = async () => {if (!closed) {closed = true; await opened.client.close();}};
  return {db: opened.db, driver: {kind: 'memory-pglite'}, dispose: async () => {fixture.closed = true; await fixture.close();}};
 }};
});
vi.mock('@creatoros/backend/modules/ai-runtime', async originalImport => {
 const original = await originalImport<typeof import('@creatoros/backend/modules/ai-runtime')>();
 return {...original, sweepStaleAiTasks: async (...args: Parameters<typeof original.sweepStaleAiTasks>) => {
  if (fixture.closed) throw Error('停止后仍查询已关闭数据库'); fixture.sweeps++; const result = await original.sweepStaleAiTasks(...args); fixture.completedSweeps++; return result;
 }};
});
import {getIdentityService, __resetPersistenceForTests} from './persistence-client';

it('真实持久层 dispose 停止分钟 cron 和周期 sweep，停止后十次触发不再查询数据库', async () => {
 const directory = await mkdtemp(join(tmpdir(), 't1073-root-lifecycle-'));
 fixture.closed = false; fixture.sweeps = 0; fixture.completedSweeps = 0;
 fixture.cronStop.mockClear(); fixture.cronDestroy.mockClear(); fixture.cronCallback = undefined;
 for (const [name, value] of Object.entries({NODE_ENV: 'production', VITEST: '', CI: '', NEXT_PHASE: '', CREATOROS_DISABLE_SCHEDULER: '', CREATOROS_DISABLE_BACKGROUND_DRIVERS: '', DATABASE_URL: '', S3_BUCKET: '', CREATOROS_WORKSPACES_ROOT: join(directory,'workspaces'), CREATOROS_DOUYIN_AUTH_DIR: join(directory,'douyin'), CREATOROS_WEB_AUTH_DIR: join(directory,'web'), CREATOROS_BROWSER_POOL_DIR: join(directory,'pool')})) vi.stubEnv(name, value);
 __resetPersistenceForTests();
 vi.useFakeTimers();
 try {
  await getIdentityService();
  await vi.waitFor(() => expect(fixture.cronCallback).toBeTypeOf('function'), {timeout: 120000});
  // 真实 DB 的启动清扫先完成；否则周期的防重入守卫会正确跳过尚在途的一轮。
  await vi.waitFor(() => expect(fixture.completedSweeps).toBe(1), {timeout: 120000});
  console.log('lifecycle phase: startup sweep completed');
  // 确认周期清扫真正启动且完成，而非测试环境早退造成假通过。
  await vi.advanceTimersByTimeAsync(30*60*1000);
  console.log('lifecycle phase: thirty minutes advanced');
  await vi.waitFor(() => expect(fixture.completedSweeps).toBeGreaterThan(1), {timeout: 120000});
  expect(fixture.sweeps).toBeGreaterThan(1);
  console.log('lifecycle phase: periodic sweep completed');
  const dispose = (globalThis as {__creatorosDisposePersistence?: () => Promise<void>}).__creatorosDisposePersistence!;
  await dispose(); expect(fixture.closed).toBe(true);
  console.log('lifecycle phase: persistence disposed');
  expect(fixture.cronStop).toHaveBeenCalledOnce(); expect(fixture.cronDestroy).toHaveBeenCalledOnce();
  const before = fixture.sweeps;
  for(let i=0;i<10;i++) fixture.cronCallback!();
  await vi.advanceTimersByTimeAsync(10*30*60*1000);
  expect(fixture.sweeps).toBe(before); expect(vi.getTimerCount()).toBe(0);
  process.stdout.write(JSON.stringify({witness: 'T-1073 root dispose', sweepsBeforeStop: before, sweepsAfterStop: fixture.sweeps, cronStops: fixture.cronStop.mock.calls.length, timersAfterStop: vi.getTimerCount()}) + '\n');
 } finally {
  await (globalThis as {__creatorosDisposePersistence?: () => Promise<void>}).__creatorosDisposePersistence?.();
  __resetPersistenceForTests();
  globalThis.__creatorosAutomationDriverStarted = false;
  vi.useRealTimers(); vi.unstubAllEnvs(); await rm(directory, {recursive: true, force: true});
 }
}, 120000);

it("更新专用接口等待真实内存库关闭，忙后恢复，成功后拒绝再装配", async () => {
  const directory = await mkdtemp(join(tmpdir(), "creatoros-update-test-"));
  for (const [name, value] of Object.entries({
    CREATOROS_DESKTOP: "1",
    CREATOROS_SIDECAR_HANDSHAKE_TOKEN: "window-test",
    CREATOROS_UPDATE_STOP_TOKEN: "shell-test",
    CREATOROS_DISABLE_SCHEDULER: "1",
    CREATOROS_DISABLE_BACKGROUND_DRIVERS: "1",
    DATABASE_URL: "",
    PGLITE_DATA_DIR: "",
    S3_BUCKET: "",
    CREATOROS_WORKSPACES_ROOT: join(directory, "workspaces"),
    CREATOROS_DOUYIN_AUTH_DIR: join(directory, "douyin"),
    CREATOROS_WEB_AUTH_DIR: join(directory, "web"),
    CREATOROS_BROWSER_POOL_DIR: join(directory, "pool"),
  }))
    vi.stubEnv(name, value);
  __resetPersistenceForTests();
  fixture.closed = false;
  let finish!: () => void;
  const allowClose = new Promise<void>((resolve) => {
    finish = resolve;
  });
  try {
    const { POST } = await import("../app/api/v1/local/update-close/route");
    const { trackWorkbenchRender, isDesktopUpdateIdle } = await import("./desktop-update-readiness");
    const { desktopUpdateStop } = await import("./desktop-update-stop");
    const { compositeTransport } = await import("./persistence-client");
    const close = () =>
      POST(
        new Request("http://127.0.0.1:45012/api/v1/local/update-close", {
          method: "POST",
          headers: { "x-creatoros-handshake": "window-test", "x-creatoros-update-stop": "shell-test" },
        }),
      );
    expect((await close()).status).toBe(503);
    await expect(isDesktopUpdateIdle()).rejects.toThrow("尚未就绪");
    const service = await getIdentityService();
    expect(await isDesktopUpdateIdle()).toBe(true);
    const createProject = () =>
      compositeTransport.request(
        { id: "projects.create", method: "POST" } as Endpoint,
        { params: undefined, query: undefined, body: { title: "保存期间不应更新", brief: "" } } as never,
        {
          userId: canonicalDataset.user.id,
          accountId: "update-fixture",
          requestId: "save-before-update",
          source: "user",
        },
      );
    const saving = createProject();
    const whileSaving = close();
    await saving;
    expect((await whileSaving).status).toBe(409);
    const release = trackWorkbenchRender();
    try {
      expect((await close()).status).toBe(409);
      expect(fixture.closed).toBe(false);
      expect(await getIdentityService()).toBe(service);
    } finally {
      release();
    }
    await vi.waitFor(
      async () => {
        expect(await isDesktopUpdateIdle()).toBe(true);
        expect(desktopUpdateStop.busy()).toBe(false);
      },
      { timeout: 120_000 },
    );
    const actualClose = fixture.close;
    const flushing = vi.fn(async () => {
      await allowClose;
      await actualClose();
    });
    fixture.close = flushing;
    const complete = vi.fn();
    const calls = Promise.all([close(), close()]).then((results) => {
      complete();
      return results;
    });
    await vi.waitFor(() => expect(flushing.mock.calls.length || complete.mock.calls.length).toBe(1), {
      timeout: 120_000,
    });
    expect(flushing).toHaveBeenCalledOnce();
    expect(complete).not.toHaveBeenCalled();
    await expect(createProject()).rejects.toThrow("更新");
    await expect(getIdentityService()).rejects.toThrow("更新");
    finish();
    for (const response of [...(await calls), await close()]) {
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ closed: true });
    }
    expect(flushing).toHaveBeenCalledOnce();
    await expect(getIdentityService()).rejects.toThrow("更新");
  } finally {
    finish();
    await (
      globalThis as { __creatorosDisposePersistence?: () => Promise<void> }
    ).__creatorosDisposePersistence?.();
    __resetPersistenceForTests();
    vi.unstubAllEnvs();
    await rm(directory, { recursive: true, force: true });
  }
}, 120_000);
