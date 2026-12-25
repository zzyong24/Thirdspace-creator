// 离线、无声的安装目录自检。只运行安装包自己的媒体二进制和命令行帮助。
import { existsSync, mkdtempSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";

const root = realpathSync(process.argv[2]);
const home = mkdtempSync(join(realpathSync(process.argv[3]), "工具 验收 "));
const windows = process.platform === "win32";
const suffix = windows ? ".exe" : "";
const bin = ["layers/media/bin", "frontend/bin", "bin"].find((d) =>
  existsSync(join(root, d, "ffmpeg" + suffix)),
);
const env = {};
for (const name of ["SystemRoot", "WINDIR", "PATHEXT", "ComSpec", "LANG", "LC_CTYPE"]) {
  if (process.env[name]) env[name] = process.env[name];
}
Object.assign(env, {
  PATH: windows ? join(env.SystemRoot, "System32") : "/usr/bin:/bin",
  HOME: home,
  USERPROFILE: home,
  APPDATA: join(home, "roaming"),
  LOCALAPPDATA: join(home, "local"),
  TEMP: home,
  TMP: home,
  TMPDIR: home,
  CREATOROS_APP_DATA_DIR: home,
  CREATOROS_RUNTIME_ROOT: root,
  CREATOROS_OFFLINE: "1",
  HTTP_PROXY: "http://127.0.0.1:9",
  HTTPS_PROXY: "http://127.0.0.1:9",
  NO_PROXY: "127.0.0.1,localhost",
  DYLD_LIBRARY_PATH: join(root, "lib"),
});
function run(exe, args) {
  const out = spawnSync(exe, args, {
    env,
    cwd: home,
    encoding: "utf8",
    windowsHide: true,
    timeout: 120000,
  });
  if (out.status !== 0) throw Error((out.error?.code ?? out.status) + " " + out.stderr?.slice(-260));
  return out.stdout;
}
try {
  for (const k of ["APPDATA", "LOCALAPPDATA"]) mkdirSync(env[k]);
  assert.ok(bin);
  const movie = join(home, "缩放校验 1.mp4");
  const ffmpeg = join(root, bin, "ffmpeg" + suffix),
    ffprobe = join(root, bin, "ffprobe" + suffix);
  const version = (file) => run(file, ["-version"]).split(/\r?\n/)[0].split(" ").slice(0, 3).join(" ");
  const versions = [version(ffmpeg), version(ffprobe)];
  run(ffmpeg, [
    "-nostdin",
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "testsrc2=size=640x360:rate=12",
    "-frames:v",
    "12",
    "-an",
    "-c:v",
    "libx264",
    "-threads",
    "2",
    "-pix_fmt",
    "yuv420p",
    movie,
  ]);
  const fields = "codec_name,width,height,nb_read_frames";
  const { streams } = JSON.parse(
    run(ffprobe, [
      "-v",
      "error",
      "-count_frames",
      "-show_entries",
      "stream=" + fields,
      "-of",
      "json",
      movie,
    ]),
  );
  assert.deepEqual(streams, [{ codec_name: "h264", width: 640, height: 360, nb_read_frames: "12" }]);
  const cli = join(root, "frontend/cli/creatoros.cjs");
  const node = existsSync(join(root, "cli/node.exe")) ? join(root, "cli/node.exe") : process.execPath;
  const help = run(node, [cli, "--help"]);
  assert.match(help, /creatoros/i);
  console.log(JSON.stringify({ platform: process.platform, versions, bin, streams, help: true }));
} finally {
  rmSync(home, { recursive: true, force: true, maxRetries: 5 });
}
