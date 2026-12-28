// 仅在独立验收宿主内替换回执。目标文件保持完整，进程观察器可能正在读取它。
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

export function replaceRecord(move, platform = process.platform, wait = pause) {
  // 同步保持单写入顺序。只重试同一临时文件的改名，额外等待至多 620 毫秒。
  for (let retry = 0; ; retry++) {
    try {
      return move();
    } catch (error) {
      if (platform !== "win32" || retry >= 5 || !["EPERM", "EACCES", "EBUSY"].includes(error.code)) throw error;
      wait(20 * 2 ** retry);
    }
  }
}
