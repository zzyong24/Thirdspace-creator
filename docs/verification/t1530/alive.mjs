// Windows 进程刚退出时，句柄可能还存在，kill(pid, 0) 可能返回 EPERM。
// 仅按本次 PID 向系统查询。若无法取得快照，保留错误，禁止误报为已全部退出。
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";

export function alive(input) {
  const ids = [...new Set(input)];
  if (!ids.length) return [];
  assert(ids.every(id => Number.isSafeInteger(id) && id > 0));
  if (process.platform !== "win32") {
    return ids.filter(pid => {
      try { process.kill(pid, 0); return true; }
      catch (e) { if (e.code === "ESRCH") return false; throw e; }
    });
  }
  const filter = ids.map(pid => "ProcessId=" + pid).join(" OR ");
  const command = "$ErrorActionPreference='Stop';Get-CimInstance Win32_Process -Property ProcessId -Filter '" +
    filter + "' | ForEach-Object {Write-Output $_.ProcessId};Write-Output 'complete'";
  const lines = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command],
    { windowsHide: true, encoding: "utf8", timeout: 30000 }).trim().split(/\r?\n/);
  assert.equal(lines.pop(), "complete");
  assert(lines.every(id => /^\d+$/.test(id) && ids.includes(Number(id))));
  return lines.map(Number);
}
