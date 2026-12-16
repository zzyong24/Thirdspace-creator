import { afterEach, expect, it } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { headedUserAgentFor } from './douyin-profile-context';
const owned: string[] = [];
afterEach(async () => { for (const path of owned.splice(0)) await rm(path, { recursive: true, force: true }); });
async function profile(lastVersion?: string) {
  const root = await mkdtemp(join(tmpdir(), 'creatoros-douyin-ua-'));
  owned.push(root);
  if (lastVersion !== undefined) await writeFile(join(root, 'Last Version'), lastVersion);
  return root;
}
it('按档案上次打开的浏览器主版本生成与有界面 Chrome 相同格式的标识', async () => {
  const dir = await profile('142.0.7444.59\n');
  expect(await headedUserAgentFor(dir, 'darwin')).toBe('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36');
  expect(await headedUserAgentFor(dir, 'win32')).toBe('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36');
});
it('没有版本记录、内容不是版本号或系统未知时保持浏览器原值', async () => {
  expect(await headedUserAgentFor(await profile(), 'darwin')).toBeUndefined();
  expect(await headedUserAgentFor(await profile('HeadlessChrome'), 'darwin')).toBeUndefined();
  expect(await headedUserAgentFor(await profile('142.0.7444.59'), 'aix')).toBeUndefined();
});
