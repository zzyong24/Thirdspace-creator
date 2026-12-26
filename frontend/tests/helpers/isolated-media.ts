import { lstatSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";

/** 只核对本次启动的临时服务。已存设置优先于环境变量，不能靠改目录来隔离。 */
export function assertIsolatedMedia(root: string, storage: {backend: string; rootPath: string}) {
  const real = realpathSync(root);
  const part = relative(realpathSync(tmpdir()), real);
  if (!part || isAbsolute(part) || part === ".." || part.startsWith(".." + sep) ||
      !basename(real).startsWith("creatoros-playwright-") || lstatSync(root).isSymbolicLink()) {
    throw Error("测试媒体目录不在独立临时库中");
  }
  const expected = join(real, "media");
  if (storage.backend !== "local" || !isAbsolute(storage.rootPath) ||
      relative(resolve(root, "media"), storage.rootPath) !== "") {
    throw Error("服务端媒体目录与本轮隔离库不符，停止写入");
  }
  const entry = lstatSync(expected, {throwIfNoEntry: false});
  if (entry && (!entry.isDirectory() || entry.isSymbolicLink() || relative(expected, realpathSync(expected)) !== "")) {
    throw Error("测试媒体目录不能使用其他目录的链接");
  }
}
