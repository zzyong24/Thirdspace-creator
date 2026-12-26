/** 只看能力投影，一次文本、一次图像配置，不输出账号、原始配置或模型列表，不创建线程。 */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
assert.equal(process.argv[3], "--local");
const { createControlledCodexSession } = await import(
  pathToFileURL(
    resolve(process.argv[2], "ai-worker/src/execution/codex-app-server.ts"),
  ).href
);
const cwd = await mkdtemp(join(tmpdir(), "creatoros-1507-projection-"));
const views = [];
try {
  for (const image of [false, true]) {
    const session = await createControlledCodexSession(
      cwd,
      AbortSignal.timeout(120000),
      undefined,
      image,
    );
    try {
      assert(
        session.defaultModelEndpoint && session.loginStatus === "authenticated",
      );
      const { data } = await session.rpc.request("model/list", {
        includeHidden: false,
      });
      views.push(
        data.map(({ id, isDefault, inputModalities }) => ({
          id,
          isDefault,
          inputModalities,
        })),
      );
    } finally {
      await session.rpc.close();
    }
  }
  const same = isDeepStrictEqual(...views);
  console.log(
    JSON.stringify({
      os: process.platform,
      same,
      rows: views.map((v) => ({
        length: v.length,
        defaults: v.filter((m) => m.isDefault).length,
        images: v.filter((m) => m.inputModalities?.includes("image")).length,
      })),
      turns: 0,
    }),
  );
  if (!same) process.exitCode = 1;
} finally {
  await rm(cwd, { recursive: true, force: true });
}
