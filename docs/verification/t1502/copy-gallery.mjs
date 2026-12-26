// 复制已停止服务的隔离样本，输入是执行过 seed-workflow gallery 的目录。禁止覆盖已有目录。
import assert from "node:assert/strict";
import {
  cpSync,
  readFileSync,
  lstatSync,
  existsSync,
  realpathSync,
  mkdirSync,
  readdirSync,
} from "node:fs";
import { join, basename, dirname } from "node:path";
import { createHash } from "node:crypto";

const [src, trial, ...clones] = process.argv.slice(2);
const home = realpathSync(src);
assert.match(basename(home), /^test-[mw](sc|a)$/);
const expected = basename(home).endsWith("sc") ? 20000 : 26;
assert.match(trial, /^[a-z0-9]+$/);
const file = (f) => join(home, f);
const marker = "isolated-creatoros-1502";
assert.equal(readFileSync(file(marker), "utf8"), "CreatorOS paired test 1502\n");
assert(existsSync(file(trial + ".stop")));
const service = JSON.parse(readFileSync(file(trial + ".json")));
assert.equal(service.mode, "production");
for (const pid of [service.app, service.owner]) {
  assert(Number.isSafeInteger(pid) && pid > 1);
  assert.throws(
    () => process.kill(pid, 0),
    (e) => e.code === "ESRCH",
    "请等测试进程关闭",
  );
}
const seed = JSON.parse(readFileSync(file("seed.json")));
assert.equal(seed.assets, expected);
assert.equal(seed.counts["assets.uploads.complete"], seed.assets);
assert(seed.fileVerified);
const parts = [marker, "seed.json", "machine-id", "db", "media"];
const fingerprint = (root) => {
  const digest = createHash("sha256");
  let count = 0,
    media = 0,
    bytes = 0;
  const visit = (rel) => {
    const name = join(root, rel),
      st = lstatSync(name);
    if (st.isDirectory()) {
      for (const f of readdirSync(name).sort()) visit(rel + "/" + f);
      return;
    }
    assert(st.isFile(), "仅允许普通文件");
    digest.update(JSON.stringify([rel, st.size]) + "\n").update(readFileSync(name));
    count++;
    bytes += st.size;
    if (rel.startsWith("media/")) media++;
  };
  parts.forEach(visit);
  return { count, media, bytes, hash: digest.digest("hex") };
};
const baseline = fingerprint(home);
assert(baseline.media >= seed.assets);
console.log("SOURCE", process.platform, JSON.stringify(baseline));
for (const folder of clones) {
  assert.match(folder, /^test-[mw]s[ab]\d*$/);
  const destination = join(dirname(home), folder);
  mkdirSync(destination, { mode: 0o700 });
  for (const part of parts)
    cpSync(file(part), join(destination, part), { recursive: true, force: false, errorOnExist: true });
  assert.deepEqual(fingerprint(destination), baseline);
  console.log("COPY_OK", folder, baseline.hash);
}
