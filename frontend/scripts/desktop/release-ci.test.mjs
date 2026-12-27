import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, readFileSync, existsSync, statSync, rmSync, mkdirSync, writeFileSync, readdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { createPublicKey } from 'node:crypto';
import { emitDesktopPart } from './desktop-update-release.mjs';
import { runCIRelease } from './release-ci.mjs';

describe('CI根私钥生命周期', () => {
  for (const outcome of ['success', 'nonzero', 'throw', 'invalid']) {
    it(`${outcome}均剥离环境并清理临时私钥`, () => {
      const root = mkdtempSync(join(tmpdir(), 'ci-key-test-'));
      const env = { RUNNER_TEMP: root, CREATOROS_UPDATE_ROOT_PRIVATE_KEY_PEM: 'test-only-secret', CREATOROS_UPDATE_ROOT_PRIVATE_KEY_PATH: 'old' };
      let keyPath, launched = false;
      try {
        const action = () => runCIRelease({ env, workspace: join(root, 'workspace'), validate: path => {
          keyPath = path;
          expect(readFileSync(path, 'utf8')).toBe('test-only-secret');
          if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o600);
          if (outcome === 'invalid') throw Error('bad key');
        }, launch: childEnv => {
          launched = true;
          expect(childEnv.CREATOROS_UPDATE_ROOT_PRIVATE_KEY_PEM).toBeUndefined();
          expect(childEnv.CREATOROS_UPDATE_ROOT_PRIVATE_KEY_PATH).toBe(keyPath);
          if (outcome === 'throw') throw Error('spawn failed');
          return outcome === 'nonzero' ? 1 : 0;
        } });
        if (['throw', 'invalid'].includes(outcome)) expect(action).toThrow();
        else expect(action()).toBe(outcome === 'nonzero' ? 1 : 0);
        expect(env.CREATOROS_UPDATE_ROOT_PRIVATE_KEY_PEM).toBeUndefined();
        expect(env.CREATOROS_UPDATE_ROOT_PRIVATE_KEY_PATH).toBeUndefined();
        expect(existsSync(keyPath)).toBe(false);
        expect(launched).toBe(outcome !== 'invalid');
      } finally { rmSync(root, { recursive: true, force: true }); }
    });
  }
  it('缺secret或不可信临时目录时不启动构建', () => {
    expect(() => runCIRelease({ env: {}, launch: () => { throw Error('must not launch'); } })).toThrow(/缺少/);
    expect(() => runCIRelease({ env: { RUNNER_TEMP: process.cwd(), CREATOROS_UPDATE_ROOT_PRIVATE_KEY_PEM: 'x' } })).toThrow(/工作区/);
  });
  it('真实固定根校验拒绝错误私钥且不启动构建', () => {
    const root = mkdtempSync(join(tmpdir(), 'ci-key-test-'));
    try { expect(() => runCIRelease({ env: { RUNNER_TEMP: root, CREATOROS_UPDATE_ROOT_PRIVATE_KEY_PEM: 'invalid' } })).toThrow(); }
    finally { rmSync(root, { recursive: true, force: true }); }
  });
  it('已签capsule消费不使用私钥', () => {
    const env = { CREATOROS_SIGNED_SIDECAR_CAPSULE_PATH: '/capsule', CREATOROS_UPDATE_ROOT_PRIVATE_KEY_PEM: 'ignored', CREATOROS_UPDATE_ROOT_PRIVATE_KEY_PATH: 'old' };
    expect(runCIRelease({ env, launch: e => {
      expect(e.CREATOROS_UPDATE_ROOT_PRIVATE_KEY_PEM).toBeUndefined();
      expect(e.CREATOROS_UPDATE_ROOT_PRIVATE_KEY_PATH).toBeUndefined();
      return 0;
    } })).toBe(0);
  });
});

describe('CI 桌面更新输出', () => {
  function fixture(t) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'update CI-')));
    t.onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const workspace = join(root, 'workspace');
    const temp = join(root, 'runner temp');
    mkdirSync(temp);
    const output = join(root, 'step-output');
    writeFileSync(output, '');
    const env = {
      RUNNER_TEMP: temp, GITHUB_ACTIONS: 'true', GITHUB_OUTPUT: output,
      CREATOROS_RELEASE: '1', CREATOROS_GENERATE_UPDATE_ONLY: '1',
      CREATOROS_UPDATE_ROOT_PRIVATE_KEY_PEM: 'test-only-secret',
      CREATOROS_CI_UPDATE_DIR: join(workspace, 'src-tauri/target/auto-update'),
    };
    return { root, workspace, temp, output, env };
  }

  for (const target of ['windows-x86_64', 'darwin-aarch64']) {
    it(`${target} 忽略旧编译缓存，重复运行只交付各自新目录`, (t) => {
      const { env, output, temp, workspace } = fixture(t);
      const old = env.CREATOROS_CI_UPDATE_DIR;
      mkdirSync(old, { recursive: true });
      writeFileSync(join(old, 'old.json'), 'previous');
      const results = [];
      for (const attempt of [1, 2]) {
        const code = runCIRelease({ env: { ...env }, workspace, validate() {}, launch(child) {
          const dir = child.CREATOROS_CI_UPDATE_DIR;
          expect(dirname(dirname(dir))).toBe(temp);
          expect(dirname(dir)).not.toBe(dirname(child.CREATOROS_UPDATE_ROOT_PRIVATE_KEY_PATH));
          expect(existsSync(dir)).toBe(false);
          expect(child.GITHUB_OUTPUT).toBeUndefined();
          mkdirSync(dir);
          writeFileSync(join(dir, 'entry-' + target + '.json'), String(attempt));
          results.push(dir);
          return 0;
        } });
        expect(code).toBe(0);
      }
      expect(new Set(results).size).toBe(2);
      expect(readFileSync(output, 'utf8').trim().split(/\r?\n/)).toEqual(results.map(dir => 'update_dir=' + dir));
      expect(readFileSync(join(old, 'old.json'), 'utf8')).toBe('previous');
      expect(readdirSync(temp).sort()).toEqual(results.map(x => basename(dirname(x))).sort());
    });
  }

  for (const failure of ['nonzero', 'throw', 'missing', 'output']) {
    it(`${failure} 不交付半成品，清理签名和本轮输出`, (t) => {
      const { env, workspace, temp, output, root } = fixture(t);
      if (failure === 'output') env.GITHUB_OUTPUT = root;
      const run = () => runCIRelease({ env, workspace, validate() {}, launch(child) {
        if (failure !== 'missing') mkdirSync(child.CREATOROS_CI_UPDATE_DIR);
        if (failure === 'throw') throw Error('forced failure');
        return failure === 'nonzero' ? 7 : 0;
      } });
      if (failure === 'nonzero') expect(run()).toBe(7);
      else if (failure === 'throw') expect(run).toThrow('forced failure');
      else expect(run).toThrow();
      expect(readFileSync(output, 'utf8')).toBe('');
      expect(readdirSync(temp)).toEqual([]);
    });
  }

  it('没有可靠的步骤输出时不启动更新，不残留临时签名目录', (t) => {
    const { env, workspace, temp, output } = fixture(t);
    const launch = vi.fn();
    for (const target of ['', 'relative', output + '\nunexpected=path']) {
      const run = () => runCIRelease({ env: { ...env, GITHUB_OUTPUT: target }, workspace, validate() {}, launch });
      expect(run).toThrow(/步骤输出位置/);
    }
    expect(launch).not.toHaveBeenCalled();
    expect(readdirSync(temp)).toEqual([]);
  });

  it('普通打包和非 Actions 命令不使用注入的更新目录', (t) => {
    const { env, workspace, output, temp } = fixture(t);
    for (const option of [{ CREATOROS_GENERATE_UPDATE_ONLY: '0' }, { GITHUB_ACTIONS: 'false' }]) {
      expect(runCIRelease({ env: { ...env, ...option }, workspace, validate() {}, launch(child) {
        expect(child.CREATOROS_CI_UPDATE_DIR).toBeUndefined();
        return 0;
      } })).toBe(0);
    }
    expect(readdirSync(temp)).toEqual([]);
    expect(readFileSync(output, 'utf8')).toBe('');
  });

  it('更新入口只在 CI 采用新目录，本地仍拒绝已有输出', (t) => {
    const { temp, workspace } = fixture(t);
    const root = createPublicKey(readFileSync('branding/trust/creatoros-update-root-20260805.pub.pem'));
    const out = join(workspace, 'target/package-flavors/demo/windows-x86_64/auto-update');
    mkdirSync(out, { recursive: true });
    const opts = { out, target: 'windows-x86_64', bundle: workspace, root };
    t.onTestFinished(() => vi.unstubAllEnvs());
    vi.stubEnv('TAURI_SIGNING_PRIVATE_KEY', 'test-only').stubEnv('CREATOROS_LOCAL_PACKAGE', '0');
    vi.stubEnv('GITHUB_ACTIONS', 'false').stubEnv('CREATOROS_CI_UPDATE_DIR', join(temp, 'part'));
    expect(() => emitDesktopPart(opts)).toThrow(/混用历史目标/);
    vi.stubEnv('GITHUB_ACTIONS', 'true').stubEnv('CREATOROS_GENERATE_UPDATE_ONLY', '1');
    mkdirSync(join(workspace, 'nsis'));
    expect(() => emitDesktopPart(opts)).toThrow(/唯一 NSIS 版本/);
    mkdirSync(join(temp, 'part'));
    expect(() => emitDesktopPart(opts)).toThrow(/混用历史目标/);
  });

  for (const name of ['desktop-release', 'channel-package']) {
    it(`${name} 上传步骤仅接收这次生成的目录`, () => {
      const yml = readFileSync(join(process.cwd(), '..', '.github/workflows', name + '.yml'), 'utf8');
      const steps = yml.split(/^      - /m);
      const i = steps.findIndex(s => s.includes('CREATOROS_GENERATE_UPDATE_ONLY:'));
      expect(i).toBeGreaterThan(0);
      expect(steps[i]).toMatch(/^        id: desktop-update$/m);
      expect(steps[i + 1]).toMatch(/^          path: \$\{\{ steps\.desktop-update\.outputs\.update_dir \}\}$/m);
      expect(steps[i + 1]).toContain('if-no-files-found: error');
    });
  }
});
