import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, existsSync, statSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

describe("桌面更新制品与渠道签名入口", () => {
  it.each(["--updates", "--channel"])("只允许固定脚本及短时签名路径 %s", async command => {
    const {runCIEntry} = await import("./release-ci.mjs");
    const root = mkdtempSync(join(tmpdir(), "t940-ci-"));
    const env = { RUNNER_TEMP: root, CREATOROS_UPDATE_ROOT_PRIVATE_KEY_PEM: "test-only",
      CREATOROS_UPDATE_ROOT_PRIVATE_KEY_PATH: "old", TAURI_SIGNING_PRIVATE_KEY: "test-only", APPLE_TEAM_ID:"A123456789", GH_TOKEN:"fixture" };
    const args = command === "--channel"
      ? ["--manifest", "branding/packages/zhisu-ai/package.json", "--target", "windows-x86_64", "--mode", "release"]
      : ["--target", "windows-x86_64", "--out", join(root,"staging")];
    let path;
    try {
      const result = runCIEntry([command,...args], {
        env, workspace:join(root,"workspace"), validate:p => {path=p;},
        spawn: (exe, cmd, options) => {
          expect(exe).toBe(process.execPath);
          expect(cmd[0]).toMatch(command === "--channel" ? /package-channel\.mjs$/ : /update-bundle-cli\.mjs$/);
          expect(cmd.slice(1)).toEqual(args);
          expect(options.env.CREATOROS_UPDATE_ROOT_PRIVATE_KEY_PATH).toBe(path);
          expect(options.env.CREATOROS_UPDATE_ROOT_PRIVATE_KEY_PEM).toBeUndefined();
          expect(existsSync(path)).toBe(true);
          if (command === "--updates") {
            expect(options.env.TAURI_SIGNING_PRIVATE_KEY).toBeUndefined();
            expect(options.env.GH_TOKEN).toBeUndefined();
            expect(options.env.APPLE_TEAM_ID).toBe("A123456789");
          }
          return {status:23};
        },
      });
      expect(result).toBe(23);
      expect(existsSync(path)).toBe(false);
    } finally {rmSync(root,{force:true,recursive:true});}
  });

  it("拒绝任意脚本、渠道本地模式、额外清理参数和 capsule 中二次使用签名根", async () => {
    const {runCIEntry} = await import("./release-ci.mjs");
    for (const args of [["./other.mjs"],["--channel","--mode","local-test"],["--cleanup","extra"],["--updates"]]) {
      const env = {CREATOROS_SIGNED_SIDECAR_CAPSULE_PATH:"capsule"};
      expect(() => runCIEntry(args,{env,spawn:()=>({status:0})})).toThrow(/入口|模式|参数|capsule/);
    }
  });
});
